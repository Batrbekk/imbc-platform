import { focusManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ManufacturerAgarRequestCard } from "@/features/agar-requests/manufacturer";
import { SmeAgarInbox } from "@/features/agar-requests/inbox";
import type { AgarVerifiedProductChoice } from "@imbc/contracts";
import { z } from "zod";
import type { Me } from "@/lib/session";
import { WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import kk from "../messages/kk.json";
import { stubApi } from "./support/api";
import { BASE, PROFILE, PRODUCT, RECORD, REV, TIME, me, row, setup, uuid } from "./support/agar-cdp";
import { renderRoute } from "./support/render";

const make = me("manufacturer");
const expert = me("expert");
const scope = (session: Me) => ({
  expectedAccountId: session.user.id, expectedOrganizationId: session.user.organizationId,
});
const verifiedPath = "/api/v1/profiles/own/sections/products/verified/agar-choices";
const makerPath = `/api/v1/profiles/own/agar-requests/${PRODUCT}`;
const mappingPath = `/api/v1/profiles/${PROFILE}/agar-applicability/${PRODUCT}`;
const inboxPath = "/api/v1/imbc/agar-requests";
const evidence = "a".repeat(64);
const verifiedLabel = "Synthetic verified valve";
const technicalLabel = "Internal synthetic STR match";
const exact = uuid(70);
const target = uuid(71);
const approvalId = uuid(72);
const group = uuid(73);
const mainRevision = uuid(74);
const select = en.agarRequests.chooseVerifiedProduct;
const amount = 25;

const line: AgarVerifiedProductChoice = { productLineIdentityId: PRODUCT,
  nameEn: verifiedLabel, nameRu: "Проверенный тестовый клапан", tnVedCode: null, site: null };
const verified = (items = [line], revisionId = REV, siteRevision = mainRevision) =>
  ({ reviewer: scope(make), profileId: PROFILE, revisionId, mainRevisionId: siteRevision, items });
const direct = () => renderRoute("/profile", {
  locale: "en", routes: [{ path: "/profile", element: <ManufacturerAgarRequestCard profileId={PROFILE} /> }],
});
const elig = (status: "eligible" | "already_recorded") => ({ reviewer: scope(make), profileId: PROFILE,
  productLineIdentityId: PRODUCT, status, eligibilityToken: status === "eligible" ? evidence : null });
const currentCandidate = (approved: boolean) => ({
  technicalProductId: target, commodityGroupId: group, productLabel: technicalLabel, retired: false, hasLiveStr: true,
  commodityGroupCode: "A-100", commodityGroupNames: { en: "Metal equipment", ru: null, kk: null },
  approval: approved ? { id: approvalId, approvedProductLineId: exact, approvedAt: TIME, revokedAt: null } : null,
});

async function pick(user: ReturnType<typeof direct>["user"]) {
  await user.click(await screen.findByRole("combobox", { name: select }));
  await user.click(await screen.findByRole("option", { name: verifiedLabel }));
}

afterEach(() => focusManager.setFocused(undefined));

describe("IMBC-25 manufacturer AGAR action and SME work queue", () => {
  it("uses only verified products; a lost response retries the same request even after the product leaves the verified list", async () => {
    let sent = false;
    const posts: { body: unknown; idempotency: string | null }[] = [];
    const fake = stubApi({
      "GET /api/auth/me": { body: make },
      [`GET ${verifiedPath}`]: (url) => {
        expect(Object.fromEntries(url.searchParams)).toEqual({ ...scope(make), expectedProfileId: PROFILE });
        return Response.json(verified(sent ? [] : undefined));
      },
      [`GET ${makerPath}`]: (url) => {
        expect(Object.fromEntries(url.searchParams)).toEqual({ ...scope(make), expectedRevisionId: REV, expectedMainRevisionId: mainRevision });
        return Response.json(elig(sent ? "already_recorded" : "eligible"));
      },
      [`POST ${makerPath}`]: (_url, init) => {
        posts.push({ body: JSON.parse(String(init?.body)), idempotency: new Headers(init?.headers).get("idempotency-key") });
        if (!sent) {
          sent = true;
          return Response.json({ code: "temporarily_unavailable" }, { status: 503 });
        }
        return Response.json({ id: RECORD, profileId: PROFILE, productLineIdentityId: PRODUCT, kind: "agar",
          status: "requested", disposition: "created" });
      },
    });
    const { user } = direct();
    await pick(user);
    expect(posts).toHaveLength(0);
    await user.click(await screen.findByRole("button", { name: en.agarRequests.request }));
    const dialog = await screen.findByRole("alertdialog", { name: en.agarRequests.confirmTitle });
    expect(within(dialog).getByText(/does not schedule a visit/u)).toBeTruthy();
    expect(posts).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: en.agarRequests.confirm }));
    await screen.findByText(en.agarRequests.retryHint);
    await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); });
    await screen.findByText(en.agarRequests.noVerifiedProducts);
    await user.click(screen.getByRole("button", { name: en.agarRequests.retryExact }));
    await screen.findByText(en.agarRequests.received);
    expect(posts).toHaveLength(2);
    expect(posts[1]).toEqual(posts[0]);
    expect(z.uuid().safeParse(posts[0]?.idempotency).success).toBe(true);
    expect(posts[0]?.body).toEqual({ ...scope(make), eligibilityToken: evidence });
    expect(fake.mock.calls.every(([path]) => !String(path).includes("technical-requirements") &&
      !String(path).includes("/nda") && !String(path).includes("/files/") &&
      !String(path).endsWith("/sections/products"))).toBe(true);
  });

  it("removes an open confirmation before focus revalidation settles and never sends on behalf of the next account", async () => {
    let swapped = false;
    let checking = false;
    let settle!: (value: Response) => void;
    const b = { ...make, user: { ...make.user, id: uuid(88), organizationId: uuid(89) } };
    const later = new Promise<Response>((resolve) => { settle = resolve; });
    const fake = stubApi({
      "GET /api/auth/me": () => {
        if (!swapped) return Response.json(make);
        checking = true;
        return later;
      },
      [`GET ${verifiedPath}`]: () => swapped ? Response.json({ code: "agar_request_account_changed" }, { status: 409 })
        : Response.json(verified()),
      [`GET ${makerPath}`]: { body: elig("eligible") },
    });
    const { user } = direct();
    await pick(user);
    await user.click(await screen.findByRole("button", { name: en.agarRequests.request }));
    await screen.findByRole("alertdialog");
    swapped = true;
    await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); });
    await waitFor(() => expect(checking).toBe(true));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByText(verifiedLabel)).toBeNull();
    await act(async () => settle(Response.json(b)));
    await screen.findByText(en.agarRequests.productsUnavailable);
    expect(fake.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
  });

  it("distinguishes identical verified manufacturer names by own TN VED, site and exact line reference", async () => {
    const context = { ...line, tnVedCode: "0012345678", site: { city: "Almaty", address: "Factory street" } };
    const duplicate = { ...context, productLineIdentityId: uuid(23) };
    const anotherSite = { ...context, productLineIdentityId: uuid(24), site: { city: "Shymkent", address: null } };
    const saved: string[] = [];
    stubApi({
      "GET /api/auth/me": { body: make },
      [`GET ${verifiedPath}`]: { body: verified([context, duplicate, anotherSite]) },
      [`GET ${makerPath}`]: { body: elig("eligible") },
      [`POST ${makerPath}`]: (url) => {
        saved.push(url.pathname);
        return Response.json({ id: RECORD, profileId: PROFILE, productLineIdentityId: PRODUCT, kind: "agar",
          status: "requested", disposition: "created" });
      },
    });
    const { user } = direct();
    await user.click(await screen.findByRole("combobox", { name: select }));
    const ownName = `${verifiedLabel} · TN VED 0012345678 · Almaty, Factory street · Line ${PRODUCT.slice(-8)}`;
    expect(await screen.findByRole("option", { name: ownName })).toBeTruthy();
    expect(screen.getByRole("option", { name: new RegExp(`Almaty, Factory street · Line ${duplicate.productLineIdentityId.slice(-8)}$`, "u") })).toBeTruthy();
    expect(screen.getByRole("option", { name: `${verifiedLabel} · TN VED 0012345678 · Shymkent` })).toBeTruthy();
    await user.click(screen.getByRole("option", { name: ownName }));
    await user.click(await screen.findByRole("button", { name: en.agarRequests.request }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText((text) => text.includes(ownName))).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: en.agarRequests.confirm }));
    expect(saved).toEqual([makerPath]);
  });

  it.each(["Products", "Main"] as const)("rejects the same stable product with an obsolete %s revision", async (changed) => {
    const laterRevision = uuid(91);
    const revised = changed === "Products" ? { ...line, nameEn: "Newly verified valve" }
      : { ...line, site: { city: "Almaty", address: "Newly verified factory" } };
    const shown = changed === "Products" ? "Newly verified valve" : `${verifiedLabel} · Almaty, Newly verified factory`;
    const refreshed: [string, string] = changed === "Products" ? [laterRevision, mainRevision] : [REV, laterRevision];
    let reload = false;
    const revisions: [string | null, string | null][] = [];
    const calls = stubApi({
      "GET /api/auth/me": { body: make },
      [`GET ${verifiedPath}`]: () => Response.json(reload ? verified([revised], ...refreshed) : verified()),
      [`GET ${makerPath}`]: (url) => {
        const revision = url.searchParams.get("expectedRevisionId");
        const site = url.searchParams.get("expectedMainRevisionId");
        revisions.push([revision, site]);
        if (revision === REV && site === mainRevision)
          return Response.json({ code: "agar_request_revision_changed" }, { status: 409 });
        return Response.json(elig("eligible"));
      },
    });
    const { user } = direct();
    await pick(user);
    await screen.findByText(en.agarRequests.verifiedRevisionChanged);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByRole("button", { name: en.agarRequests.request })).toBeNull();
    reload = true;
    await user.click(screen.getByRole("button", { name: en.agarRequests.reloadVerifiedProducts }));
    await user.click(await screen.findByRole("combobox", { name: select }));
    expect(screen.queryByRole("option", { name: verifiedLabel })).toBeNull();
    await user.click(await screen.findByRole("option", { name: shown }));
    await user.click(await screen.findByRole("button", { name: en.agarRequests.request }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText((text) => text.includes(shown))).toBeTruthy();
    expect(revisions).toEqual([[REV, mainRevision], refreshed]);
    expect(calls.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
  });

  it("binds an SME approval to the exact verified row, requires confirmation and hides titles when Class F is lost", async () => {
    let approved = false;
    let forbidden = false;
    const payloads: unknown[] = [];
    const { user } = setup({ overrides: {
      [`GET ${mappingPath}`]: (url) => {
        expect(url.searchParams.get("expectedAccountId")).toBe(expert.user.id);
        if (forbidden) return Response.json({ code: "agar_request_forbidden" }, { status: 403 });
        return Response.json({ reviewer: scope(expert), profileId: PROFILE, productLineIdentityId: PRODUCT,
          verifiedProduct: { id: exact, sectionRevisionId: REV, nameEn: verifiedLabel, nameRu: null, tnVedCode: null },
          candidates: [{ ...currentCandidate(false), technicalProductId: uuid(89), commodityGroupId: uuid(90),
            commodityGroupCode: "B-200", commodityGroupNames: { en: "Energy equipment", kk: null, ru: null } },
          currentCandidate(approved)], nextAfter: null });
      },
      [`POST ${mappingPath}`]: (_url, init) => {
        payloads.push(JSON.parse(String(init?.body)));
        approved = true;
        return Response.json({ reviewer: scope(expert), profileId: PROFILE, productLineIdentityId: PRODUCT,
          technicalProductId: target, approval: currentCandidate(true).approval });
      },
    } });
    await user.click(await screen.findByRole("button", { name: en.agarRequests.setupTitle }));
    expect((await screen.findAllByText(technicalLabel))).toHaveLength(2);
    expect(screen.getByText("Energy equipment (B-200)")).toBeTruthy();
    const metal = screen.getByText("Metal equipment (A-100)").closest("li")!;
    await user.click(within(metal).getByRole("button", { name: en.agarRequests.approve }));
    expect(payloads).toHaveLength(0);
    const confirmation = within(await screen.findByRole("alertdialog"));
    expect(confirmation.getByText(/Metal equipment \(A-100\)/u)).toBeTruthy();
    expect(confirmation.queryByText(/Energy equipment/u)).toBeNull();
    await user.click(confirmation.getByRole("button", { name: en.agarRequests.confirm }));
    await screen.findByText(en.agarRequests.approved);
    expect(payloads).toEqual([{ ...scope(expert), expectedProductLineId: exact, technicalProductId: target,
      expectedApprovalId: null, decision: "approve" }]);
    forbidden = true;
    await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); });
    await screen.findByText(en.agarRequests.setupForbidden);
    expect(screen.queryByText(technicalLabel)).toBeNull();
    expect(screen.getByText(en.agarCdp.privateHint)).toBeTruthy();
    expect(payloads).toHaveLength(1);
  });

  it("keeps an approval in place across a passive proof and discards it when the role changes", async () => {
    let role: Me["user"]["role"] = "expert";
    const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { user, fetch: calls } = setup({ overrides: {
        "GET /api/auth/me": () => Response.json(me(role)),
        [`GET ${mappingPath}`]: { body: { reviewer: scope(expert), profileId: PROFILE, productLineIdentityId: PRODUCT,
          verifiedProduct: { id: exact, sectionRevisionId: REV, nameEn: verifiedLabel, nameRu: null, tnVedCode: null },
          candidates: [currentCandidate(false)], nextAfter: null } },
      } });
      await user.click(await screen.findByRole("button", { name: en.agarRequests.setupTitle }));
      await user.type(await screen.findByRole("textbox", { name: en.agarRequests.searchLabel }), "Unsubmitted draft");
      await user.click(screen.getByRole("button", { name: en.agarRequests.approve }));
      await screen.findByRole("alertdialog");
      const reads = () => calls.mock.calls.filter(([url]) => String(url).startsWith(mappingPath)).length;
      const before = reads();
      await act(async () => vi.advanceTimersByTimeAsync(60_100));
      expect(screen.getByRole("alertdialog")).toBeTruthy();
      expect(reads()).toBe(before);
      await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: en.agarRequests.cancel }));
      expect((screen.getByRole("textbox", { name: en.agarRequests.searchLabel }) as HTMLInputElement).value).toBe("Unsubmitted draft");
      await user.click(screen.getByRole("button", { name: en.agarRequests.approve }));
      role = "director";
      await act(async () => vi.advanceTimersByTimeAsync(60_100));
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(screen.queryByText(technicalLabel)).toBeNull();
      expect(calls.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    } finally {
      visible.mockRestore();
      vi.useRealTimers();
    }
  });

  it("presents the scoped SME inbox in Kazakh with an exact link into existing AGAR", async () => {
    stubApi({
      "GET /api/auth/me": { body: expert },
      [`GET ${inboxPath}`]: (url) => {
        expect(Object.fromEntries(url.searchParams)).toEqual(scope(expert));
        return Response.json({ reviewer: scope(expert), nextAfter: null, items: [
          { id: RECORD, profileId: PROFILE, productLineIdentityId: PRODUCT, status: "report_issued",
            organizationName: "Synthetic workshop", productNameEn: verifiedLabel, productNameRu: "Тестовый клапан", requestedAt: TIME },
        ] });
      },
    });
    renderRoute("/reviews", { locale: "kk", routes: [{ path: "/reviews", element: <SmeAgarInbox /> }] });
    expect(await screen.findByRole("table", { name: kk.agarRequests.inboxTitle })).toBeTruthy();
    expect(screen.getByText(kk.agarCdp.statuses.report_issued)).toBeTruthy();
    expect(screen.getByRole("link", { name: kk.agarRequests.openWorkflow }).getAttribute("href"))
      .toBe(`/imbc/profiles/${PROFILE}/agar-cdp?product=${PRODUCT}`);
  });

  it("refreshes an empty AGAR inbox with the current scope and drops rows on a passive refusal", async () => {
    let reads = 0;
    const calls = stubApi({
      "GET /api/auth/me": { body: expert },
      [`GET ${inboxPath}`]: (url) => {
        expect(Object.fromEntries(url.searchParams)).toEqual(scope(expert));
        if (++reads > 2) return Response.json({ code: "forbidden" }, { status: 403 });
        return Response.json({ reviewer: scope(expert), nextAfter: null,
          items: reads === 1 ? [] : [{ id: RECORD, profileId: PROFILE, productLineIdentityId: PRODUCT,
            status: "report_issued", organizationName: "New AGAR manufacturer", productNameEn: verifiedLabel,
            productNameRu: null, requestedAt: TIME }] });
      },
    });
    const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    try {
      renderRoute("/reviews", { locale: "en", routes: [{ path: "/reviews", element: <SmeAgarInbox /> }] });
      await screen.findByText(en.agarRequests.inboxEmpty);
      vi.useFakeTimers();
      visible.mockReturnValue("visible");
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(screen.getByText("New AGAR manufacturer")).toBeTruthy();
      await act(async () => vi.advanceTimersByTimeAsync(WORKFLOW_REFRESH_MS * 2));
      expect(screen.getByText(en.agarRequests.inboxUnavailable)).toBeTruthy();
      expect(screen.queryByText("New AGAR manufacturer")).toBeNull();
      expect(calls.mock.calls.filter(([url]) => String(url).startsWith(inboxPath))
        .map(([, init]) => new Headers(init?.headers).get("x-imbc-passive-read"))).toEqual(["1", "1", "1"]);
    } finally {
      visible.mockRestore();
      vi.useRealTimers();
    }
  });

  it("uses separate Russian labels for the manufacturer origin and its immutable history action", async () => {
    const requested = row({ source: "manufacturer_request", status: "requested", requestedByManufacturer: true,
      executionPercent: null, comment: null, recordedBy: null, recordedByName: null });
    const { user } = setup({ locale: "ru", record: requested, overrides: {
      [`GET ${BASE}/${RECORD}/history`]: { body: {
        items: [{ id: uuid(amount), action: "agar_cdp.requested", at: TIME, actorId: make.user.id,
          actorName: null, before: null, after: requested }], nextCursor: null,
      } },
    } });
    await user.click(await screen.findByRole("button", { name: ru.agarCdp.history }));
    const history = await screen.findByRole("dialog", { name: ru.agarCdp.history });
    await within(history).findByText(ru.agarCdp.requestedHistory);
    expect(within(history).getByText(ru.agarCdp.source.manufacturer_request)).toBeTruthy();
  });
});
