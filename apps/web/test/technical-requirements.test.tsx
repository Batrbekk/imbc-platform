import { focusManager, onlineManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { meKey, type Me } from "@/lib/session";

import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { problem, stubApi } from "./support/api";
import { renderRoute } from "./support/render";

const route = "/technical-requirements";
const api = `/api/v1${route}`;
const id = (suffix: number) => `00000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const me: Me = {
  user: { id: id(1), organizationId: id(2), role: "manufacturer", organizationType: "manufacturer", fullName: null,
    email: "synthetic-manufacturer@technical.local", locale: "en" },
  gates: { mfa: true, responsibility: true },
  homePath: "/profile",
};
const scope = { expectedAccountId: me.user.id, expectedOrganizationId: me.user.organizationId };
const groups = [{ id: id(3), label: "Synthetic commodity group", products: [
  { id: id(4), label: "Synthetic valve", files: [{ id: id(5), kind: "str" }] },
  { id: id(6), label: "Synthetic empty product", files: [] },
] }];
const page = `${api}/${id(4)}/documents/${id(5)}/page`;
const fixture = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC"), (c) => c.charCodeAt(0));
const raster = () => new Response(fixture, { headers: {
  "content-type": "image/png", "content-length": String(fixture.byteLength), "x-imbc-page-count": "2",
} });

afterEach(() => {
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
});

describe("manufacturer technical requirements", () => {
  it("opens a linked group from a later catalogue page and resets the full group filter without fetching document bytes",async()=>{
    const next="listed."+"x".repeat(43),other={id:id(15),label:"Second group",products:[{id:id(16),label:"Second pump",files:[]}]};
    const calls=stubApi({"GET /api/auth/me":{body:me},["GET "+api]:(url)=>Response.json(url.searchParams.has("cursor")?{groups:[other],nextCursor:null}:{groups,nextCursor:next})});
    const {user}=renderRoute(route+"?groupId="+other.id,{locale:"en"});
    expect(await screen.findByRole("heading",{name:other.label})).toBeTruthy();expect(screen.queryByText("Synthetic valve")).toBeNull();
    await user.click(screen.getByRole("button",{name:en.portalStandards.reset}));expect(await screen.findByText("Synthetic valve")).toBeTruthy();
    expect(calls.mock.calls.some(([url])=>String(url).includes("/documents/"))).toBe(false);
  });
  it("opens only page images and clears a previous image while a page request is cancelled", async () => {
    const requests: unknown[] = [];
    let nextSignal: AbortSignal | undefined;
    let finish: (response: Response) => void = () => undefined;
    const late = new Promise<Response>((resolve) => { finish = resolve; });
    const fetch = stubApi({
      "GET /api/auth/me": { body: me },
      [`GET ${api}`]: (url) => {
        expect(Object.fromEntries(url.searchParams)).toEqual({ ...scope, locale: "en" });
        return Response.json({ groups, nextCursor: null });
      },
      [`POST ${page}`]: (_url, options) => {
        const body = JSON.parse(String(options?.body)) as { page: number };
        requests.push(body);
        expect(options?.cache).toBe("no-store");
        if (body.page === 2) { nextSignal = options?.signal ?? undefined; return late; }
        return raster();
      },
    });
    const { user } = renderRoute(route, { locale: "en" });
    await screen.findByText("Synthetic empty product");
    expect(screen.getAllByText(en.portalStandards.noFile).length).toBeGreaterThan(0);
    expect(requests).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Open STR for Synthetic valve" }));
    const dialog = await screen.findByRole("dialog");
    const image = await within(dialog).findByRole("img", { name: "STR, page 1" });
    expect(image.getAttribute("src")).toMatch(/^data:image\/png;base64,/u);
    expect(within(dialog).queryByRole("link")).toBeNull();
    expect(dialog.querySelector("iframe, embed, object, [download]")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: en.technicalRequirements.zoomIn }));
    await within(dialog).findByRole("img", { name: "STR, page 1" });
    await user.click(within(dialog).getByRole("button", { name: en.technicalRequirements.next }));
    await waitFor(() => expect(nextSignal).toBeDefined());
    expect(within(dialog).queryByRole("img")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: en.technicalRequirements.close }));
    expect(nextSignal?.aborted).toBe(true);
    finish(raster());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(requests).toEqual([
      { ...scope, page: 1, zoom: "fit" }, { ...scope, page: 1, zoom: "large" }, { ...scope, page: 2, zoom: "large" },
    ]);
    expect(fetch.mock.calls.every(([request]) => !String(request).includes("/files/"))).toBe(true);
  });

  it("hides a just-opened old account's page before focus revalidation resolves", async () => {
    let changed = false;
    let finish!: (value: Response) => void;
    const currentSession = new Promise<Response>((resolve) => { finish = resolve; });
    const replacement: Me = { ...me, user: { ...me.user, id: id(101), organizationId: id(102) } };
    let rechecked = false;
    const scopes: Array<string | null> = [];
    stubApi({
      "GET /api/auth/me": () => {
        if (!changed) return Response.json(me);
        rechecked = true;
        return currentSession;
      },
      [`GET ${api}`]: (url) => {
        const expected = url.searchParams.get("expectedAccountId");
        scopes.push(expected);
        if (!changed) return Response.json({ groups, nextCursor: null });
        return Response.json({ code: "technical_requirements_account_changed" }, { status: expected === replacement.user.id ? 403 : 409 });
      },
      [`POST ${page}`]: () => changed ? Response.json({ code: "forbidden" }, { status: 403 }) : raster(),
    });
    const { user } = renderRoute(route, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: "Open STR for Synthetic valve" }));
    await screen.findByRole("img", { name: "STR, page 1" });
    changed = true;
    await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); });
    await waitFor(() => expect(rechecked).toBe(true));
    expect(screen.queryByText("Synthetic valve")).toBeNull();
    expect(screen.queryByRole("img", { name: "STR, page 1" })).toBeNull();
    await act(async () => finish(Response.json(replacement)));
    await screen.findByText(en.technicalRequirements.catalogUnavailable);
    expect(scopes).toContain(replacement.user.id);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Synthetic valve")).toBeNull();
  });

  it("requires a current, explicitly ticked NDA and clears the old tick after a publication in Russian", async () => {
    let version = 7;
    let accepted = false;
    const decisions: unknown[] = [];
    const state = () => ({ accountId: me.user.id, organizationId: me.user.organizationId, accepted,
      profileLinked: accepted, acceptedAt: accepted ? "2026-11-18T00:00:00.000Z" : null,
      nda: { version, body: `Synthetic legal version ${version}.` } });
    stubApi({
      "GET /api/auth/me": { body: me },
      [`GET ${api}`]: () => accepted ? Response.json({ groups, nextCursor: null }) : Response.json({ code: "nda_acceptance_required" }, { status: 403 }),
      "GET /api/v1/nda/initial": () => Response.json(state()),
      "POST /api/v1/nda/initial": (_url, options) => {
        decisions.push(JSON.parse(String(options?.body)));
        if (version === 7) { version = 8; return Response.json({ code: "nda_version_changed" }, { status: 409 }); }
        accepted = true;
        return Response.json(state());
      },
    });
    const { user } = renderRoute(route, { locale: "ru" });
    const checkbox = () => screen.getByRole("checkbox", { name: ru.technicalRequirements.agreementTick });
    const accept = () => screen.getByRole<HTMLButtonElement>("button", { name: ru.technicalRequirements.agreementAccept });
    // MFR-STANDARDS: the agreement opens from the prototype card in a side panel.
    await user.click(await screen.findByRole("button", { name: ru.manufacturerNda.open }));
    await screen.findByText("Synthetic legal version 7.");
    expect(accept().disabled).toBe(true);
    await user.click(checkbox());
    await user.click(accept());
    await screen.findByText("Synthetic legal version 8.");
    expect((checkbox() as HTMLInputElement).checked).toBe(false);
    expect(accept().disabled).toBe(true);
    await user.click(checkbox());
    await user.click(accept());
    await screen.findByText("Synthetic valve");
    expect(decisions).toEqual([7, 8].map((versionNumber) => ({ accountId: me.user.id,
      organizationId: me.user.organizationId, versionNumber, intent: "accept", accepted: true })));
  });

  it("accepts the stand's placeholder NDA text like the forecast and first sign-in, marked as a placeholder (FC-02)", async () => {
    let accepted = false;
    const body = "ВРЕМЕННЫЙ ТЕКСТ — синтетическое соглашение для проверки.";
    const state = () => ({ accountId: me.user.id, organizationId: me.user.organizationId, accepted,
      profileLinked: accepted, acceptedAt: accepted ? "2026-11-18T00:00:00.000Z" : null, nda: { version: 1, body } });
    stubApi({
      "GET /api/auth/me": { body: me },
      [`GET ${api}`]: () => accepted ? Response.json({ groups, nextCursor: null }) : Response.json({ code: "nda_acceptance_required" }, { status: 403 }),
      "GET /api/v1/nda/initial": () => Response.json(state()),
      "POST /api/v1/nda/initial": () => { accepted = true; return Response.json(state()); },
    });
    const { user } = renderRoute(route, { locale: "ru" });
    await user.click(await screen.findByRole("button", { name: ru.manufacturerNda.open }));
    await screen.findByText(body);
    expect(screen.getByText(ru.legal.placeholder)).toBeTruthy();
    expect(screen.queryByText(ru.technicalRequirements.agreementUnavailable)).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: ru.technicalRequirements.agreementTick }));
    await user.click(screen.getByRole("button", { name: ru.technicalRequirements.agreementAccept }));
    await screen.findByText("Synthetic valve");
  });

  it("shows a verification gate in Kazakh without requesting an image", async () => {
    const fetch = stubApi({ "GET /api/auth/me": { body: me }, [`GET ${api}`]: problem(403, "profile_verification_required") });
    renderRoute(route, { locale: "kk" });
    const title = await screen.findByText(kk.technicalRequirements.verificationTitle);
    // The prototype's empty card (`F.empty`), as on the forecast: no shadcn Alert.
    expect(title.closest(".imbc-card .empty-state")).toBeTruthy();
    expect(document.querySelector('[data-slot="alert"]')).toBeNull();
    expect(screen.getByRole("link", { name: kk.technicalRequirements.openProfile }).getAttribute("href")).toBe("/profile");
    expect(fetch.mock.calls.some(([request]) => String(request).includes("/documents/"))).toBe(false);
  });
});

const staffApi = "/api/v1/staff/technical-requirements";
const staffPage = `${staffApi}/${id(4)}/documents/${id(5)}/page`;
const staff = (role: "expert" | "administrator" | "director", number = 10): Me => ({
  ...me,
  user: { ...me.user, id: id(number), organizationId: id(20), organizationType: "imbc", role,
    email: role + "@technical.local" },
  homePath: role === "expert" ? "/reviews" : role === "administrator" ? "/admin/accounts" : "/dashboard",
});

describe("published technical requirements for IMBC staff", () => {
  it.each(["expert", "administrator", "director"] as const)("opens the scoped PNG-only viewer for %s", async (role) => {
    const actor = staff(role);
    const own = { expectedAccountId: actor.user.id, expectedOrganizationId: actor.user.organizationId };
    const fetch = stubApi({
      "GET /api/auth/me": { body: actor },
      [`GET ${staffApi}`]: url => {
        expect(Object.fromEntries(url.searchParams)).toEqual({ ...own, locale: "en" });
        return Response.json({ groups, nextCursor: null });
      },
      [`POST ${staffPage}`]: (_url, options) => {
        expect(JSON.parse(String(options?.body))).toEqual({ ...own, page: 1, zoom: "fit" });
        expect(options?.cache).toBe("no-store");
        expect(new Headers(options?.headers).get("accept")).toBe("image/png");
        return raster();
      },
    });
    const { user } = renderRoute(route, { locale: "en" });
    await screen.findByText("Synthetic empty product");
    // У сотрудников IMBC пункта STR и KTRE в меню прототипа нет: страница открыта по адресу.
    expect(document.querySelector(`#desktop-role-nav a[href="${route}"]`)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Open STR for Synthetic valve" }));
    const dialog = await screen.findByRole("dialog");
    const image = await within(dialog).findByRole("img", { name: "STR, page 1" });
    expect(image.getAttribute("src")).toMatch(/^data:image\/png;base64,/u);
    // Not printable: the prototype panel kind is hidden from print in manufacturer-portal.css.
    expect(dialog.getAttribute("data-panel-kind")).toBe("mfr-standard-document");
    expect(dialog.querySelector("iframe, embed, object, a, [download]")).toBeNull();
    expect(fetch.mock.calls.some(([url]) => String(url).startsWith(api) ||
      String(url).includes("/nda/") || String(url).includes("/files/"))).toBe(false);
  });

  it.each(["operator", "observer"] as const)("sends %s away without requesting the staff list", async (role) => {
    const fetch = stubApi({
      "GET /api/auth/me": { body: { ...me, homePath: "/dashboard",
        user: { ...me.user, role, organizationType: role === "operator" ? "operator" : "observer" } } },
    });
    const { router } = renderRoute(route, { locale: "en" });
    await waitFor(() => expect(router.state.location.pathname).toBe("/dashboard"));
    expect(document.querySelector(`a[href="${route}"]`)).toBeNull();
    expect(fetch.mock.calls.some(([url]) => String(url).includes("technical-requirements"))).toBe(false);
  });

  it("clears the old staff list and image offline, then retries temporary Me failure without reopening the image", async () => {
    const expert = staff("expert");
    const next = staff("director", 11);
    let phase: "first" | "unavailable" | "next" = "first";
    const accounts: Array<string | null> = [];
    const fetch = stubApi({
      "GET /api/auth/me": () => phase === "unavailable"
        ? Response.json({ code: "busy" }, { status: 503 }) : Response.json(phase === "next" ? next : expert),
      [`GET ${staffApi}`]: url => {
        const expected = url.searchParams.get("expectedAccountId");
        accounts.push(expected);
        const data = expected === next.user.id ? [{ ...groups[0]!, label: "Renewed session group" }] : groups;
        return Response.json({ groups: data, nextCursor: null });
      },
      [`POST ${staffPage}`]: raster,
    });
    const { user, queryClient } = renderRoute(route, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: "Open STR for Synthetic valve" }));
    await screen.findByRole("img", { name: "STR, page 1" });
    await act(async () => {
      focusManager.setFocused(false);
      onlineManager.setOnline(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(queryClient.getQueryState(meKey)?.fetchStatus).toBe("paused"));
    expect(screen.queryByText("Synthetic commodity group")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("img", { name: "STR, page 1" })).toBeNull();

    phase = "unavailable";
    await act(async () => onlineManager.setOnline(true));
    await screen.findByText(en.auth.connectionError);
    expect(screen.queryByText("Synthetic commodity group")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    phase = "next";
    await user.click(screen.getByRole("button", { name: en.auth.retry }));
    await screen.findByText("Renewed session group");
    expect(accounts.at(-1)).toBe(next.user.id);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetch.mock.calls.filter(([path, options]) => path === staffPage && options?.method === "POST")).toHaveLength(1);
  });

  it("closes a staff viewer on an image conflict and loads the new same-role account only after Me succeeds", async () => {
    const first = staff("director");
    const replacement = staff("director", 11);
    let replaced = false;
    let finishMe!: (response: Response) => void;
    const pendingMe = new Promise<Response>((resolve) => { finishMe = resolve; });
    let rechecks = 0;
    const catalogAccounts: Array<string | null> = [];
    const imageAccounts: string[] = [];
    stubApi({
      "GET /api/auth/me": () => {
        if (!replaced) return Response.json(first);
        rechecks += 1;
        return pendingMe;
      },
      [`GET ${staffApi}`]: url => {
        const expected = url.searchParams.get("expectedAccountId");
        catalogAccounts.push(expected);
        return Response.json({
          groups: expected === replacement.user.id ? [{ ...groups[0]!, label: "Replacement account group" }] : groups,
          nextCursor: null,
        });
      },
      [`POST ${staffPage}`]: (_url, init) => {
        imageAccounts.push((JSON.parse(String(init?.body)) as typeof scope).expectedAccountId);
        return replaced ? Response.json({ code: "technical_requirements_account_changed" }, { status: 409 }) : raster();
      },
    });
    const { user } = renderRoute(route, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: "Open STR for Synthetic valve" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("img", { name: "STR, page 1" });

    replaced = true;
    await user.click(within(dialog).getByRole("button", { name: en.technicalRequirements.next }));
    await waitFor(() => expect(rechecks).toBe(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("img", { name: "STR, page 1" })).toBeNull();
    expect(screen.queryByText("Synthetic commodity group")).toBeNull();
    expect(catalogAccounts).toEqual([first.user.id]);

    await act(async () => finishMe(Response.json(replacement)));
    await screen.findByText("Replacement account group");
    expect(catalogAccounts).toEqual([first.user.id, replacement.user.id]);
    expect(imageAccounts).toEqual([first.user.id, first.user.id]);
    expect(rechecks).toBe(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("fences cached metadata on a list conflict and uses the visible Retry for another Me check", async () => {
    const first = staff("director");
    const replacement = staff("director", 11);
    let current = first;
    let rejected = false;
    let meReads = 0;
    const catalogAccounts: Array<string | null> = [];
    stubApi({
      "GET /api/auth/me": () => { meReads += 1; return Response.json(current); },
      [`GET ${staffApi}`]: (url) => {
        const expected = url.searchParams.get("expectedAccountId");
        catalogAccounts.push(expected);
        if (expected === replacement.user.id) {
          return Response.json({ groups: [{ ...groups[0]!, label: "Verified replacement group" }], nextCursor: null });
        }
        return rejected ? Response.json({ code: "technical_requirements_account_changed" }, { status: 409 }) :
          Response.json({ groups, nextCursor: `listed.${"x".repeat(43)}` });
      },
    });
    const { user } = renderRoute(route, { locale: "en" });
    await screen.findByText("Synthetic commodity group");
    const beforeConflict = meReads;
    rejected = true;
    await user.click(screen.getByRole("button", { name: en.technicalRequirements.loadMore }));
    await screen.findByText(en.technicalRequirements.accountChanged);
    expect(screen.queryByText("Synthetic commodity group")).toBeNull();
    expect(meReads).toBe(beforeConflict + 1);

    // A successful Me result for the same account permits one fresh list attempt.
    // A second refusal must return to the alert without an automatic Me loop.
    await user.click(screen.getByRole("button", { name: en.technicalRequirements.retry }));
    await waitFor(() => expect(catalogAccounts).toEqual([first.user.id, first.user.id, first.user.id]));
    await screen.findByText(en.technicalRequirements.accountChanged);
    expect(screen.queryByText("Synthetic commodity group")).toBeNull();
    expect(meReads).toBe(beforeConflict + 2);

    current = replacement;
    await user.click(screen.getByRole("button", { name: en.technicalRequirements.retry }));
    await screen.findByText("Verified replacement group");
    expect(catalogAccounts.at(-1)).toBe(replacement.user.id);
    expect(meReads).toBe(beforeConflict + 3);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes a staff viewer when the durable grant is removed", async () => {
    let allowed = true;
    const actor = staff("director");
    const fetch = stubApi({
      "GET /api/auth/me": { body: actor },
      [`GET ${staffApi}`]: () => Response.json(allowed ? { groups, nextCursor: null } : { code: "forbidden" },
        { status: allowed ? 200 : 403 }),
      [`POST ${staffPage}`]: () => {
        allowed = false;
        return Response.json({ code: "forbidden" }, { status: 403 });
      },
    });
    const { user } = renderRoute(route, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: "Open STR for Synthetic valve" }));
    await screen.findByText(en.technicalRequirements.staffDenied);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Synthetic valve")).toBeNull();
    expect(fetch.mock.calls.some(([url]) => String(url).includes("/nda/"))).toBe(false);
  });
});
