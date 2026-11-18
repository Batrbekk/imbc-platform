import { PULL_ADMIN_SESSION_HEADER, type AdminOrganization } from "@imbc/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import { onlineManager } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { AdminPullAccess } from "@/features/admin-pull-access/panel";
import { meKey, type Me } from "@/lib/session";
import { stubApi, type ApiReply } from "./support/api";
import { renderRoute } from "./support/render";

const uuid = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const admin: Me = {
  adminSessionScope: "a".repeat(64),
  user: { id: uuid(1), organizationId: uuid(2), organizationType: "imbc", role: "administrator",
    fullName: null, email: "admin@keys-fixture.local", locale: "en" },
  gates: { mfa: true, responsibility: true }, homePath: "/admin/accounts",
};
const org = uuid(3), other = uuid(4), observer = uuid(5), id = uuid(6);
const operators: AdminOrganization[] = [
  { id: org, name: "Invented operator", type: "operator", isMajorOperator: false, accounts: [] },
  { id: other, name: "Other invented operator", type: "operator", isMajorOperator: false, accounts: [] },
  { id: observer, name: "Invented observer", type: "observer", isMajorOperator: false, accounts: [] },
];
const path = "/api/v1/admin/pull-api/" + org, keyPrefix = "0abc010abc01";
const key = keyPrefix + "." + "b".repeat(64);
const issuedAt = "2026-11-11T06:00:00.000Z";
const row = { id, keyPrefix, issuedAt, expiresAt: null, revokedAt: null, lastUsedAt: null };
const bound = { organizationId: org, sessionScope: admin.adminSessionScope };
const issueReply = { status: 201, body: { ...bound, id, keyPrefix, issuedAt, expiresAt: null, key } };
const json = ({ status = 200, body }: { status?: number; body: unknown }) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
afterEach(() => { onlineManager.setOnline(true); vi.restoreAllMocks(); });

function open(handlers: Record<string, ApiReply>, me: ApiReply = { body: admin }) {
  const fetch = stubApi({ "GET /api/auth/me": me, ...handlers });
  const view = renderRoute("/admin/accounts", { locale: "en", routes: [
    { path: "/admin/accounts", element: <AdminPullAccess organizations={operators} /> },
  ] });
  return { ...view, fetch };
}
type User = ReturnType<typeof open>["user"];

async function choose(user: User, name = "Invented operator") {
  await user.click(await screen.findByRole("combobox", { name: "Operator organization" }));
  expect(screen.queryByText("Invented observer")).toBeNull();
  await user.click(await screen.findByRole("option", { name }));
}
async function issue(user: User) {
  await user.click(await screen.findByRole("button", { name: "Issue key" }));
  const confirm = screen.getByRole("alertdialog");
  expect(confirm.textContent).toContain("Invented operator");
  await user.click(within(confirm).getByRole("button", { name: "Issue key" }));
}

it("selects a real operator, explicitly issues, copies once on request, and dismisses without caching the secret", async () => {
  let rows: unknown[] = [];
  const view = open({
    ["GET " + path]: () => json({ body: { ...bound, credentials: rows } }),
    ["POST " + path]: (_url, init) => {
      expect(new Headers(init?.headers).get(PULL_ADMIN_SESSION_HEADER)).toBe(admin.adminSessionScope);
      expect(init?.cache).toBe("no-store");
      rows = [row];
      return json(issueReply);
    },
  });
  const copied = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await choose(view.user);
  expect(await screen.findByText("This operator has no keys yet.")).toBeTruthy();
  expect(view.fetch.mock.calls.some(([, opts]) => opts?.method === "POST")).toBe(false);
  await issue(view.user);
  const dialog = await screen.findByRole("dialog", { name: "New API key" });
  expect(within(dialog).getByText(key)).toBeTruthy();
  expect(copied).not.toHaveBeenCalled();
  expect(JSON.stringify(view.queryClient.getQueryCache().getAll().map(item => item.state.data))).not.toContain(key);
  expect(view.queryClient.getMutationCache().getAll()).toHaveLength(0);
  expect(window.location.href).not.toContain(key);
  await view.user.click(within(dialog).getByRole("button", { name: "Copy key" }));
  await waitFor(() => expect(copied).toHaveBeenCalledExactlyOnceWith(key));
  expect(screen.queryByText(key)).toBeNull();
  expect(await screen.findByText("Key copied.")).toBeTruthy();
  expect(await screen.findByText(keyPrefix)).toBeTruthy();
});

it.each(["focus", "visibilitychange", "offline", "query", "paused"] as const)(
  "clears plaintext at %s before a held /me finishes and never restores the old secret", async trigger => {
    let hold = false, finish!: (response: Response) => void;
    const held = new Promise<Response>(resolve => { finish = resolve; });
    const view = open({
      ["GET " + path]: { body: { ...bound, credentials: [row] } },
      ["POST " + path]: issueReply,
    }, () => hold ? held.then(response => response.clone()) : json({ body: admin }));
    await choose(view.user);
    await issue(view.user);
    expect(await screen.findByText(key)).toBeTruthy();
    hold = true;
    await act(async () => {
      if (trigger === "query") void view.queryClient.invalidateQueries({ queryKey: meKey });
      else if (trigger === "paused") {
        onlineManager.setOnline(false);
        void view.queryClient.invalidateQueries({ queryKey: meKey });
      } else if (trigger === "visibilitychange") document.dispatchEvent(new Event(trigger));
      else window.dispatchEvent(new Event(trigger));
    });
    expect(screen.queryByText(key)).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy key" })).toBeNull();
    if (trigger === "paused") expect(view.queryClient.getQueryState(meKey)?.fetchStatus).toBe("paused");
    else if (trigger !== "offline") expect(view.queryClient.getQueryState(meKey)?.fetchStatus).toBe("fetching");
    await act(async () => {
      onlineManager.setOnline(true);
      if (trigger === "offline") window.dispatchEvent(new Event("online"));
      finish(json({ body: admin }));
    });
    await waitFor(() => expect(view.queryClient.getQueryState(meKey)?.fetchStatus).toBe("idle"));
    expect(screen.queryByText(key)).toBeNull();
    expect(await screen.findByText(keyPrefix)).toBeTruthy();
    expect(view.fetch.mock.calls.filter(([, opts]) => opts?.method === "POST")).toHaveLength(1);
  },
);

it("clears a hidden tab and waits for fresh authority when it becomes visible again", async () => {
  let visibility: DocumentVisibilityState = "visible", hold = false, finish!: (response: Response) => void;
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  const held = new Promise<Response>(resolve => { finish = resolve; });
  const view = open({ ["GET " + path]: { body: { ...bound, credentials: [row] } }, ["POST " + path]: issueReply },
    () => hold ? held.then(response => response.clone()) : json({ body: admin }));
  await choose(view.user);
  await issue(view.user);
  expect(await screen.findByText(key)).toBeTruthy();
  await act(async () => { visibility = "hidden"; document.dispatchEvent(new Event("visibilitychange")); });
  expect(screen.queryByText(key)).toBeNull();
  hold = true;
  await act(async () => { visibility = "visible"; document.dispatchEvent(new Event("visibilitychange")); });
  expect(view.queryClient.getQueryState(meKey)?.fetchStatus).toBe("fetching");
  expect(screen.queryByText(key)).toBeNull();
  await act(async () => { finish(json({ body: { ...admin, adminSessionScope: "d".repeat(64) } })); });
  await waitFor(() => expect(view.queryClient.getQueryState(meKey)?.fetchStatus).toBe("idle"));
  expect(screen.queryByText(key)).toBeNull();
  expect(screen.queryByText(keyPrefix)).toBeNull();
});

it("fences a queued copy when a second auth revalidation starts before its /me result", async () => {
  let hold = false, finish!: (response: Response) => void;
  const held = new Promise<Response>(resolve => { finish = resolve; });
  const view = open({ ["GET " + path]: { body: { ...bound, credentials: [row] } }, ["POST " + path]: issueReply },
    () => hold ? held.then(response => response.clone()) : json({ body: admin }));
  const copied = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await choose(view.user);
  await issue(view.user);
  await screen.findByText(key);
  hold = true;
  await view.user.click(screen.getByRole("button", { name: "Copy key" }));
  expect(screen.queryByText(key)).toBeNull();
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await act(async () => { finish(json({ body: admin })); });
  await waitFor(() => expect(view.queryClient.getQueryState(meKey)?.fetchStatus).toBe("idle"));
  expect(copied).not.toHaveBeenCalled();
});

it("discards a late issuance during held auth refresh and retains ambiguous reconciliation", async () => {
  let finishIssue!: (response: Response) => void, finishMe!: (response: Response) => void, hold = false;
  const heldIssue = new Promise<Response>(resolve => { finishIssue = resolve; });
  const heldMe = new Promise<Response>(resolve => { finishMe = resolve; });
  const view = open({ ["GET " + path]: { body: { ...bound, credentials: [row] } }, ["POST " + path]: () => heldIssue },
    () => hold ? heldMe.then(response => response.clone()) : json({ body: admin }));
  await choose(view.user);
  await issue(view.user);
  await waitFor(() => expect(view.fetch.mock.calls.some(([, opts]) => opts?.method === "POST")).toBe(true));
  hold = true;
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await act(async () => { finishIssue(json(issueReply)); });
  expect(screen.queryByText(key)).toBeNull();
  await act(async () => { finishMe(json({ body: admin })); });
  expect(await screen.findByText(/a key may have been issued/i)).toBeTruthy();
  await waitFor(() => expect(screen.getByRole("button", { name: "Issue key" })).toHaveProperty("disabled", true));
  expect(view.fetch.mock.calls.filter(([, opts]) => opts?.method === "POST")).toHaveLength(1);
  expect(screen.queryByText(key)).toBeNull();
});

it("refreshes an ambiguous issuance, prevents automatic/duplicate issuance, and requires explicit scoped revoke", async () => {
  let rows: unknown[] = [];
  const view = open({
    ["GET " + path]: () => json({ body: { ...bound, credentials: rows } }),
    ["POST " + path]: () => {
      rows = [row];
      return json({ status: 502, body: { title: "gateway lost the receipt" } });
    },
    ["DELETE " + path + "/" + id]: (_url, init) => {
      expect(new Headers(init?.headers).get(PULL_ADMIN_SESSION_HEADER)).toBe(admin.adminSessionScope);
      rows = [{ ...row, revokedAt: issuedAt }];
      return json({ body: { ...bound, id, revokedAt: issuedAt } });
    },
  });
  await choose(view.user);
  await issue(view.user);
  expect(await screen.findByText(/a key may have been issued/i)).toBeTruthy();
  expect(await screen.findByText(keyPrefix)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Issue key" })).toHaveProperty("disabled", true);
  expect(view.fetch.mock.calls.filter(([, opts]) => opts?.method === "POST")).toHaveLength(1);
  await view.user.click(screen.getByRole("button", { name: "Revoke key " + keyPrefix }));
  const dialog = screen.getByRole("alertdialog");
  expect(dialog.textContent).toContain(keyPrefix);
  await view.user.click(within(dialog).getByRole("button", { name: "Revoke" }));
  expect(await screen.findByText("Key revoked.")).toBeTruthy();
  await waitFor(() => expect(screen.getByRole("button", { name: "Issue key" })).toHaveProperty("disabled", false));
});

it("discards a valid-looking secret for a different organization", async () => {
  const view = open({
    ["GET " + path]: { body: { ...bound, credentials: [] } },
    ["POST " + path]: { ...issueReply, body: { ...issueReply.body, organizationId: other } },
  });
  await choose(view.user);
  await issue(view.user);
  expect(await screen.findByText(/a key may have been issued/i)).toBeTruthy();
  expect(screen.queryByText(key)).toBeNull();
});

it("clears disclosure on a same-account session change and ignores a late issue result", async () => {
  const second = { ...admin, adminSessionScope: "c".repeat(64) };
  let me = admin, resolveLate!: (value: Response) => void, postpone = false;
  const late = new Promise<Response>(resolve => { resolveLate = resolve; });
  const view = open({
    ["GET " + path]: { body: { ...bound, credentials: [] } },
    ["POST " + path]: () => postpone ? late : json(issueReply),
  }, () => json({ body: me }));
  await choose(view.user);
  await issue(view.user);
  expect(await screen.findByText(key)).toBeTruthy();
  await act(async () => {
    me = second;
    view.queryClient.setQueryData(meKey, me);
  });
  await waitFor(() => expect(screen.queryByText(key)).toBeNull());

  await act(async () => {
    me = admin;
    view.queryClient.setQueryData(meKey, me);
  });
  postpone = true;
  await choose(view.user);
  await issue(view.user);
  await waitFor(() => expect(view.fetch.mock.calls.filter(([, opts]) => opts?.method === "POST")).toHaveLength(2));
  await act(async () => {
    me = second;
    view.queryClient.setQueryData(meKey, me);
    resolveLate(json(issueReply));
  });
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "New API key" })).toBeNull());
  expect(screen.queryByText(key)).toBeNull();
});

it("a changed preflight account sends no write; nonadministrators have no management controls", async () => {
  let me = admin;
  const view = open({ ["GET " + path]: { body: { ...bound, credentials: [] } } }, () => json({ body: me }));
  await choose(view.user);
  await screen.findByRole("button", { name: "Issue key" });
  me = { ...admin, user: { ...admin.user, id: uuid(9) } };
  await issue(view.user);
  expect(await screen.findByText(/the session changed/i)).toBeTruthy();
  expect(view.fetch.mock.calls.some(([, opts]) => opts?.method === "POST")).toBe(false);
  await act(async () => {
    view.queryClient.setQueryData(meKey, { ...admin, user: { ...admin.user, role: "director" } });
  });
  await waitFor(() => expect(screen.queryByRole("combobox", { name: "Operator organization" })).toBeNull());
});

it("retires the pending disclosure when the selected operator changes and reconciles the original operator", async () => {
  let resolveLate!: (value: Response) => void;
  const late = new Promise<Response>(resolve => { resolveLate = resolve; });
  const view = open({
    ["GET " + path]: { body: { ...bound, credentials: [row] } },
    ["GET /api/v1/admin/pull-api/" + other]: { body: { ...bound, organizationId: other, credentials: [] } },
    ["POST " + path]: () => late,
  });
  await choose(view.user);
  await issue(view.user);
  await waitFor(() => expect(view.fetch.mock.calls.filter(([, opts]) => opts?.method === "POST")).toHaveLength(1));
  await choose(view.user, "Other invented operator");
  await act(async () => { resolveLate(json(issueReply)); });
  expect(await screen.findByText("This operator has no keys yet.")).toBeTruthy();
  expect(screen.queryByText(key)).toBeNull();
  await choose(view.user);
  expect(await screen.findByText(/a key may have been issued/i)).toBeTruthy();
  expect(await screen.findByText(keyPrefix)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Issue key" })).toHaveProperty("disabled", true);
});
