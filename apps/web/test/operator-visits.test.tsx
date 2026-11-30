import { ROLES, type Role, type OperatorVisitRead, type OperatorVisitReviewRead } from "@imbc/contracts";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { focusManager } from "@tanstack/react-query";
import { StrictMode } from "react";
import type { RouteObject } from "react-router";
import { afterEach, describe, it, expect, vi } from "vitest";
import type { Me } from "@/lib/session";
import { meKey } from "@/lib/session";
import { WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
import { routes } from "@/router";
import { visitReturn } from "@/features/operator-visits/return";
import { stubReview, REVIEW_QUEUE, REVIEW_NAME } from "./support/review-workflow";
import { stubApi, type ApiReply } from "./support/api";
import { renderRoute } from "./support/render";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import kk from "../messages/kk.json";
// Имя пользователя есть и в меню аккаунта оболочки; проверки имени автора — по странице, без него.
const PAGE = { ignore: "script, style, #account-menu *" };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  P = id(1700),
  O = id(1701),
  A = id(1702),
  V = id(1703),
  F = id(1704),
  PIN = id(1705),
  TIME = "2026-11-17T00:00:00.000001Z";
const base = `/api/v1/profiles/${P}/operator-visits`,
  staff = `/api/v1/profiles/${P}/operator-visit-reviews`,
  url = `/companies/${P}/operator-visits`,
  staffUrl = `/imbc/profiles/${P}/operator-visits`,
  messages = { en: en.operatorVisits, ru: ru.operatorVisits, kk: kk.operatorVisits };
const me = (role: Role = "operator", org = O): Me => ({
  user: {
    id: A,
    email: "actor@visits.local",
    fullName: "Visit author",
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
const row = (patch: Partial<OperatorVisitRead> = {}): OperatorVisitRead => ({
  id: V,
  profileId: P,
  operatorOrganizationId: O,
  visitedOn: "2024-02-29",
  file: null,
  recordedBy: A,
  recordedByName: "Visit author",
  recordedAt: TIME,
  ...patch,
});
const reviewed = (patch: Partial<OperatorVisitReviewRead> = {}): OperatorVisitReviewRead => ({
  ...row(),
  operatorOrganizationName: "Private operator",
  decision: "waiting",
  decidedBy: null,
  decidedByName: null,
  decidedAt: null,
  ...patch,
});
const collection = (items: OperatorVisitRead[] = [row()]) => ({
  profileId: P,
  organizationName: "Visible fixture company",
  items,
  total: items.length,
  offset: 0,
  limit: 25,
});
function fixture(role: Role = "operator", overrides: Record<string, ApiReply> = {}) {
  return stubApi({
    "GET /api/auth/me": { body: me(role) },
    [`GET ${base}`]: { body: collection() },
    [`GET ${base}/${V}`]: { body: row() },
    [`GET ${staff}`]: { body: { ...collection([reviewed()]), canDecide: role === "expert" } },
    [`GET ${staff}/${V}`]: { body: reviewed() },
    [`GET ${staff}/${V}/history`]: {
      body: {
        items: [
          {
            id: id(1800),
            action: "operator_visit.created",
            at: TIME,
            actorName: "Visit author",
            before: null,
            after: reviewed(),
          },
        ],
        nextCursor: null,
      },
    },
    ...overrides,
  });
}
const reply = (status: number, code: string) => Response.json({ status, code, title: code }, { status });
const disabled = (e: HTMLElement) => e.hasAttribute("disabled") || e.getAttribute("aria-disabled") === "true";
afterEach(() => {
  vi.restoreAllMocks();
  focusManager.setFocused(undefined);
});
async function openCreate(user: ReturnType<typeof renderRoute>["user"]) {
  await screen.findByText("Visit author", PAGE);
  await user.click(screen.getByRole("button", { name: en.operatorVisits.create }));
  return within(await screen.findByRole("dialog"));
}
describe("OPR21/IMBC04 mounted operator visits", () => {
  it("passively refreshes an outstanding staff decision and stops when it reaches a final state", async () => {
    let reads = 0;
    const calls = fixture("expert", { [`GET ${staff}`]: () => {
      const visit = ++reads === 1 ? reviewed() : reviewed({
        decision: "validated", decidedBy: A, decidedByName: "Second SME", decidedAt: TIME,
      });
      return Response.json({ ...collection([visit]), canDecide: true });
    } });
    const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    try {
      renderRoute(staffUrl, { locale: "en" });
      await screen.findByText(messages.en.states.waiting);
      vi.useFakeTimers();
      visible.mockReturnValue("visible");
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(screen.getByText(messages.en.states.validated)).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(WORKFLOW_REFRESH_MS * 3));
      expect(calls.mock.calls.filter(([url]) => String(url).startsWith(`${staff}?`))
        .map(([, init]) => new Headers(init?.headers).get("x-imbc-passive-read"))).toEqual([null, "1"]);
      expect(calls.mock.calls.some(([url]) => String(url).includes(`${staff}/`) || String(url).includes("/files/"))).toBe(false);
    } finally {
      vi.useRealTimers();
      visible.mockRestore();
    }
  });
  it("drops a delayed passive list result after a newer proof of the same staff actor without latching a refusal", async () => {
    let end: ((value: Response) => void) | undefined;
    const calls = fixture("expert", { [`GET ${staff}`]: (_url, init) => {
      if (new Headers(init?.headers).get("x-imbc-passive-read") === "1" && !end) {
        return new Promise<Response>(resolve => { end = resolve; });
      }
      return Response.json({ ...collection([reviewed()]), canDecide: true });
    } });
    const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    try {
      const { queryClient } = renderRoute(staffUrl, { locale: "en" });
      await screen.findByText(messages.en.states.waiting);
      vi.useFakeTimers();
      visible.mockReturnValue("visible");
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(end).toBeTypeOf("function");
      const prior = queryClient.getQueryState(meKey)?.dataUpdateCount ?? 0;
      await act(async () => {
        await queryClient.refetchQueries({ queryKey: meKey, exact: true });
        end!(Response.json({ ...collection([]), organizationName: "Outdated list", canDecide: true }));
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(queryClient.getQueryState(meKey)?.dataUpdateCount).toBeGreaterThan(prior);
      expect(screen.getByText(messages.en.states.waiting)).toBeTruthy();
      expect(screen.queryByText("Outdated list")).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(WORKFLOW_REFRESH_MS * 3));
      expect(calls.mock.calls.filter(([url, init]) => String(url).startsWith(`${staff}?`) &&
        new Headers(init?.headers).get("x-imbc-passive-read") === "1").length).toBeGreaterThan(1);
    } finally {
      visible.mockRestore();
      vi.useRealTimers();
    }
  });
  it.each(["en", "ru", "kk"] as const)(
    "renders operator-only immutable facts and optional exact file in %s",
    async (locale) => {
      const mock = fixture();
      renderRoute(url, { locale });
      await screen.findByText("Visit author", PAGE);
      expect(screen.getByRole("button", { name: messages[locale].create })).toBeTruthy();
      expect(screen.queryByText(messages[locale].decision)).toBeNull();
      expect(screen.queryByText(messages[locale].states.waiting)).toBeNull();
      expect(mock.mock.calls.every(([, init]) => init?.cache === "no-store")).toBe(true);
    },
  );
  it.each(ROLES)("role %s receives only the correct operator or staff projection", async (role) => {
    const mock = fixture(role);
    renderRoute(role === "operator" ? url : staffUrl, { locale: "en" });
    if (["operator", "expert", "director"].includes(role)) {
      await screen.findByText("Visit author", PAGE);
      expect(!!screen.queryByRole("button", { name: en.operatorVisits.create })).toBe(role === "operator");
      // Visits of the new operator section: the expert and the director (owner's decision 30.11.2026).
      expect(!!screen.queryByRole("button", { name: en.privateWork.staff.visit })).toBe(role === "expert" || role === "director");
    } else {
      await waitFor(() => expect(mock.mock.calls.some(([u]) => String(u).includes("/auth/me"))).toBe(true));
      expect(screen.queryByText("Visit author", PAGE)).toBeNull();
      expect(mock.mock.calls.filter(([u]) => String(u).includes("/operator-visit"))).toHaveLength(0);
    }
  });
  it("director reads the visits of the new operator section, read only (owner's decision 30.11.2026, OPR-22)", async () => {
    const activity = `/api/v1/profiles/${P}/operator-activity`;
    const mock = fixture("director", {
      [`GET ${activity}`]: {
        body: {
          items: [{ id: id(1890), kind: "visit", authorName: "Synthetic visitor", organizationName: "Synthetic operator",
            date: "2026-11-20", text: "Synthetic visit text", attachments: [] }],
          hasMore: false,
        },
      },
    });
    const { user } = renderRoute(staffUrl, { locale: "en" });
    await screen.findByText("Visit author", PAGE);
    await user.click(screen.getByRole("button", { name: en.privateWork.staff.visit }));
    expect(await screen.findByText("Synthetic visit text")).toBeTruthy();
    const read = mock.mock.calls.find(([u]) => String(u).startsWith(activity));
    expect(new URL(String(read?.[0]), "http://x").searchParams.get("kind")).toBe("visit");
    expect(mock.mock.calls.filter(([, init]) => init?.method && init.method !== "GET")).toHaveLength(0);
  });
  it("director opens full history and preserved exact version without any decision or upload request", async () => {
    const file = {
      fileId: F,
      versionId: PIN,
      versionNumber: 3,
      originalName: "Historic visit.pdf",
      byteSize: 99,
      mediaType: "application/pdf",
      uploadedAt: TIME,
      contentAvailable: true,
      canDownload: true,
    };
    const mock = fixture("director", {
      [`GET ${staff}/${V}`]: { body: reviewed({ file }) },
      [`GET ${staff}/${V}/history`]: {
        body: {
          items: [
            {
              id: id(1800),
              action: "operator_visit.created",
              at: TIME,
              actorName: "Visit author",
              before: null,
              after: reviewed({ file }),
            },
          ],
          nextCursor: null,
        },
      },
    });
    const { user } = renderRoute(staffUrl, { locale: "en" });
    await screen.findByText("Visit author", PAGE);
    await user.click(screen.getByRole("button", { name: en.operatorVisits.details }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText("Historic visit.pdf")).toBeTruthy();
    expect(dialog.queryByRole("button", { name: en.operatorVisits.saveDecision })).toBeNull();
    await user.click(dialog.getByRole("button", { name: en.operatorVisits.history }));
    const history = within(await screen.findByRole("dialog"));
    await history.findByText("Historic visit.pdf");
    expect(history.getByRole("link").getAttribute("href")).toBe(`/api/v1/files/${F}/content?version=3`);
    expect(mock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
  });
  it("creates exact user date with one immutable request key, no author/decision/pin fields", async () => {
    let items = [row()];
    const mock = fixture("operator", {
      [`GET ${base}`]: () => Response.json(collection(items)),
      [`POST ${base}`]: (_u, init) => {
        const body = JSON.parse(String(init?.body));
        expect(body).toEqual({ visitedOn: "2023-05-07", fileId: null });
        expect(new Headers(init?.headers).get("idempotency-key")).toMatch(/^[\da-f-]{36}$/);
        const saved = row({ id: id(1710), visitedOn: body.visitedOn, recordedByName: "New author" });
        items = [saved, ...items];
        return Response.json(saved, { status: 201 });
      },
    });
    const { user } = renderRoute(url, { locale: "en" }),
      dialog = await openCreate(user);
    expect(disabled(dialog.getByRole("button", { name: en.operatorVisits.save }))).toBe(true);
    expect((dialog.getByLabelText(en.operatorVisits.visitedOn) as HTMLInputElement).value).toBe("");
    fireEvent.change(dialog.getByLabelText(en.operatorVisits.visitedOn), { target: { value: "2023-05-07" } });
    await user.click(dialog.getByRole("button", { name: en.operatorVisits.save }));
    await screen.findByText("New author");
    expect(mock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });
  it("successful private upload is Save-usable but never previews bytes before owner binding", async () => {
    const candidate = {
      fileId: F,
      versionId: PIN,
      versionNumber: 1,
      originalName: "Candidate visit.pdf",
      byteSize: 10,
      mediaType: "application/pdf",
      uploadedAt: TIME,
      contentAvailable: true,
      canDownload: false,
    };
    let saved = false;
    fixture("operator", {
      [`POST ${base}/files`]: { status: 201, body: { upload: candidate } },
      [`GET ${base}`]: () =>
        Response.json(collection(saved ? [row({ file: { ...candidate, canDownload: true } })] : [row()])),
      [`POST ${base}`]: (_u, init) => {
        expect(JSON.parse(String(init?.body))).toEqual({ visitedOn: "2024-04-09", fileId: F });
        saved = true;
        return Response.json(row({ file: { ...candidate, canDownload: true } }), { status: 201 });
      },
    });
    const { user } = renderRoute(url, { locale: "en" }),
      dialog = await openCreate(user);
    fireEvent.change(dialog.getByLabelText(en.operatorVisits.visitedOn), { target: { value: "2024-04-09" } });
    await user.upload(
      dialog.getByLabelText(en.operatorVisits.optionalFile),
      new File(["pdf"], "candidate.pdf", { type: "application/pdf" }),
    );
    await dialog.findByText(candidate.originalName);
    expect(dialog.queryByRole("link")).toBeNull();
    await user.click(dialog.getByRole("button", { name: en.operatorVisits.save }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("link", { name: /Download version/ }).getAttribute("href")).toBe(
      `/api/v1/files/${F}/content?version=1`,
    );
  });
  it("SME submits the visible decision using exact previous cursor, while operator data never gains decisions", async () => {
    let current = reviewed();
    const mock = fixture("expert", {
      [`GET ${staff}`]: () => Response.json({ ...collection([current]), canDecide: true }),
      [`GET ${staff}/${V}`]: () => Response.json(current),
      [`POST ${staff}/${V}/decision`]: (_u, init) => {
        expect(JSON.parse(String(init?.body))).toEqual({
          decision: "validated",
          expectedDecision: "waiting",
          expectedDecidedAt: null,
        });
        current = reviewed({
          decision: "validated",
          decidedBy: A,
          decidedByName: "SME",
          decidedAt: "2026-11-17T00:00:00.000002Z",
        });
        return Response.json(current, { status: 201 });
      },
    });
    const { user } = renderRoute(staffUrl, { locale: "en" });
    await screen.findByText("Visit author", PAGE);
    await user.click(screen.getByRole("button", { name: en.operatorVisits.details }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(dialog.getByRole("button", { name: en.operatorVisits.states.validated }));
    await user.click(dialog.getByRole("button", { name: en.operatorVisits.saveDecision }));
    await dialog.findByText(/SME$/);
    expect(mock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });
  it("exact stale SME CAS409 offers explicit reload without losing chosen decision", async () => {
    let current = reviewed(),
      attempt = 0;
    fixture("expert", {
      [`GET ${staff}/${V}`]: () => Response.json(current),
      [`POST ${staff}/${V}/decision`]: (_u, init) => {
        attempt++;
        if (attempt === 1) {
          current = reviewed({
            decision: "validated",
            decidedBy: A,
            decidedByName: "Other SME",
            decidedAt: "2026-11-17T00:00:00.000003Z",
          });
          return reply(409, "conflict");
        }
        expect(JSON.parse(String(init?.body))).toEqual({
          decision: "rejected",
          expectedDecision: "validated",
          expectedDecidedAt: current.decidedAt,
        });
        return Response.json(
          reviewed({
            decision: "rejected",
            decidedBy: A,
            decidedByName: "SME",
            decidedAt: "2026-11-17T00:00:00.000004Z",
          }),
        );
      },
    });
    const { user } = renderRoute(staffUrl, { locale: "en" });
    await screen.findByText("Visit author", PAGE);
    await user.click(screen.getByRole("button", { name: en.operatorVisits.details }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(dialog.getByRole("button", { name: en.operatorVisits.states.rejected }));
    await user.click(dialog.getByRole("button", { name: en.operatorVisits.saveDecision }));
    await dialog.findByText(en.operatorVisits.errors.conflict);
    await user.click(dialog.getByRole("button", { name: en.operatorVisits.reloadKeep }));
    await dialog.findByText(/Other SME$/);
    expect(dialog.getByRole("button", { name: en.operatorVisits.states.rejected }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    await user.click(dialog.getByRole("button", { name: en.operatorVisits.saveDecision }));
    await dialog.findByText(/SME$/);
    expect(attempt).toBe(2);
  });
  it("lost creation response retains exact request/body;503 hides dirty editor until same actor and scope reload", async () => {
    const writes: { body: string; key: string | null }[] = [];
    fixture("operator", {
      [`POST ${base}`]: (_u, init) => {
        writes.push({ body: String(init?.body), key: new Headers(init?.headers).get("idempotency-key") });
        if (writes.length === 1) return reply(503, "busy");
        return Response.json(row({ id: id(1720) }), { status: 201 });
      },
    });
    const { user } = renderRoute(url, { locale: "en" }),
      dialog = await openCreate(user);
    fireEvent.change(dialog.getByLabelText(en.operatorVisits.visitedOn), { target: { value: "2024-05-12" } });
    await user.click(dialog.getByRole("button", { name: en.operatorVisits.save }));
    await dialog.findByText(en.operatorVisits.errors.busy);
    expect(dialog.queryByLabelText(en.operatorVisits.visitedOn)).toBeNull();
    await user.click(dialog.getByRole("button", { name: en.operatorVisits.reload }));
    await dialog.findByLabelText(en.operatorVisits.visitedOn);
    expect((dialog.getByLabelText(en.operatorVisits.visitedOn) as HTMLInputElement).value).toBe("2024-05-12");
    await user.click(dialog.getByRole("button", { name: en.operatorVisits.retryIntent }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);
  });
  it("committed SME decision with lost response retries the original full CAS and key after fresh recovery", async () => {
    let current = reviewed();
    const writes: { body: string; key: string | null }[] = [];
    fixture("expert", {
      [`GET ${staff}`]: () => Response.json({ ...collection([current]), canDecide: true }),
      [`GET ${staff}/${V}`]: () => Response.json(current),
      [`POST ${staff}/${V}/decision`]: (_u, init) => {
        writes.push({ body: String(init?.body), key: new Headers(init?.headers).get("idempotency-key") });
        if (writes.length === 1) {
          current = reviewed({
            decision: "validated",
            decidedBy: A,
            decidedByName: "Committed SME",
            decidedAt: "2026-11-17T00:00:00.000010Z",
          });
          return reply(503, "busy");
        }
        return Response.json(current, { status: 201 });
      },
    });
    const { user } = renderRoute(staffUrl, { locale: "en" });
    await screen.findByText("Visit author", PAGE);
    await user.click(screen.getByRole("button", { name: en.operatorVisits.details }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(dialog.getByRole("button", { name: en.operatorVisits.states.validated }));
    await user.click(dialog.getByRole("button", { name: en.operatorVisits.saveDecision }));
    await dialog.findByText(en.operatorVisits.errors.busy);
    await user.click(dialog.getByRole("button", { name: en.operatorVisits.reload }));
    await dialog.findByText(/Committed SME$/);
    await user.click(dialog.getByRole("button", { name: en.operatorVisits.retryIntent }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]).toEqual(writes[0]);
    expect(JSON.parse(writes[1]!.body)).toEqual({
      decision: "validated",
      expectedDecision: "waiting",
      expectedDecidedAt: null,
    });
  });
  it.each(["operator", "expert"] as const)(
    "discard while %s preflight is held fences the old business request before suspended navigation",
    async (role) => {
      let hold = false,
        release!: (r: Response) => void;
      const pending = new Promise<Response>((resolve) => {
        release = resolve;
      });
      const mock = fixture(role, { "GET /api/auth/me": () => (hold ? pending : Response.json(me(role))) });
      let completeDestination!: () => void;
      const heldDestination = new Promise<void>(resolve => { completeDestination = resolve; });
      const suspend = (items: RouteObject[]): RouteObject[] => items.map(route => route.index ? route : ({...route, ...(route.path === "catalog" ? {loader: () => heldDestination} : {}), children: route.children ? suspend(route.children) : undefined}));
      const { user, router } = renderRoute(role === "operator" ? url : staffUrl, { locale: "en", routes: suspend(routes) });
      await screen.findByText("Visit author", PAGE);
      await user.click(
        screen.getByRole("button", {
          name: role === "operator" ? en.operatorVisits.create : en.operatorVisits.details,
        }),
      );
      const dialog = within(await screen.findByRole("dialog"));
      if (role === "operator")
        fireEvent.change(dialog.getByLabelText(en.operatorVisits.visitedOn), { target: { value: "2024-06-02" } });
      else await user.click(dialog.getByRole("button", { name: en.operatorVisits.states.rejected }));
      hold = true;
      await user.click(
        dialog.getByRole("button", {
          name: role === "operator" ? en.operatorVisits.save : en.operatorVisits.saveDecision,
        }),
      );
      void router.navigate("/catalog");
      const discard = await screen.findByRole("button", { name: en.profileEditor.discard });
      await user.click(discard);
      await act(async () => release(Response.json(me(role))));
      await waitFor(() => expect(mock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0));
      expect(router.state.navigation.state).toBe("loading");
      await act(async () => completeDestination());
    },
  );
  it("upload403 latches whole parent authority, hides old private facts and removes Save", async () => {
    fixture("operator", { [`POST ${base}/files`]: () => reply(403, "forbidden") });
    const { user } = renderRoute(url, { locale: "en" }),
      dialog = await openCreate(user);
    fireEvent.change(dialog.getByLabelText(en.operatorVisits.visitedOn), { target: { value: "2024-04-09" } });
    await user.upload(
      dialog.getByLabelText(en.operatorVisits.optionalFile),
      new File(["pdf"], "candidate.pdf", { type: "application/pdf" }),
    );
    await dialog.findByText(en.operatorVisits.errors.forbidden);
    expect(dialog.queryByRole("button", { name: en.operatorVisits.save })).toBeNull();
    expect(screen.queryByText("Visit author", PAGE)).toBeNull();
  });
  it("same UID organisation move fences delayed upload201 and preserves the independently fresh global Me", async () => {
    let release!: (r: Response) => void;
    const held = new Promise<Response>((resolve) => {
      release = resolve;
    });
    fixture("operator", { [`POST ${base}/files`]: () => held });
    const { user, queryClient } = renderRoute(url, { locale: "en" }),
      dialog = await openCreate(user);
    await user.upload(
      dialog.getByLabelText(en.operatorVisits.optionalFile),
      new File(["pdf"], "candidate.pdf", { type: "application/pdf" }),
    );
    await act(async () => {
      queryClient.setQueryData(meKey, me("operator", id(1770)));
    });
    await act(async () =>
      release(
        Response.json(
          {
            upload: {
              fileId: F,
              versionId: PIN,
              versionNumber: 1,
              originalName: "Old organization file.pdf",
              byteSize: 10,
              mediaType: "application/pdf",
              uploadedAt: TIME,
              contentAvailable: true,
              canDownload: false,
            },
          },
          { status: 201 },
        ),
      ),
    );
    expect(screen.queryByText("Old organization file.pdf")).toBeNull();
    expect(queryClient.getQueryData<Me>(meKey)?.user.organizationId).toBe(id(1770));
  });
  it("background Me503 on actual mounted AppShell retains dirty memory hidden, explicit fresh same-scope reload restores it", async () => {
    let fail = false;
    fixture("operator", { "GET /api/auth/me": () => (fail ? reply(503, "busy") : Response.json(me())) });
    const { user, queryClient } = renderRoute(url, { locale: "en" }),
      dialog = await openCreate(user);
    fireEvent.change(dialog.getByLabelText(en.operatorVisits.visitedOn), { target: { value: "2024-03-09" } });
    fail = true;
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: meKey });
    });
    await dialog.findByText(en.operatorVisits.errors.busy);
    expect(dialog.queryByLabelText(en.operatorVisits.visitedOn)).toBeNull();
    fail = false;
    await user.click(dialog.getByRole("button", { name: en.operatorVisits.reload }));
    await dialog.findByLabelText(en.operatorVisits.visitedOn);
    expect((dialog.getByLabelText(en.operatorVisits.visitedOn) as HTMLInputElement).value).toBe("2024-03-09");
  });
  it("queue link opens non-catalogue profile visits and preserves the safe filtered origin", async () => {
    const p = REVIEW_QUEUE.items[0]!.profileId,
      queue = stubReview("expert", {
        [`GET /api/v1/profiles/${p}/operator-visit-reviews`]: {
          body: { ...collection([reviewed({ profileId: p })]), profileId: p, canDecide: true },
        },
      });
    const { user, router } = renderRoute("/reviews?archive=1&q=Fixture&status=submitted", { locale: "en" });
    await screen.findByText(REVIEW_NAME);
    await user.click(screen.getByRole("link", { name: en.operatorVisits.title }));
    await screen.findByText("Visit author", PAGE);
    expect(router.state.location.pathname).toBe(`/imbc/profiles/${p}/operator-visits`);
    expect(screen.getByRole("link", { name: en.operatorVisits.backReviews }).getAttribute("href")).toBe(
      "/reviews?archive=1&q=Fixture&status=submitted",
    );
    expect(queue.mock.calls.some(([u]) => String(u).includes("/catalog/companies/"))).toBe(false);
  });
  it("safe return rejects external, cross-profile, administrator and director queue origins", () => {
    expect(visitReturn(P, me("expert").user, "/reviews?q=Almaty&status=submitted").to).toBe(
      "/reviews?q=Almaty&status=submitted",
    );
    expect(visitReturn(P, me("director").user, "/reviews?q=Almaty").to).toBe("/catalog");
    for (const input of [
      "https://evil.local",
      "//evil.local",
      "/reviews#hash",
      "/reviews\\evil",
      "/companies/" + id(999),
      "/reviews?q=bad\nvalue",
    ])
      expect(visitReturn(P, me().user, input).to).toBe("/catalog");
    expect(visitReturn(P, me().user, "/companies/" + P).to).toBe("/companies/" + P);
  });
  it("pending page navigation aborts old query without a false terminal refusal", async () => {
    let pending = false;
    const mock = fixture("operator", {
      [`GET ${base}`]: async (u, init) => {
        if (u.searchParams.get("offset") === "25") {
          pending = true;
          await new Promise<void>((resolve, reject) => {
            if (init?.signal?.aborted) {
              reject(new DOMException("Aborted", "AbortError"));
              return;
            }
            init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
              once: true,
            });
          });
        }
        return Response.json({ ...collection(), total: 60 });
      },
    });
    const { user, router } = renderRoute(url, { locale: "en" });
    await screen.findByText("Visit author", PAGE);
    await user.click(screen.getByRole("button", { name: en.operatorVisits.next }));
    await waitFor(() => expect(pending).toBe(true));
    await act(async () => {
      await router.navigate(url + "?offset=0");
    });
    await screen.findByText("Visit author", PAGE);
    expect(screen.queryByText(en.operatorVisits.errors.internal)).toBeNull();
    expect(mock.mock.calls.some(([, init]) => init?.signal?.aborted)).toBe(true);
  });
  it("root StrictMode cold load handles actual AbortSignal cancellations without latching false refusal", async () => {
    const mock = fixture("operator", {
      [`GET ${base}`]: async (_u, init) => {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 5);
          init?.signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
          );
        });
        return Response.json(collection());
      },
    });
    renderRoute(url, {
      locale: "en",
      routes: routes.map((route) => ({ ...route, element: <StrictMode>{route.element}</StrictMode> })),
    });
    await screen.findByText("Visit author", PAGE);
    expect(screen.queryByText(en.operatorVisits.errors.internal)).toBeNull();
    expect(mock.mock.calls.some(([, init]) => !!init?.signal)).toBe(true);
  });
});
