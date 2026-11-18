import { focusManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ManufacturerAgarRequestCard } from "@/features/agar-requests/manufacturer";
import { SmeAgarInbox } from "@/features/agar-requests/inbox";
import { z } from "zod";
import type { Me } from "@/lib/session";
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
const verifiedPath = "/api/v1/profiles/own/sections/products/verified";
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
const select = en.agarRequests.chooseVerifiedProduct;
const amount = 25;

function verified(session: Me = make, profileId = PROFILE, include = true) {
  return {
    accountId: session.user.id, organizationId: session.user.organizationId, profileId, generation: "1",
    section: { kind: "products", available: true, profileStatus: "verified", revisionId: REV,
      revisionState: "verified", revisionOrigin: "manufacturer", editVersion: 4, savedAt: TIME,
      readOnly: true, hasWorkingChanges: true, completeness: { percent: 100, missing: [] },
      data: {
        editable: { products: [], unifiedRegisterExtractId: null },
        lines: include ? [{
          identityId: PRODUCT, source: "manual", nameEn: verifiedLabel, nameRu: "Проверенный тестовый клапан",
          commodityTypeId: null, tnVedCode: null, tnVedEntryId: null, kpved: [], capacityQuantity: null,
          capacityUnitId: null, capacityText: null, inCountryValueShare: null, enstruCode: null, enstruName: null,
          unifiedRegisterRegistrationNumber: null, unifiedRegisterActive: null, unifiedRegisterIncludedOn: null,
          productionSiteIdentityId: null, note: null, certificateIdentityIds: [],
        }] : [],
        extract: null, selectedReferences: { commodityTypes: [], tnVed: [], kpved: [], units: [] }, relatedChoices: null,
      },
    },
  };
}
const direct = () => renderRoute("/profile", {
  locale: "en", routes: [{ path: "/profile", element: <ManufacturerAgarRequestCard profileId={PROFILE} /> }],
});
const elig = (status: "eligible" | "already_recorded") => ({ reviewer: scope(make), profileId: PROFILE,
  productLineIdentityId: PRODUCT, status, eligibilityToken: status === "eligible" ? evidence : null });
const currentCandidate = (approved: boolean) => ({
  technicalProductId: target, commodityGroupId: group, productLabel: technicalLabel, retired: false, hasLiveStr: true,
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
      [`GET ${verifiedPath}`]: () => Response.json(verified(make, PROFILE, !sent)),
      [`GET ${makerPath}`]: (url) => {
        expect(Object.fromEntries(url.searchParams)).toEqual(scope(make));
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
      [`GET ${verifiedPath}`]: () => Response.json(swapped ? verified(b, uuid(90)) : verified()),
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
          candidates: [currentCandidate(approved)], nextAfter: null });
      },
      [`POST ${mappingPath}`]: (_url, init) => {
        payloads.push(JSON.parse(String(init?.body)));
        approved = true;
        return Response.json({ reviewer: scope(expert), profileId: PROFILE, productLineIdentityId: PRODUCT,
          technicalProductId: target, approval: currentCandidate(true).approval });
      },
    } });
    await user.click(await screen.findByRole("button", { name: en.agarRequests.setupTitle }));
    await screen.findByText(technicalLabel);
    await user.click(screen.getByRole("button", { name: en.agarRequests.approve }));
    expect(payloads).toHaveLength(0);
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: en.agarRequests.confirm }));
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
