import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { focusManager, useQueryClient } from "@tanstack/react-query";
import { activityAuditViewer, type Role } from "@imbc/contracts";
import { describe, expect, it } from "vitest";

import { almatyDateBoundary } from "@/i18n/format";
import type { Me } from "@/lib/session";
import { meKey } from "@/lib/session";
import { ActivitySnapshotsPage, AuditPage, LpsAuditPage } from "@/routes/app/audit";

import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { stubApi } from "./support/api";
import { renderRoute } from "./support/render";

const t = en.audit;
const organizationId = "af5b32b8-a8d5-4a45-9cdf-63a92fd67a7d";
const userId = "f93468eb-0c32-415f-85ae-ffae89cc733b";
const eventId = "93806722-23fc-4dd4-8044-c2eea1cffc5d";
const actor = (role: Role, organizationType: Me["user"]["organizationType"] = "imbc"): Me => ({
  user: { id: userId, email: "audit@imbc.local", fullName: null, role, organizationId, organizationType, locale: "en" },
  gates: { mfa: true, responsibility: true }, homePath: "/dashboard",
});
const event = {
  id: eventId, at: "2026-11-15T10:02:00Z", userId, organizationId, action: "lps.edit",
  objectType: "lps_entry", objectId: "approved-fixture", outcome: "ok",
  diff: { after: { status: "published" } }, isAccountEvent: false, ip: null,
};
const routes = [
  { path: "/admin/audit", Component: AuditPage },
  { path: "/admin/audit/snapshots", Component: ActivitySnapshotsPage },
  { path: "/lps/audit", Component: LpsAuditPage },
];

describe("AUD-03 / AUD-04 read-only audit", () => {
  it.each([{event:eventId},{from:"2026-11-15T01:02:03.000Z",to:"2026-11-16T01:02:03.000Z"}])("opens the administrator overview's exact event or time range", async filters=>{
    const query=new URLSearchParams(Object.fromEntries(Object.entries(filters).filter(([,v])=>v!==undefined))) ;
    const calls=stubApi({"GET /api/auth/me":{body:actor("administrator")},"GET /api/v1/audit":(u)=>{
      const same=Array.from(query).every(([k,v])=>u.searchParams.get(k)===v);
      return Response.json({total:same?1:0,items:same?[event]:[]});
    }});
    renderRoute("/admin/audit?"+query,{routes,locale:"en"});
    expect(await screen.findByText(event.objectId)).toBeTruthy();
    expect(calls.mock.calls.filter(([u])=>String(u).startsWith("/api/v1/audit?"))).toHaveLength(1);
  });
  it("applies scoped Almaty date filters, pages forward and clears a stale offset", async () => {
    const calls = stubApi({
      "GET /api/auth/me": { body: actor("director") },
      "GET /api/v1/audit": url => {
        const offset = url.searchParams.get("offset");
        return Response.json({ total: 26, items: [{ ...event, objectId: offset === "25" ? "second-page-fixture" : event.objectId }] });
      },
    });
    const { user } = renderRoute("/admin/audit", { routes, locale: "en" });
    await screen.findByText(event.objectId);
    await user.click(screen.getByRole("button", { name: t.next }));
    await screen.findByText("second-page-fixture");
    await user.type(screen.getByLabelText(t.userId), userId);
    await user.type(screen.getByLabelText(t.organizationId), organizationId);
    await user.type(screen.getByLabelText(t.action), event.action);
    await user.type(screen.getByLabelText(t.objectType), event.objectType);
    await user.type(screen.getByLabelText(t.objectId), event.objectId);
    fireEvent.change(screen.getByLabelText(t.from), { target: { value: "2026-11-15" } });
    fireEvent.change(screen.getByLabelText(t.to), { target: { value: "2026-11-16" } });
    await user.click(screen.getByRole("button", { name: t.apply }));
    await screen.findByText(event.objectId);
    const getAudit = calls.mock.calls.filter(([url]) => String(url).includes("/api/v1/audit?"));
    const url = new URL(String(getAudit.at(-1)?.[0]), "https://fixture.imbc.local");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      offset: "0", limit: "25", viewer: activityAuditViewer(actor("director").user), userId, organizationId, action: event.action, objectType: event.objectType, objectId: event.objectId,
      from: "2026-11-14T19:00:00.000Z", to: "2026-11-16T18:59:59.999999Z",
    });
    fireEvent.change(screen.getByLabelText(t.to), { target: { value: "2026-11-14" } });
    await user.click(screen.getByRole("button", { name: t.apply }));
    await screen.findByText(t.invalid);
    expect(calls.mock.calls.filter(([value]) => String(value).includes("/api/v1/audit?"))).toHaveLength(getAudit.length);
    expect(calls.mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
  });

  it.each(["expert", "director"] as const)("presents LPS changes and recorded names for %s without raw JSON or identifiers", async role => {
    const calls = stubApi({
      "GET /api/auth/me": { body: actor(role) },
      "GET /api/v1/lps/audit": { body: { total: 1, items: [{ ...event,
        userName: "Fixture author", organizationName: "Fixture organization",
        diff: { before: { status: "in_process" }, after: { status: "on_hold" } },
      }] } },
    });
    renderRoute("/lps/audit", { routes, locale: "en" });
    await screen.findByText("Fixture author");
    expect(screen.getByText("Fixture organization")).toBeTruthy();
    expect(screen.getByText("Before: " + en.lpsProjects.stages.in_process)).toBeTruthy();
    expect(screen.getByText("After: " + en.lpsProjects.stages.on_hold)).toBeTruthy();
    expect(screen.queryByText(userId)).toBeNull();
    expect(screen.queryByText(organizationId)).toBeNull();
    expect(document.querySelector("pre")).toBeNull();
    expect(calls.mock.calls.some(([url]) => String(url).includes("/api/v1/lps/audit?"))).toBe(true);
    expect(calls.mock.calls.some(([url]) => String(url).includes("/api/v1/audit"))).toBe(false);
  });

  it.each([
    ["operator", "operator", "/admin/audit/snapshots"],
    ["expert", "imbc", "/admin/audit"],
    ["operator", "operator", "/lps/audit"],
    ["director", "operator", "/admin/audit"],
  ] as const)("does not fetch as %s in %s at %s", async (role, type, path) => {
    const calls = stubApi({ "GET /api/auth/me": { body: actor(role, type) } });
    renderRoute(path, { routes, locale: "en" });
    await screen.findByText(t.forbidden);
    expect(calls.mock.calls.every(([url]) => String(url) === "/api/auth/me")).toBe(true);
  });

  it("includes the second 23:00 hour when Almaty moved back on 29 February", () => {
    expect(almatyDateBoundary("2024-02-29", false)).toBe("2024-02-28T18:00:00.000Z");
    expect(almatyDateBoundary("2024-02-29", true)).toBe("2024-02-29T18:59:59.999999Z");
  });

  it("binds requests to the administrator shown in the browser, when the cookie has become a director", async () => {
    const cached = actor("administrator");
    const live = { ...actor("director").user, id: eventId };
    let changed = false;
    const requests: (string | null)[] = [];
    stubApi({
      "GET /api/auth/me": { body: cached },
      "GET /api/v1/audit": url => {
        const expected = url.searchParams.get("viewer");
        requests.push(expected);
        if (changed && expected !== activityAuditViewer(live)) {
          return Response.json({ code: "forbidden", title: "Changed session" }, { status: 403 });
        }
        return Response.json({ total: 26, items: [event] });
      },
    });
    const { user } = renderRoute("/admin/audit", { routes, locale: "en" });
    await screen.findByText(event.objectId);
    changed = true;
    await user.click(screen.getByRole("button", { name: t.next }));
    await screen.findByText(t.forbidden);
    expect(requests).toEqual([activityAuditViewer(cached.user), activityAuditViewer(cached.user)]);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("rechecks a fresh audit list on foreground after a session changed in another tab", async () => {
    let changed = false;
    let pending: ((value: Response) => void) | undefined;
    focusManager.setFocused(true);
    try {
      stubApi({
        "GET /api/auth/me": { body: actor("director") },
        "GET /api/v1/audit": () => changed
          ? new Promise<Response>(resolve => { pending = resolve; })
          : Response.json({ total: 1, items: [event] }),
      });
      renderRoute("/admin/audit", { routes, locale: "en" });
      await screen.findByText(event.objectId);
      await act(async () => focusManager.setFocused(false));
      changed = true;
      await act(async () => focusManager.setFocused(true));
      await waitFor(() => expect(pending).toBeDefined());
      expect(screen.queryByRole("table")).toBeNull();
      await act(async () => pending!(Response.json({ code: "forbidden", title: "Changed session" }, { status: 403 })));
      await screen.findByText(t.forbidden);
      expect(screen.queryByText(event.objectId)).toBeNull();
    } finally {
      focusManager.setFocused(undefined);
    }
  });

  it("hides previously rendered data on refusal and checks the session", async () => {
    let forbidden = false;
    const calls = stubApi({
      "GET /api/auth/me": { body: actor("director") },
      "GET /api/v1/audit": () => forbidden
        ? Response.json({ code: "forbidden", title: "Forbidden" }, { status: 403 })
        : Response.json({ total: 26, items: [event] }),
    });
    const { user } = renderRoute("/admin/audit", { routes, locale: "en" });
    await screen.findByText(event.objectId);
    forbidden = true;
    await user.click(screen.getByRole("button", { name: t.next }));
    await screen.findByText(t.forbidden);
    expect(screen.queryByText(event.objectId)).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    await waitFor(() => expect(calls.mock.calls.filter(([url]) => String(url) === "/api/auth/me")).toHaveLength(2));
  });

  it("retires previous org data while a new request for the same user is pending", async () => {
    let client: ReturnType<typeof useQueryClient>;
    let complete: ((result: Response) => void) | undefined;
    function ObservedAudit() { client = useQueryClient(); return <AuditPage />; }
    let count = 0;
    stubApi({
      "GET /api/auth/me": { body: actor("director") },
      "GET /api/v1/audit": () => ++count === 1 ? Response.json({ total: 1, items: [event] }) :
        new Promise<Response>(resolve => { complete = resolve; }),
    });
    renderRoute("/admin/audit", { routes: [{ path: "/admin/audit", Component: ObservedAudit }], locale: "en" });
    await screen.findByText(event.objectId);
    const refreshed = actor("director");
    await act(async () => client.setQueryData(meKey, { ...refreshed, user: { ...refreshed.user, organizationId: eventId } }));
    await waitFor(() => expect(complete).toBeDefined());
    expect(screen.queryByRole("table")).toBeNull();
    await act(async () => complete!(Response.json({ total: 0, items: [] })));
    await screen.findByText(t.empty);
  });

  it.each([["kk", kk], ["ru", ru], ["en", en]] as const)("opens the current audit journal from an old snapshots bookmark in %s", async (locale, messages) => {
    const calls = stubApi({
      "GET /api/auth/me": { body: actor("director") },
      "GET /api/v1/audit": { body: { total: 1, items: [event] } },
    });
    renderRoute("/admin/audit/snapshots", { routes, locale });
    await screen.findByText(event.objectId);
    expect(screen.getByRole("heading", { name: messages.audit.title })).toBeTruthy();
    expect(screen.queryByRole("link", { name: messages.audit.snapshots })).toBeNull();
    expect(calls.mock.calls.some(([url]) => String(url).includes("/api/v1/audit/snapshots"))).toBe(false);
  });
});
