import { ROLES, type Role, type OperatorNoteRead } from "@imbc/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import { focusManager } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Me } from "@/lib/session";
import { meKey } from "@/lib/session";
import { stubApi, type ApiReply } from "./support/api";
import { renderRoute } from "./support/render";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import kk from "../messages/kk.json";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PROFILE = uuid(900),
  ORG = uuid(901),
  ACTOR = uuid(902),
  MANUFACTURER = uuid(903),
  NOTE = uuid(904),
  BASE = `/api/v1/profiles/${PROFILE}/operator-notes`,
  URL = `/companies/${PROFILE}/operator-notes`,
  TIME = "2026-11-16T04:05:06.123456Z";
const messages = { en: en.operatorNotes, ru: ru.operatorNotes, kk: kk.operatorNotes };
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
const disabled = (element: HTMLElement) =>
  element.hasAttribute("disabled") || element.getAttribute("aria-disabled") === "true";
afterEach(() => {
  vi.restoreAllMocks();
  focusManager.setFocused(undefined);
});
async function editor(user: ReturnType<typeof renderRoute>["user"]) {
  await screen.findByText("Colleague private note");
  await user.click(screen.getByRole("button", { name: en.operatorNotes.createTitle }));
  return within(await screen.findByRole("dialog"));
}
describe("Operator notes immutable text and current private scope", () => {
  it.each(["expert", "director"] as const)("shows current operator work alongside legacy notes for %s", async role => {
    const path = `/api/v1/profiles/${PROFILE}/operator-activity`;
    const requests = fixture(role, {
      [`GET ${path}`]: url => {
        expect(url.searchParams.get("kind")).toBe("note");
        return Response.json({ items: [{ id: NOTE, kind: "note", authorName: "Fixture author",
          organizationName: "Fixture operator", date: "2026-11-16", text: "Current operator note", attachments: [] }],
          hasMore: false });
      },
    });
    const { user } = renderRoute(URL, { locale: "en" });
    await screen.findByText("Colleague private note");
    expect(requests.mock.calls.some(([url]) => String(url).startsWith(path))).toBe(false);
    await user.click(screen.getByRole("button", { name: en.privateWork.staff.note }));
    await screen.findByText("Current operator note");
    expect(screen.getByText(/Fixture author · Fixture operator/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: en.operatorNotes.createTitle })).toBeNull();
  });

  it.each(["en", "ru", "kk"] as const)("shows author/date/group scope and only author delete in %s", async (locale) => {
    const mock = fixture();
    renderRoute(URL, { locale });
    await screen.findByText("Colleague private note");
    expect(screen.getAllByRole("button", { name: messages[locale].delete })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /edit|редакт|өңдеу/i })).toBeNull();
    expect(screen.getByText("Demo colleague")).toBeTruthy();
    expect(mock.mock.calls.every(([, init]) => init?.cache === "no-store")).toBe(true);
  });
  it.each(ROLES)("role %s never receives mutation controls outside operator scope", async (role) => {
    const mock = fixture(role);
    renderRoute(URL, { locale: "en" });
    if (["operator", "expert", "director"].includes(role)) {
      await screen.findByText("Colleague private note");
      expect(!!screen.queryByRole("button", { name: en.operatorNotes.createTitle })).toBe(role === "operator");
    } else {
      await waitFor(() => expect(mock.mock.calls.some(([url]) => String(url) === "/api/auth/me")).toBe(true));
      expect(screen.queryByRole("button", { name: en.operatorNotes.createTitle })).toBeNull();
      expect(screen.queryByText("Original private note")).toBeNull();
      expect(mock.mock.calls.filter(([url]) => String(url).includes("/operator-notes"))).toHaveLength(0);
    }
  });
  it("validates blank text, saves only body plus one UUID intent, and refetches current list", async () => {
    let rows = [note()],
      writes = 0;
    const mock = fixture("operator", {
      [`GET ${BASE}`]: () =>
        Response.json({
          profileId: PROFILE,
          manufacturerOrganizationId: MANUFACTURER,
          operatorOrganizationId: ORG,
          canWrite: true,
          items: rows,
          total: rows.length,
          offset: 0,
          limit: 25,
        }),
      [`POST ${BASE}`]: (_url, init) => {
        writes++;
        const input = JSON.parse(String(init?.body));
        expect(Object.keys(input)).toEqual(["body"]);
        expect(input.body).toBe("Saved user text");
        expect(new Headers(init?.headers).get("idempotency-key")).toMatch(/^[\da-f-]{36}$/);
        const saved = note({ id: uuid(920), body: input.body });
        rows = [saved, ...rows];
        return Response.json(saved, { status: 201 });
      },
    });
    const { user } = renderRoute(URL, { locale: "en" });
    await screen.findByText(/Original private note/);
    await user.click(screen.getByRole("button", { name: en.operatorNotes.createTitle }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(disabled(dialog.getByRole("button", { name: en.operatorNotes.save }))).toBe(true);
    await user.type(dialog.getByRole("textbox"), "Saved user text");
    await user.click(dialog.getByRole("button", { name: en.operatorNotes.save }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("Saved user text")).toBeTruthy();
    expect(writes).toBe(1);
    expect(mock.mock.calls.some(([url]) => String(url) === "/api/auth/me")).toBe(true);
  });
  it("lost response retains original key/body and recovers without a duplicate create", async () => {
    const keys: string[] = [],
      bodies: string[] = [];
    fixture("operator", {
      [`POST ${BASE}`]: (_url, init) => {
        keys.push(new Headers(init?.headers).get("idempotency-key")!);
        bodies.push(String(init?.body));
        return keys.length === 1
          ? Response.json({ status: 503, code: "busy" }, { status: 503 })
          : Response.json(note({ body: JSON.parse(String(init?.body)).body }), { status: 201 });
      },
    });
    const { user } = renderRoute(URL, { locale: "en" }),
      dialog = await editor(user);
    await user.type(dialog.getByRole("textbox"), "Lost response intent");
    await user.click(dialog.getByRole("button", { name: en.operatorNotes.save }));
    await dialog.findByRole("button", { name: en.operatorNotes.reload });
    expect(dialog.queryByRole("textbox")).toBeNull();
    await user.click(dialog.getByRole("button", { name: en.operatorNotes.reload }));
    expect(((await dialog.findByRole("textbox")) as HTMLTextAreaElement).value).toBe("Lost response intent");
    await user.click(dialog.getByRole("button", { name: en.operatorNotes.retryIntent }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
    expect(new Set(bodies).size).toBe(1);
  });
  it("actual403 write hides all private data and blocks repeat until fresh scope proof", async () => {
    let denied = false,
      writes = 0;
    fixture("operator", {
      [`POST ${BASE}`]: () => {
        denied = true;
        writes++;
        return Response.json({ status: 403, code: "forbidden" }, { status: 403 });
      },
      [`GET ${BASE}`]: () =>
        denied
          ? Response.json({ status: 403, code: "forbidden" }, { status: 403 })
          : Response.json({
              profileId: PROFILE,
              manufacturerOrganizationId: MANUFACTURER,
              operatorOrganizationId: ORG,
              canWrite: true,
              items: [note(), note({ id: uuid(905), body: "Colleague private note" })],
              total: 2,
              offset: 0,
              limit: 25,
            }),
    });
    const { user } = renderRoute(URL, { locale: "en" }),
      dialog = await editor(user);
    await user.type(dialog.getByRole("textbox"), "Denied private draft");
    await user.click(dialog.getByRole("button", { name: en.operatorNotes.save }));
    await dialog.findByRole("button", { name: en.operatorNotes.reload });
    expect(document.body.textContent).not.toContain("Denied private draft");
    expect(document.body.textContent).not.toContain("Original private note");
    expect(dialog.queryByRole("button", { name: en.operatorNotes.save })).toBeNull();
    await user.click(dialog.getByRole("button", { name: en.operatorNotes.reload }));
    await dialog.findByText(en.operatorNotes.errors.forbidden);
    expect(writes).toBe(1);
  });
  it("same UID orgA→B discards a late original POST201 and its private draft", async () => {
    let current = me(),
      finish: (value: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    fixture("operator", {
      "GET /api/auth/me": () => Response.json(current),
      [`POST ${BASE}`]: () => pending,
      [`GET ${BASE}`]: () =>
        Response.json({
          profileId: PROFILE,
          manufacturerOrganizationId: MANUFACTURER,
          operatorOrganizationId: current.user.organizationId,
          canWrite: true,
          items:
            current.user.organizationId === ORG
              ? [note(), note({ id: uuid(905), body: "Colleague private note" })]
              : [],
          total: current.user.organizationId === ORG ? 2 : 0,
          offset: 0,
          limit: 25,
        }),
    });
    const { user, queryClient } = renderRoute(URL, { locale: "en" }),
      dialog = await editor(user);
    await user.type(dialog.getByRole("textbox"), "Old organisation secret");
    await user.click(dialog.getByRole("button", { name: en.operatorNotes.save }));
    await waitFor(() => expect(disabled(dialog.getByRole("button", { name: en.operatorNotes.saving }))).toBe(true));
    current = me("operator", uuid(930));
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: meKey });
    });
    await screen.findByText(en.operatorNotes.empty);
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => finish(Response.json(note({ body: "Old organisation secret" }), { status: 201 })));
    expect(document.body.textContent).not.toContain("Old organisation secret");
    expect(document.body.textContent).not.toContain("Original private note");
  });
  it("background auth503 preserves hidden dirty state until explicit same-actor and current scope reload", async () => {
    let fail = false,
      failed = 0;
    fixture("operator", {
      "GET /api/auth/me": () => {
        if (fail) {
          failed++;
          return Response.json({ status: 503, code: "busy" }, { status: 503 });
        }
        return Response.json(me());
      },
    });
    const { user } = renderRoute(URL, { locale: "en" }),
      dialog = await editor(user);
    await user.type(dialog.getByRole("textbox"), "Dirty survives focus");
    fail = true;
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61000);
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(failed).toBeGreaterThan(0));
    await dialog.findByRole("button", { name: en.operatorNotes.reload });
    expect(dialog.queryByRole("textbox")).toBeNull();
    expect(document.body.textContent).not.toContain("Dirty survives focus");
    fail = false;
    await user.click(dialog.getByRole("button", { name: en.operatorNotes.reload }));
    expect(((await dialog.findByRole("textbox")) as HTMLTextAreaElement).value).toBe("Dirty survives focus");
  });
  it("author deletes with original CAS and history retains immutable text, no PUT/PATCH", async () => {
    let deleted = false;
    const mock = fixture("operator", {
      [`DELETE ${BASE}/${NOTE}`]: (_url, init) => {
        expect(JSON.parse(String(init?.body))).toEqual({ expectedUpdatedAt: TIME });
        deleted = true;
        return Response.json(
          note({ deletedAt: "2026-11-16T04:05:06.123457Z", updatedAt: "2026-11-16T04:05:06.123457Z" }),
        );
      },
      [`GET ${BASE}`]: () =>
        Response.json({
          profileId: PROFILE,
          manufacturerOrganizationId: MANUFACTURER,
          operatorOrganizationId: ORG,
          canWrite: true,
          items: deleted ? [] : [note()],
          total: deleted ? 0 : 1,
          offset: 0,
          limit: 25,
        }),
    });
    const { user } = renderRoute(URL, { locale: "en" });
    await screen.findByText(/Original private note/);
    await user.click(screen.getByRole("button", { name: en.operatorNotes.delete }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.queryByRole("textbox")).toBeNull();
    await user.click(dialog.getByRole("button", { name: en.operatorNotes.delete }));
    await screen.findByText(en.operatorNotes.empty);
    expect(mock.mock.calls.some(([, init]) => ["PUT", "PATCH"].includes(init?.method ?? ""))).toBe(false);
  });
  it("history is read only and uses old author/text, without current edits or file calls", async () => {
    const mock = fixture("director");
    const { user } = renderRoute(URL, { locale: "en" });
    await screen.findByText("Colleague private note");
    await user.click(screen.getAllByRole("button", { name: en.operatorNotes.history })[0]!);
    const dialog = within(await screen.findByRole("dialog"));
    expect(await dialog.findByText(/Original private note/)).toBeTruthy();
    expect(dialog.queryByRole("textbox")).toBeNull();
    expect(mock.mock.calls.every(([, init]) => (init?.method ?? "GET") === "GET")).toBe(true);
    expect(mock.mock.calls.some(([url]) => String(url).includes("/files"))).toBe(false);
  });
  it("409 deleted-by-other-tab reloads exact current note and never repeats a stale delete", async () => {
    let deleted = false,
      writes = 0;
    fixture("operator", {
      [`DELETE ${BASE}/${NOTE}`]: () => {
        deleted = true;
        writes++;
        return Response.json({ status: 409, code: "conflict" }, { status: 409 });
      },
      [`GET ${BASE}/${NOTE}`]: () =>
        Response.json(note({ deletedAt: "2026-11-16T04:05:06.123457Z", updatedAt: "2026-11-16T04:05:06.123457Z" })),
      [`GET ${BASE}`]: () =>
        Response.json({
          profileId: PROFILE,
          manufacturerOrganizationId: MANUFACTURER,
          operatorOrganizationId: ORG,
          canWrite: true,
          items: deleted ? [] : [note()],
          total: deleted ? 0 : 1,
          offset: 0,
          limit: 25,
        }),
    });
    const { user } = renderRoute(URL, { locale: "en" });
    await screen.findByText(/Original private note/);
    await user.click(screen.getByRole("button", { name: en.operatorNotes.delete }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(dialog.getByRole("button", { name: en.operatorNotes.delete }));
    await dialog.findByRole("button", { name: en.operatorNotes.newIntent });
    expect(dialog.queryByRole("button", { name: en.operatorNotes.delete })).toBeNull();
    await user.click(dialog.getByRole("button", { name: en.operatorNotes.newIntent }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText(en.operatorNotes.empty)).toBeTruthy();
    expect(writes).toBe(1);
  });
  it("dirty Escape cancellation retains body and returns keyboard focus only on explicit discard", async () => {
    fixture();
    const { user } = renderRoute(URL, { locale: "en" }),
      dialog = await editor(user);
    await user.type(dialog.getByRole("textbox"), "Unsaved keyboard text");
    await user.keyboard("{Escape}");
    const alert = within(await screen.findByRole("alertdialog"));
    await user.click(alert.getByRole("button", { name: en.profileEditor.stay }));
    expect((dialog.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Unsaved keyboard text");
    await user.keyboard("{Escape}");
    const confirm = within(await screen.findByRole("alertdialog"));
    await user.click(confirm.getByRole("button", { name: en.profileEditor.discard }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: en.operatorNotes.createTitle })),
    );
  });
  it("company click opens notes with safe return preserving catalog filters", async () => {
    fixture("operator", {
      [`GET /api/v1/catalog/companies/${PROFILE}`]: {
        body: {
          profileId: PROFILE,
          bin: "240100000001",
          nameEn: "Demo manufacturer",
          nameRu: "Демо производитель",
          region: "KZ-ATY",
          commodityGroups: ["A"],
          tnvedCodes: ["0101000000"],
          mainTnved: "0101000000",
          headcountTotal: 1,
          certificates: [],
          siteSurveyed: false,
          tier: "tier_1",
          unifiedRegister: false,
          worksWithCount: 0,
          updateStatus: "active",
          pendingChanges: false,
          verifiedAt: "2026-11-16T04:05:06Z",
          companyPhone: null,
          companyEmail: null,
          focalPoint: null,
        },
      },
    });
    const { user, router } = renderRoute(URL, { locale: "en" });
    await act(async () => {
      await router.navigate("/companies/" + PROFILE, { state: { from: "?q=Demo&region=KZ-ATY" } });
    });
    await screen.findByRole("heading", { level: 1, name: "Demo manufacturer" });
    await user.click(screen.getByRole("link", { name: en.operatorNotes.title }));
    await screen.findByText("Colleague private note");
    await user.click(screen.getByRole("link", { name: en.operatorNotes.backCompany }));
    await screen.findByRole("heading", { level: 1, name: "Demo manufacturer" });
    // Возврат к каталогу — первая ссылка крошек профиля; фильтры сохранены.
    const crumbs = document.querySelector(".profile-breadcrumbs") as HTMLElement;
    expect(within(crumbs).getByRole("link", { name: en.portal.company.root }).getAttribute("href")).toBe(
      "/catalog?q=Demo&region=KZ-ATY",
    );
  });
  it("soft-delete receipt opens actual before/after history without restoring an active note or editable fields", async () => {
    let removed = false;
    const after = note({ deletedAt: "2026-11-16T04:05:06.123457Z", updatedAt: "2026-11-16T04:05:06.123457Z" });
    fixture("operator", {
      [`DELETE ${BASE}/${NOTE}`]: () => {
        removed = true;
        return Response.json(after);
      },
      [`GET ${BASE}`]: () =>
        Response.json({
          profileId: PROFILE,
          manufacturerOrganizationId: MANUFACTURER,
          operatorOrganizationId: ORG,
          canWrite: true,
          items: removed ? [] : [note()],
          total: removed ? 0 : 1,
          offset: 0,
          limit: 25,
        }),
      [`GET ${BASE}/${NOTE}/history`]: {
        body: {
          items: [
            {
              id: uuid(980),
              at: after.updatedAt,
              action: "operator_note.deleted",
              actorId: ACTOR,
              actorName: "Demo author",
              before: note(),
              after,
            },
            {
              id: uuid(981),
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
    });
    const { user } = renderRoute(URL, { locale: "en" });
    await screen.findByText(/Original private note/);
    await user.click(screen.getByRole("button", { name: en.operatorNotes.delete }));
    await within(await screen.findByRole("dialog"))
      .getByRole("button", { name: en.operatorNotes.delete })
      .click();
    await screen.findByText(en.operatorNotes.lastDeleted);
    expect(screen.queryByRole("button", { name: en.operatorNotes.delete })).toBeNull();
    await user.click(screen.getByRole("button", { name: en.operatorNotes.history }));
    const dialog = within(await screen.findByRole("dialog"));
    await dialog.findByText(en.operatorNotes.before);
    expect(dialog.queryByRole("textbox")).toBeNull();
    expect(await dialog.findByText(new RegExp(en.operatorNotes.deleted))).toBeTruthy();
    await user.click(dialog.getByRole("button", { name: en.operatorNotes.close }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
  it("background503 during post-save fresh Me read cannot close the dirty editor or restore ClassD on late Me200", async () => {
    let postStarted = false,
      postRead = false,
      fail = false,
      finish: (r: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    fixture("operator", {
      "GET /api/auth/me": () => {
        if (fail) return Response.json({ status: 503, code: "busy" }, { status: 503 });
        if (postStarted && !postRead) {
          postRead = true;
          return pending;
        }
        return Response.json(me());
      },
      [`POST ${BASE}`]: (_u, init) => {
        postStarted = true;
        return Response.json(note({ body: JSON.parse(String(init?.body)).body }), { status: 201 });
      },
    });
    const { user, queryClient } = renderRoute(URL, { locale: "en" }),
      dialog = await editor(user);
    await user.type(dialog.getByRole("textbox"), "Late receipt stays fenced");
    await user.click(dialog.getByRole("button", { name: en.operatorNotes.save }));
    await waitFor(() => expect(postRead).toBe(true));
    fail = true;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: meKey });
    });
    await dialog.findByRole("button", { name: en.operatorNotes.reload });
    await act(async () => {
      finish(Response.json(me()));
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(dialog.queryByRole("textbox")).toBeNull();
    expect(document.body.textContent).not.toContain("Late receipt stays fenced");
    fail = false;
    await user.click(dialog.getByRole("button", { name: en.operatorNotes.reload }));
    expect(((await dialog.findByRole("textbox")) as HTMLTextAreaElement).value).toBe("Late receipt stays fenced");
  });
});
