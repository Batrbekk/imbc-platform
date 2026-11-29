import { createExportSubscriptionSchema, type ExportSubscription } from "@imbc/contracts";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
import { meKey, type Me } from "@/lib/session";
import { routes } from "@/router";

import en from "../messages/en.json";
import ru from "../messages/ru.json";
import { problem, stubApi } from "./support/api";
import { renderRoute } from "./support/render";

const fixtureId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const me: Me = {
  user: { id: fixtureId(1), organizationId: fixtureId(2), role: "operator", organizationType: "operator",
    fullName: null, email: "operator@subscription-test.local", locale: "en" },
  gates: { mfa: true, responsibility: true }, homePath: "/dashboard",
};
const expected = { expectedAccountId: me.user.id, expectedOrganizationId: me.user.organizationId };
const other = { ...me, user: { ...me.user, id: fixtureId(3) } };
const root = "/api/v1/catalog/subscriptions";
const page = "/catalog/subscriptions";
const id = fixtureId(10), fileId = fixtureId(11);
const filePage = `${page}/files/${fileId}`;
const download = `${root}/files/${fileId}/content`;
const now = "2026-11-18T09:00:00.000Z", later = "2026-12-01T09:00:00.000Z";
const label = en.exportSubscriptions;
// Кнопка шапки каталога (портал); заголовок самого диалога остаётся `exportSubscriptions.subscribe`.
const subscribe = en.portal.catalogue.subscribe;
const item: ExportSubscription = {
  id, name: "Pipes in Atyrau", filters: { q: "pipes", region: ["KZ-ATY"], sort: "name" }, format: "xlsx",
  period: "weekly", state: "active", pauseReason: null, createdAt: now, nextRunAt: later,
};
const scopes = (url: URL) => ({
  expectedAccountId: url.searchParams.get("expectedAccountId"),
  expectedOrganizationId: url.searchParams.get("expectedOrganizationId"),
});
const readHead = (contentType: string) => new Response(null, { headers: { "content-type": contentType } });
const xlsx = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

afterEach(() => {
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
});

const refocusOffline = () => act(async () => {
  focusManager.setFocused(false);
  onlineManager.setOnline(false);
  focusManager.setFocused(true);
});
const reconnect = () => act(async () => onlineManager.setOnline(true));

describe("export subscription workspace", () => {
  it("snapshots the current catalog search and retries uncertain creation with the same operation and owner", async () => {
    const requests: unknown[] = [];
    const parsed = [] as ReturnType<typeof createExportSubscriptionSchema.parse>[];
    stubApi({
      "GET /api/auth/me": { body: me },
      "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 2, pageSize: 25 } },
      [`POST ${root}`]: (_url, init) => {
        const body = JSON.parse(String(init?.body));
        requests.push(body);
        parsed.push(createExportSubscriptionSchema.parse(body));
        if (requests.length === 1) return Response.json({ code: "busy" }, { status: 503 });
        return Response.json(item);
      },
      [`GET ${root}`]: { body: { items: [item], next: null } },
    });
    const { router, user } = renderRoute("/catalog?q=pipes&region=KZ-ATY&page=2", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: subscribe }));
    const dialog = await screen.findByRole("dialog", { name: label.subscribe });
    await user.type(within(dialog).getByLabelText(label.name), item.name);
    await user.click(within(dialog).getByRole("button", { name: label.create }));
    await screen.findByText(label.retrySame);
    await user.click(within(dialog).getByRole("button", { name: label.create }));
    await screen.findByRole("heading", { name: label.title });
    expect(router.state.location.pathname).toBe(page);
    expect(requests).toHaveLength(2);
    expect(requests[0]).toEqual(requests[1]);
    expect(requests[0]).toMatchObject({ groupAndType: "same-product" }); // OPR-04: snapshot the portal rule on retry.
    expect(parsed[0]).toMatchObject({ ...expected, name: item.name, format: "xlsx", period: "weekly",
      filters: { q: "pipes", region: ["KZ-ATY"] }, operationId: expect.any(String) });
    expect(parsed[0]?.filters).not.toHaveProperty("page");
    expect(parsed[0]?.filters).not.toHaveProperty("pageSize");
  });

  it("pauses, resumes and deletes only personal subscriptions, then discovers the retained run history", async () => {
    let state: ExportSubscription["state"] = "active";
    const calls: unknown[] = [];
    stubApi({
      "GET /api/auth/me": { body: me },
      [`GET ${root}`]: url => {
        expect(scopes(url)).toEqual(expected);
        const archived = url.searchParams.get("archived") === "true";
        return Response.json({ items: (state === "deleted") === archived ? [{ ...item, state,
          pauseReason: state === "paused" ? "user" : null, nextRunAt: state === "active" ? later : null }] : [], next: null });
      },
      [`PATCH ${root}/${id}`]: (_url, init) => {
        const input = JSON.parse(String(init?.body));
        calls.push(input);
        state = input.state;
        return Response.json({ ...item, state });
      },
      [`DELETE ${root}/${id}`]: url => {
        calls.push(scopes(url));
        state = "deleted";
        return new Response(null, { status: 204 });
      },
      [`GET ${root}/${id}/runs`]: url => {
        expect(scopes(url)).toEqual(expected);
        return Response.json({ items: [
          { id: fixtureId(18), scheduledFor: now, ranAt: now, outcome: "success", rowCount: 17,
            file: { id: fileId, expiresAt: later }, error: null },
          { id: fixtureId(19), scheduledFor: now, ranAt: now, outcome: "failure", rowCount: null,
            file: null, error: "storage_unavailable" },
        ], next: null });
      },
      [`HEAD ${download}`]: url => { expect(scopes(url)).toEqual(expected); return readHead(xlsx); },
    });
    const { user } = renderRoute(page, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: label.pause }));
    await screen.findByText(label.states.paused);
    await user.click(screen.getByRole("button", { name: label.resume }));
    await screen.findByRole("button", { name: label.pause });
    await user.click(screen.getByRole("button", { name: label.remove }));
    const confirm = await screen.findByRole("alertdialog", { name: label.confirmRemove });
    await user.click(within(confirm).getByRole("button", { name: label.remove }));
    await screen.findByText(label.currentEmpty);
    await user.click(screen.getByRole("tab", { name: label.archive }));
    await screen.findByText(item.name);
    expect(screen.queryByRole("button", { name: label.resume })).toBeNull();
    await user.click(screen.getByRole("button", { name: label.showHistory }));
    const history = await screen.findByRole("table");
    expect(within(history).getByText(label.outcomes.success)).toBeTruthy();
    expect(within(history).getByText("17")).toBeTruthy();
    expect(within(history).getByText(label.failures.storage_unavailable)).toBeTruthy();
    const file = within(history).getByRole("link", { name: label.openFile });
    expect(file.getAttribute("href")).toBe(filePage);
    await user.click(file);
    const link = await screen.findByRole("link", { name: label.download });
    const linkUrl = new URL(link.getAttribute("href")!, window.location.origin);
    expect(linkUrl.pathname).toBe(download);
    expect(scopes(linkUrl)).toEqual(expected);
    expect(calls).toEqual([{ ...expected, state: "paused" }, { ...expected, state: "active" }, expected]);
  });

  it("passively refreshes only a due, open history, preserving the workspace and stopping after a terminal receipt", async () => {
    const scheduledFor = new Date(Date.now() + 120_000).toISOString();
    const nextRunAt = new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString();
    let complete = false;
    let passiveRuns = 0;
    let passiveSchedules = 0;
    let finish: ((response: Response) => void) | undefined;
    const isPassive = (init?: RequestInit) => new Headers(init?.headers).get("x-imbc-passive-read") === "1";
    const calls = stubApi({
      "GET /api/auth/me": { body: me },
      [`GET ${root}`]: (url, init) => {
        expect(scopes(url)).toEqual(expected);
        if (isPassive(init)) passiveSchedules++;
        return Response.json({ items: [{ ...item, nextRunAt: complete ? nextRunAt : scheduledFor }], next: null });
      },
      [`GET ${root}/${id}/runs`]: (url, init) => {
        expect(scopes(url)).toEqual(expected);
        if (isPassive(init)) {
          passiveRuns++;
          return new Promise<Response>(resolve => { finish = resolve; });
        }
        return Response.json({ items: [], next: null });
      },
    });
    renderRoute(page, { locale: "en" });
    const openHistory = await screen.findByRole("button", { name: label.showHistory });
    const realTime = Date.now();
    vi.useFakeTimers();
    vi.setSystemTime(realTime);
    try {
      fireEvent.click(openHistory);
      await act(async () => vi.advanceTimersByTimeAsync(100));
      expect(screen.getByText(label.historyEmpty)).toBeTruthy();
      await act(async () => vi.advanceTimersByTimeAsync(WORKFLOW_REFRESH_MS * 2));
      expect(passiveRuns).toBe(0);
      await act(async () => vi.advanceTimersByTimeAsync(WORKFLOW_REFRESH_MS * 2));
      expect(screen.getByText(label.runAwaitingResult)).toBeTruthy();
      await act(async () => vi.advanceTimersByTimeAsync(WORKFLOW_REFRESH_MS * 2));
      expect(passiveRuns).toBe(1);
      expect(screen.getByRole("button", { name: label.hideHistory })).toBeTruthy();
      expect(screen.getByText(label.runAwaitingResult)).toBeTruthy();
      expect(finish).toBeDefined();
      complete = true;
      await act(async () => finish!(Response.json({ items: [
        { id: fixtureId(18), scheduledFor, ranAt: new Date().toISOString(), outcome: "success",
          rowCount: 17, file: { id: fileId, expiresAt: nextRunAt }, error: null },
      ], next: null })));
      await act(async () => vi.advanceTimersByTimeAsync(WORKFLOW_REFRESH_MS * 3));
      expect(screen.getByRole("link", { name: label.openFile }).getAttribute("href")).toBe(filePage);
      expect(screen.getByRole("button", { name: label.hideHistory })).toBeTruthy();
      expect(screen.queryByText(label.runAwaitingResult)).toBeNull();
      expect(passiveRuns).toBe(1);
      expect(passiveSchedules).toBe(1);
      expect(calls.mock.calls.some(([input]) => String(input).includes("/files/"))).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it("does not poll while hidden or keep reading a due run after an authority refusal", async () => {
    let passiveRuns = 0;
    const scheduledFor = new Date(Date.now() - 31_000).toISOString();
    stubApi({
      "GET /api/auth/me": { body: me },
      [`GET ${root}`]: { body: { items: [{ ...item, nextRunAt: scheduledFor }], next: null } },
      [`GET ${root}/${id}/runs`]: (url, init) => {
        expect(scopes(url)).toEqual(expected);
        if (new Headers(init?.headers).get("x-imbc-passive-read") === "1") {
          passiveRuns++;
          return Response.json({ code: "forbidden" }, { status: 403 });
        }
        return Response.json({ items: [], next: null });
      },
    });
    renderRoute(page, { locale: "en" });
    const openHistory = await screen.findByRole("button", { name: label.showHistory });
    const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    vi.useFakeTimers();
    try {
      fireEvent.click(openHistory);
      await act(async () => vi.advanceTimersByTimeAsync(WORKFLOW_REFRESH_MS * 3));
      expect(passiveRuns).toBe(0);
      expect(screen.getByText(label.runAwaitingResult)).toBeTruthy();
      visible.mockReturnValue("visible");
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        await vi.advanceTimersByTimeAsync(100);
      });
      if (passiveRuns === 0) {
        await act(async () => vi.advanceTimersByTimeAsync(WORKFLOW_REFRESH_MS * 2));
      }
      expect(passiveRuns).toBe(1);
      expect(screen.getByText(label.scopeChanged)).toBeTruthy();
      expect(screen.queryByText(item.name)).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(WORKFLOW_REFRESH_MS * 3));
      expect(passiveRuns).toBe(1);
    } finally { visible.mockRestore(); vi.useRealTimers(); }
  });

  it("keeps the email continuation through sign-in without requesting file metadata for an anonymous visitor", async () => {
    const calls = stubApi({
      "GET /api/auth/me": problem(401, "session_expired"),
      [`HEAD ${download}`]: () => readHead(xlsx),
    });
    const { router } = renderRoute(filePage, { locale: "en" });
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(new URLSearchParams(router.state.location.search).get("returnTo")).toBe(filePage);
    await waitFor(() => expect(screen.getByRole("link", { name: en.login.button })).toBeTruthy());
    const login = new URL(screen.getByRole("link", { name: en.login.button }).getAttribute("href")!, window.location.origin);
    expect(login.pathname).toBe("/api/auth/login");
    expect(login.searchParams.get("returnTo")).toBe(filePage);
    expect(calls.mock.calls.some(call => call[1]?.method === "HEAD")).toBe(false);
  });

  it("hides the cached download offline and refuses a different owner after reconnect", async () => {
    let switched = false;
    const requests: unknown[] = [];
    stubApi({
      "GET /api/auth/me": () => Response.json(switched ? other : me),
      [`HEAD ${download}`]: url => {
        requests.push(scopes(url));
        return switched ? new Response(null, { status: 404 }) : readHead("text/csv");
      },
    });
    const { queryClient } = renderRoute(filePage, { locale: "ru" });
    await screen.findByRole("link", { name: ru.exportSubscriptions.download });
    await refocusOffline();
    await waitFor(() => expect(queryClient.getQueryState(meKey)?.fetchStatus).toBe("paused"));
    expect(screen.queryByRole("link", { name: ru.exportSubscriptions.download })).toBeNull();
    switched = true;
    await reconnect();
    await screen.findByText(ru.exportSubscriptions.unavailable);
    expect(screen.queryByRole("link", { name: ru.exportSubscriptions.download })).toBeNull();
    expect(requests[0]).toEqual(expected);
    expect(requests.at(-1)).toEqual({ ...expected, expectedAccountId: other.user.id });
  });

  it("keeps A's archive and file link hidden offline and while the same browser confirms B", async () => {
    let switched = false;
    let recover: ((response: Response) => void) | undefined;
    const second = { ...item, id: fixtureId(21), name: "Other owner's verified subscription" };
    stubApi({
      "GET /api/auth/me": () => switched ? new Promise<Response>(resolve => { recover = resolve; }) : Response.json(me),
      [`GET ${root}`]: url => {
        if (scopes(url).expectedAccountId === other.user.id) return Response.json({ items: [second], next: null });
        expect(scopes(url)).toEqual(expected);
        return Response.json({ items: url.searchParams.get("archived") === "true" ? [{ ...item, state: "deleted" }] : [], next: null });
      },
      [`GET ${root}/${id}/runs`]: url => {
        expect(scopes(url)).toEqual(expected);
        return Response.json({ items: [{ id: fixtureId(18), scheduledFor: now, ranAt: now, outcome: "success", rowCount: 17,
          file: { id: fileId, expiresAt: later }, error: null }], next: null });
      },
    });
    const { user, queryClient } = renderRoute(page, { locale: "en" });
    await user.click(await screen.findByRole("tab", { name: label.archive }));
    await screen.findByText(item.name);
    await user.click(screen.getByRole("button", { name: label.showHistory }));
    await screen.findByRole("link", { name: label.openFile });
    const hidden = () => {
      expect(screen.queryByText(item.name)).toBeNull();
      expect(screen.queryByRole("table")).toBeNull();
      expect(screen.queryByRole("link", { name: label.openFile })).toBeNull();
    };
    await refocusOffline();
    await waitFor(() => expect(queryClient.getQueryState(meKey)?.fetchStatus).toBe("paused"));
    expect(queryClient.getQueryData<Me>(meKey)?.user.id).toBe(me.user.id);
    hidden();
    switched = true;
    await reconnect();
    await waitFor(() => expect(recover).toBeDefined());
    hidden();
    await act(async () => recover!(Response.json(other)));
    await screen.findByText(second.name);
    hidden();
  });

  it("hides a paused private refresh even when the cached identity is still idle", async () => {
    stubApi({
      "GET /api/auth/me": { body: me },
      [`GET ${root}`]: { body: { items: [item], next: null } },
    });
    const { queryClient } = renderRoute(page, { locale: "en" });
    await screen.findByText(item.name);
    const listKey = ["personal-export-subscriptions", expected.expectedAccountId, expected.expectedOrganizationId, "list", false, null];
    await act(async () => {
      onlineManager.setOnline(false);
      await queryClient.invalidateQueries({ queryKey: listKey, exact: true });
    });
    expect(queryClient.getQueryState(meKey)?.fetchStatus).toBe("idle");
    expect(queryClient.getQueryState(listKey)?.fetchStatus).toBe("paused");
    await waitFor(() => expect(screen.queryByText(item.name)).toBeNull());
    expect(screen.queryByRole("button", { name: label.pause })).toBeNull();
    await reconnect();
    await screen.findByText(item.name);
  });

  it("hides an open catalog draft during an offline recheck and discards it when B is confirmed", async () => {
    let switched = false;
    const calls = stubApi({
      "GET /api/auth/me": () => Response.json(switched ? other : me),
      "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 25 } },
    });
    const { user, queryClient } = renderRoute("/catalog?q=pipes", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: subscribe }));
    const first = await screen.findByRole("dialog", { name: label.subscribe });
    await user.type(within(first).getByLabelText(label.name), "A's private draft name");
    await refocusOffline();
    await waitFor(() => expect(queryClient.getQueryState(meKey)?.fetchStatus).toBe("paused"));
    expect(screen.queryByRole("dialog", { name: label.subscribe })).toBeNull();
    expect(screen.queryByRole("button", { name: subscribe })).toBeNull();
    switched = true;
    await reconnect();
    await user.click(await screen.findByRole("button", { name: subscribe }));
    const second = await screen.findByRole("dialog", { name: label.subscribe });
    expect((within(second).getByLabelText(label.name) as HTMLInputElement).value).toBe("");
    expect(calls.mock.calls.some(call => call[1]?.method === "POST")).toBe(false);
  });

  it("keeps the new owner's draft when the previous owner's create finishes", async () => {
    let switched = false;
    let completeFirst!: (response: Response) => void;
    const firstResponse = new Promise<Response>(resolve => { completeFirst = resolve; });
    const secondName = "New owner's current draft";
    const attempts: ReturnType<typeof createExportSubscriptionSchema.parse>[] = [];
    stubApi({
      "GET /api/auth/me": () => Response.json(switched ? other : me),
      "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 25 } },
      [`POST ${root}`]: (_url, init) => {
        attempts.push(createExportSubscriptionSchema.parse(JSON.parse(String(init?.body))));
        return attempts.length === 1 ? firstResponse : Response.json({ ...item, name: secondName }, { status: 201 });
      },
      [`GET ${root}`]: { body: { items: [{ ...item, name: secondName }], next: null } },
    });
    const { user, router, queryClient } = renderRoute("/catalog?q=pipes", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: subscribe }));
    const first = await screen.findByRole("dialog", { name: label.subscribe });
    await user.type(within(first).getByLabelText(label.name), item.name);
    await user.click(within(first).getByRole("button", { name: label.create }));
    await waitFor(() => expect(attempts).toHaveLength(1));

    await refocusOffline();
    await waitFor(() => expect(queryClient.getQueryState(meKey)?.fetchStatus).toBe("paused"));
    switched = true;
    await reconnect();
    await user.click(await screen.findByRole("button", { name: subscribe }));
    const second = await screen.findByRole("dialog", { name: label.subscribe });
    await user.type(within(second).getByLabelText(label.name), secondName);
    await act(async () => completeFirst(Response.json(item, { status: 201 })));
    await waitFor(() => expect(queryClient.getMutationCache().getAll()[0]?.state.status).toBe("success"));
    expect(router.state.location.pathname).toBe("/catalog");
    expect(router.state.navigation.state).toBe("idle");
    const current = screen.getByRole("dialog", { name: label.subscribe });
    expect((within(current).getByLabelText(label.name) as HTMLInputElement).value).toBe(secondName);
    expect(attempts).toHaveLength(1);

    await user.click(within(current).getByRole("button", { name: label.create }));
    await screen.findByRole("heading", { name: label.title });
    await screen.findByText(secondName);
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toMatchObject({ ...expected, name: item.name });
    expect(attempts[1]).toMatchObject({ ...expected, expectedAccountId: other.user.id, name: secondName });
    expect(attempts[0]?.operationId).not.toBe(attempts[1]?.operationId);
  });

  it("does not replace a lazy catalog destination when an already submitted create succeeds", async () => {
    let complete!: (response: Response) => void;
    const response = new Promise<Response>(resolve => { complete = resolve; });
    let openRoute!: (value: { Component: () => null }) => void;
    const lazy = new Promise<{ Component: () => null }>(resolve => { openRoute = resolve; });
    stubApi({
      "GET /api/auth/me": { body: me },
      "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 25 } },
      [`POST ${root}`]: () => response,
      [`GET ${root}`]: { body: { items: [item], next: null } },
    });
    const { user, router, queryClient } = renderRoute("/catalog", {
      locale: "en",
      routes: [{ ...routes[0], index: false, children: [...routes[0]!.children!, { path: "pending-card", lazy: () => lazy }] }],
    });
    await user.click(await screen.findByRole("button", { name: subscribe }));
    const dialog = await screen.findByRole("dialog", { name: label.subscribe });
    await user.type(within(dialog).getByLabelText(label.name), item.name);
    await user.click(within(dialog).getByRole("button", { name: label.create }));
    await screen.findByRole("button", { name: label.saving });
    let navigation!: Promise<void>;
    await act(async () => { navigation = router.navigate("/pending-card"); });
    expect(router.state.location.pathname).toBe("/catalog");
    expect(router.state.navigation.location?.pathname).toBe("/pending-card");
    await act(async () => complete(Response.json(item, { status: 201 })));
    await waitFor(() => expect(queryClient.getMutationCache().getAll()[0]?.state.status).toBe("success"));
    expect(router.state.navigation.location?.pathname).toBe("/pending-card");
    await act(async () => { openRoute({ Component: () => null }); await navigation; });
    expect(router.state.location.pathname).toBe("/pending-card");
  });

  it("does not navigate on a successful create while the same owner's authority is unresolved", async () => {
    let complete!: (response: Response) => void;
    const response = new Promise<Response>(resolve => { complete = resolve; });
    const calls = stubApi({
      "GET /api/auth/me": { body: me },
      "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 25 } },
      [`POST ${root}`]: () => response,
      [`GET ${root}`]: { body: { items: [item], next: null } },
    });
    const { user, router, queryClient } = renderRoute("/catalog", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: subscribe }));
    const dialog = await screen.findByRole("dialog", { name: label.subscribe });
    await user.type(within(dialog).getByLabelText(label.name), item.name);
    await user.click(within(dialog).getByRole("button", { name: label.create }));
    await screen.findByRole("button", { name: label.saving });
    await refocusOffline();
    await waitFor(() => expect(queryClient.getQueryState(meKey)?.fetchStatus).toBe("paused"));
    await act(async () => complete(Response.json(item, { status: 201 })));
    await waitFor(() => expect(queryClient.getMutationCache().getAll()[0]?.state.status).toBe("success"));
    expect(router.state.location.pathname).toBe("/catalog");
    expect(router.state.navigation.state).toBe("idle");
    expect(screen.queryByRole("dialog", { name: label.subscribe })).toBeNull();
    await reconnect();
    await screen.findByRole("button", { name: subscribe });
    expect(screen.queryByRole("dialog", { name: label.subscribe })).toBeNull();
    // Ссылки «Подписки» в шапке каталога больше нет: тот же переход — пункт меню Оператора.
    await user.click(screen.getByRole("link", { name: en.portal.shell.subscriptions }));
    await screen.findByText(item.name);
    expect(calls.mock.calls.filter(call => call[1]?.method === "POST")).toHaveLength(1);
  });

  it.each(["503", "lost response"] as const)("retains the same uncertain operation after the same owner reconnects (%s)", async outcome => {
    const writes = new Map<string, ExportSubscription>();
    const attempts: ReturnType<typeof createExportSubscriptionSchema.parse>[] = [];
    let temporarilyUnavailable = false;
    stubApi({
      "GET /api/auth/me": () => temporarilyUnavailable ? Response.json({ code: "busy" }, { status: 503 }) : Response.json(me),
      "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 25 } },
      [`POST ${root}`]: (_url, init) => {
        const request = createExportSubscriptionSchema.parse(JSON.parse(String(init?.body)));
        attempts.push(request);
        // Model an acknowledged server commit with a missing or unavailable response to the browser.
        if (!writes.has(request.operationId)) writes.set(request.operationId, item);
        if (attempts.length === 1) {
          if (outcome === "lost response") throw new TypeError("fixture response lost");
          return Response.json({ code: "busy" }, { status: 503 });
        }
        return Response.json(writes.get(request.operationId));
      },
      [`GET ${root}`]: () => Response.json({ items: [...writes.values()], next: null }),
    });
    const { user, queryClient } = renderRoute("/catalog?q=pipes&region=KZ-ATY", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: subscribe }));
    const dialog = await screen.findByRole("dialog", { name: label.subscribe });
    await user.type(within(dialog).getByLabelText(label.name), item.name);
    await user.click(within(dialog).getByRole("button", { name: label.create }));
    await screen.findByText(label.retrySame);
    await refocusOffline();
    await waitFor(() => expect(queryClient.getQueryState(meKey)?.fetchStatus).toBe("paused"));
    expect(screen.queryByRole("dialog", { name: label.subscribe })).toBeNull();
    expect(screen.queryByRole("button", { name: subscribe })).toBeNull();
    expect(attempts).toHaveLength(1);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button", { name: en.catalogDownload.catalog })).toBeNull();
    if (outcome === "503") temporarilyUnavailable = true;
    await reconnect();
    if (temporarilyUnavailable) {
      await waitFor(() => expect(queryClient.getQueryState(meKey)?.status).toBe("error"));
      expect(screen.queryByRole("dialog", { name: label.subscribe })).toBeNull();
      temporarilyUnavailable = false;
      await user.click(await screen.findByRole("button", { name: en.common.retry }));
    }
    const retained = await screen.findByRole("dialog", { name: label.subscribe });
    expect((within(retained).getByLabelText(label.name) as HTMLInputElement).value).toBe(item.name);
    expect(within(retained).getByText(label.retrySame)).toBeTruthy();
    await user.click(within(retained).getByRole("button", { name: label.create }));
    await screen.findByRole("heading", { name: label.title });
    expect(await screen.findByText(item.name)).toBeTruthy();
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toEqual(attempts[0]);
    expect(attempts[0]).toMatchObject({ ...expected, name: item.name, filters: { q: "pipes", region: ["KZ-ATY"] } });
    expect(writes.size).toBe(1);
  });

  it.each(["same owner", "different owner", "denied"] as const)("hides lost-response intent during a catalog halt and recovers only for the same owner (%s)", async outcome => {
    const attempts: ReturnType<typeof createExportSubscriptionSchema.parse>[] = [];
    const writes = new Map<string, ExportSubscription>();
    const filters = "?q=pipes&region=KZ-ATY";
    let stage: "open" | "contradictory" | "recovery" = "open";
    let refusedReads = 0, automaticMeReads = 0;
    stubApi({
      "GET /api/auth/me": () => {
        if (stage === "contradictory") automaticMeReads++;
        if (stage === "recovery" && outcome === "denied")
          return Response.json({ code: "session_expired" }, { status: 401 });
        return Response.json(stage === "recovery" && outcome === "different owner" ? other : me);
      },
      "GET /api/v1/catalog/search": () => {
        if (stage === "contradictory") {
          refusedReads++;
          return Response.json({ code: "catalog_context_changed" }, { status: 409 });
        }
        return Response.json({ items: [], total: 0, page: 1, pageSize: 25 });
      },
      [`POST ${root}`]: (_url, init) => {
        const request = createExportSubscriptionSchema.parse(JSON.parse(String(init?.body)));
        attempts.push(request);
        if (!writes.has(request.operationId)) writes.set(request.operationId, item);
        if (attempts.length === 1) throw new TypeError("fixture lost the committed response");
        return Response.json(writes.get(request.operationId), { status: 201 });
      },
      [`GET ${root}`]: () => Response.json({ items: [...writes.values()], next: null }),
    });
    const { user, queryClient, router } = renderRoute(`/catalog${filters}`, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: subscribe }));
    const dialog = await screen.findByRole("dialog", { name: label.subscribe });
    await user.type(within(dialog).getByLabelText(label.name), item.name);
    await user.click(within(dialog).getByRole("button", { name: label.create }));
    await screen.findByText(label.retrySame);

    stage = "contradictory";
    await act(async () => {
      await queryClient.invalidateQueries({
        predicate: ({ queryKey }) => queryKey[0] === "catalog" && queryKey[3] === `${filters}&pageSize=20`,
      });
    });
    const retry = await screen.findByRole("button", { name: /^(Retry|Try again)$/ });
    expect(refusedReads).toBe(2);
    expect(automaticMeReads).toBe(1);
    expect(screen.queryByRole("dialog", { name: label.subscribe })).toBeNull();
    expect(screen.queryByRole("button", { name: subscribe })).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(attempts).toHaveLength(1);
    expect(writes.size).toBe(1);

    stage = "recovery";
    await user.click(retry);
    if (outcome === "denied") {
      await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
      expect(screen.queryByRole("dialog", { name: label.subscribe })).toBeNull();
      expect(attempts).toHaveLength(1);
      return;
    }
    if (outcome === "different owner") {
      const start = await screen.findByRole("button", { name: subscribe });
      expect(screen.queryByRole("dialog", { name: label.subscribe })).toBeNull();
      await user.click(start);
      const fresh = await screen.findByRole("dialog", { name: label.subscribe });
      expect((within(fresh).getByLabelText(label.name) as HTMLInputElement).value).toBe("");
      expect(attempts).toHaveLength(1);
      return;
    }
    const retained = await screen.findByRole("dialog", { name: label.subscribe });
    expect((within(retained).getByLabelText(label.name) as HTMLInputElement).value).toBe(item.name);
    expect(within(retained).getByText(label.retrySame)).toBeTruthy();
    await user.click(within(retained).getByRole("button", { name: label.create }));
    await screen.findByRole("heading", { name: label.title });
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toEqual(attempts[0]);
    expect(attempts[0]).toMatchObject({ ...expected, name: item.name, filters: { q: "pipes", region: ["KZ-ATY"] } });
    expect(writes.size).toBe(1);
  });
});
