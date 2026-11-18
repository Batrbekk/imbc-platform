import { type Role, type OperatorNoteRead } from "@imbc/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import { focusManager } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Me } from "@/lib/session";
import { meKey } from "@/lib/session";
import { stubApi, type ApiReply } from "./support/api";
import { renderRoute } from "./support/render";
import en from "../messages/en.json";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PROFILE = uuid(900),
  ORG = uuid(901),
  ACTOR = uuid(902),
  MANUFACTURER = uuid(903),
  NOTE = uuid(904),
  BASE = `/api/v1/profiles/${PROFILE}/operator-notes`,
  URL = `/companies/${PROFILE}/operator-notes`,
  TIME = "2026-11-16T04:05:06.123456Z";
const me = (role: Role = "operator", org = ORG): Me => ({
  user: {
    id: ACTOR,
    email: `${role}@notes.local`,
    fullName: "Demo author",
    role,
    organizationId: org,
    organizationType:
      role === "operator"
        ? "operator"
        : role === "manufacturer"
          ? "manufacturer"
          : role === "observer"
            ? "observer"
            : "imbc",
    locale: "en",
  },
  gates: { mfa: true, responsibility: true },
  homePath: "/dashboard",
});
const note = (patch: Partial<OperatorNoteRead> = {}): OperatorNoteRead => ({
  id: NOTE,
  profileId: PROFILE,
  manufacturerOrganizationId: MANUFACTURER,
  operatorOrganizationId: ORG,
  operatorOrganizationName: "Demo operator",
  authorId: ACTOR,
  authorName: "Demo author",
  body: "Original private note\nFull entered text",
  createdAt: TIME,
  updatedAt: TIME,
  deletedAt: null,
  ...patch,
});
function fixture(role: Role = "operator", overrides: Record<string, ApiReply> = {}) {
  return stubApi({
    "GET /api/auth/me": { body: me(role) },
    [`GET ${BASE}`]: {
      body: {
        profileId: PROFILE,
        manufacturerOrganizationId: MANUFACTURER,
        operatorOrganizationId: role === "operator" ? ORG : null,
        canWrite: role === "operator",
        items: [
          note(),
          note({ id: uuid(905), authorId: uuid(906), authorName: "Demo colleague", body: "Colleague private note" }),
        ],
        total: 2,
        offset: 0,
        limit: 25,
      },
    },
    [`GET ${BASE}/${NOTE}/history`]: {
      body: {
        items: [
          {
            id: uuid(910),
            at: TIME,
            action: "operator_note.created",
            actorId: ACTOR,
            actorName: "Demo author",
            before: null,
            after: note(),
          },
        ],
        nextCursor: null,
      },
    },
    ...overrides,
  });
}
afterEach(() => {
  vi.restoreAllMocks();
  focusManager.setFocused(undefined);
});
async function editor(user: ReturnType<typeof renderRoute>["user"]) {
  await screen.findByText("Colleague private note");
  await user.click(screen.getByRole("button", { name: en.operatorNotes.createTitle }));
  return within(await screen.findByRole("dialog"));
}
describe("Operator notes current lifetime before outbound mutations", () => {
  it("synchronous A→B→A observation permanently retires the original preflight", async () => {
    let stalled = false, release!: (value: Response) => void;
    const mock = fixture("operator", {
      "GET /api/auth/me": () => stalled ? new Promise(resolve => { release = resolve; }) : Response.json(me()),
      [`POST ${BASE}`]: () => Response.json(note({ body: "Retired A intent" }), { status: 201 }),
    });
    const { user, queryClient } = renderRoute(URL, { locale: "en" }), dialog = await editor(user);
    await user.type(dialog.getByRole("textbox"), "Retired A intent"); stalled = true;
    await user.click(dialog.getByRole("button", { name: en.operatorNotes.save }));
    await waitFor(() => expect(release).toBeTypeOf("function"));
    await act(() => { queryClient.setQueryData(meKey, me("operator", uuid(930))); queryClient.setQueryData(meKey, me()); });
    stalled = false; await act(async () => { release(Response.json(me())); });
    expect(mock.mock.calls.filter(([url, init]) => String(url) === BASE && init?.method === "POST")).toHaveLength(0);
    expect(queryClient.getQueryData<Me>(meKey)?.user.organizationId).toBe(ORG);
  });
  it("a discarded delete preflight never sends DELETE after leaving the page", async () => {
    let stalled = false, release!: (value: Response) => void;
    const mock = fixture("operator", {
      "GET /api/auth/me": () => stalled ? new Promise(resolve => { release = resolve; }) : Response.json(me()),
      [`DELETE ${BASE}/${NOTE}`]: () => Response.json(note({ deletedAt: TIME })),
    });
    const { user, router } = renderRoute(URL, { locale: "en" });
    await screen.findByText("Colleague private note");
    await user.click(screen.getByRole("button", { name: en.operatorNotes.delete }));
    const dialog = within(await screen.findByRole("dialog")); stalled = true;
    await user.click(dialog.getByRole("button", { name: en.operatorNotes.delete }));
    await waitFor(() => expect(release).toBeTypeOf("function"));
    await act(() => router.navigate("/catalog"));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: en.profileEditor.discard }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/catalog"));
    stalled = false; await act(async () => { release(Response.json(me())); });
    expect(mock.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(0);
  });
  it("a new organisation observed while the list proof is pending prevents POST and old list insertion", async () => {
    let stalled = false, release!: (value: Response) => void, current = me();
    const list = () => ({ profileId: PROFILE, manufacturerOrganizationId: MANUFACTURER,
      operatorOrganizationId: current.user.organizationId, canWrite: true,
      items: current.user.organizationId === ORG ? [note(), note({ id: uuid(905), body: "Colleague private note" })] : [],
      total: current.user.organizationId === ORG ? 2 : 0, offset: 0, limit: 25 });
    const mock = fixture("operator", { "GET /api/auth/me": () => Response.json(current),
      [`GET ${BASE}`]: () => stalled ? new Promise(resolve => { release = resolve; }) : Response.json(list()),
      [`POST ${BASE}`]: () => Response.json(note(), { status: 201 }) });
    const { user, queryClient } = renderRoute(URL, { locale: "en" }), dialog = await editor(user);
    await user.type(dialog.getByRole("textbox"), "Old list-bound intent"); stalled = true;
    await user.click(dialog.getByRole("button", { name: en.operatorNotes.save }));
    await waitFor(() => expect(release).toBeTypeOf("function"));
    const oldList = list(); current = me("operator", uuid(930)); stalled = false;
    await act(() => { queryClient.setQueryData(meKey, current); });
    await screen.findByText(en.operatorNotes.empty);
    await act(async () => { release(Response.json(oldList)); });
    expect(mock.mock.calls.filter(([url, init]) => String(url) === BASE && init?.method === "POST")).toHaveLength(0);
    expect(document.body.textContent).not.toContain("Old list-bound intent");
    expect(document.body.textContent).not.toContain("Original private note");
  });
  it("role change during Me preflight cannot revive operator mutation rights", async () => {
    let stalled = false, release!: (value: Response) => void;
    const mock = fixture("operator", { "GET /api/auth/me": () => stalled ? new Promise(resolve => { release = resolve; }) : Response.json(me()),
      [`POST ${BASE}`]: () => Response.json(note(), { status: 201 }) });
    const { user, queryClient } = renderRoute(URL, { locale: "en" }), dialog = await editor(user);
    await user.type(dialog.getByRole("textbox"), "Old role intent"); stalled = true;
    await user.click(dialog.getByRole("button", { name: en.operatorNotes.save }));
    await waitFor(() => expect(release).toBeTypeOf("function"));
    await act(() => { queryClient.setQueryData(meKey, me("director")); });
    await screen.findByText(en.operatorNotes.readOnly);
    stalled = false; await act(async () => { release(Response.json(me())); });
    expect(queryClient.getQueryData<Me>(meKey)?.user.role).toBe("director");
    expect(mock.mock.calls.filter(([url, init]) => String(url) === BASE && init?.method === "POST")).toHaveLength(0);
  });
  it("leaving and returning to the same profile never revives a prior component's preflight", async () => {
    let stalled = false, release!: (value: Response) => void;
    const mock = fixture("operator", { "GET /api/auth/me": () => stalled ? new Promise(resolve => { release = resolve; }) : Response.json(me()),
      [`POST ${BASE}`]: () => Response.json(note({ body: "Old route secret" }), { status: 201 }) });
    const { user, router } = renderRoute(URL, { locale: "en" }), dialog = await editor(user);
    await user.type(dialog.getByRole("textbox"), "Old route secret"); stalled = true;
    await user.click(dialog.getByRole("button", { name: en.operatorNotes.save }));
    await waitFor(() => expect(release).toBeTypeOf("function"));
    await act(() => router.navigate("/catalog"));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: en.profileEditor.discard }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/catalog")); stalled = false;
    await act(() => router.navigate(URL)); await screen.findByText("Colleague private note");
    await act(async () => { release(Response.json(me())); });
    expect(mock.mock.calls.filter(([url, init]) => String(url) === BASE && init?.method === "POST")).toHaveLength(0);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("current list denial during fresh proof hides private content before any create", async () => {
    let denied = false;
    const mock = fixture("operator", { [`GET ${BASE}`]: () => denied
      ? Response.json({ status: 403, code: "forbidden" }, { status: 403 })
      : Response.json({ profileId: PROFILE, manufacturerOrganizationId: MANUFACTURER, operatorOrganizationId: ORG,
          canWrite: true, items: [note(), note({ id: uuid(905), body: "Colleague private note" })], total: 2, offset: 0, limit: 25 }),
      [`POST ${BASE}`]: () => Response.json(note(), { status: 201 }) });
    const { user } = renderRoute(URL, { locale: "en" }), dialog = await editor(user);
    await user.type(dialog.getByRole("textbox"), "Denied preflight intent"); denied = true;
    await user.click(dialog.getByRole("button", { name: en.operatorNotes.save }));
    await dialog.findByRole("button", { name: en.operatorNotes.reload });
    expect(mock.mock.calls.filter(([url, init]) => String(url) === BASE && init?.method === "POST")).toHaveLength(0);
    expect(document.body.textContent).not.toContain("Denied preflight intent");
    expect(document.body.textContent).not.toContain("Original private note");
  });
});
