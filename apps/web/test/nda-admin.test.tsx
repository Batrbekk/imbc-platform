import { ndaAdminScopeHeaders, type PublishNdaVersionInput } from "@imbc/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Me } from "@/lib/session";
import en from "../messages/en.json";
import { problem, stubApi } from "./support/api";
import { renderRoute } from "./support/render";
import { mockSmallScreen } from "./support/media";

const path = "/api/v1/admin/nda/versions";
const route = "/admin/nda";
const t = en.ndaAdmin;
const id = (suffix: number) => `00000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const session: Me = {
  user: {
    id: id(1),
    organizationId: id(2),
    role: "administrator",
    organizationType: "imbc",
    fullName: null,
    email: "admin@nda.local",
    locale: "en",
  },
  gates: { mfa: true, responsibility: true },
  homePath: "/admin/accounts",
};
const receipt = (versionNumber: number, previousVersionNumber: number) => ({
  id: id(versionNumber + 10),
  versionNumber,
  previousVersionNumber,
  publishedAt: "2026-11-18T00:00:00Z",
  publishedBy: session.user.id,
});
const version = (n: number, isCurrent = true) => ({ ...receipt(n, n - 1), isCurrent });
const page = (n: number, nextBeforeVersion: number | null = null) => ({ items: [version(n)], nextBeforeVersion });
const text = "  Agreement <strong>in literal text</strong>\nSecond line";
const namedVersion = (n: number) => t.viewVersion.replace("{version}", String(n));

function body(init: RequestInit | undefined): PublishNdaVersionInput {
  const headers = new Headers(init?.headers);
  expect(headers.get(ndaAdminScopeHeaders.account)).toBe(session.user.id);
  expect(headers.get(ndaAdminScopeHeaders.organization)).toBe(session.user.organizationId);
  return JSON.parse(String(init?.body));
}

describe("administrator NDA", () => {
  it("ADM-04: on a phone opens a scoped agreement from its history card without an edit or publication action", async () => {
    mockSmallScreen(true);
    const calls = stubApi({
      "GET /api/auth/me": { body: session }, [`GET ${path}`]: { body: page(8) },
      [`GET ${path}/8`]: { body: { ...version(8), body: text } },
    });
    const { user } = renderRoute(route, { locale: "en" });
    const cards = await screen.findByRole("list", { name: t.history });
    await user.click(within(cards).getByRole("button", { name: namedVersion(8) }));
    await screen.findByText((_content, node) => node?.textContent === text);
    expect(screen.queryByRole("textbox", { name: t.body })).toBeNull();
    expect(calls.mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
  });

  it("browses older versions by cursor and renders the archived agreement as text", async () => {
    stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${path}`]: { body: page(8, 8) },
      [`GET ${path}?beforeVersion=8`]: { body: { items: [version(7, false)], nextBeforeVersion: null } },
      [`GET ${path}/7`]: { body: { ...version(7, false), body: text } },
    });
    const { user } = renderRoute(route, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: t.older }));
    await user.click(await screen.findByRole("button", { name: namedVersion(7) }));
    const archived = await screen.findByText((_content, node) => node?.textContent === text);
    expect(archived.querySelector("strong")).toBeNull();
    await user.click(screen.getByRole("button", { name: t.newer }));
    await screen.findByRole("button", { name: namedVersion(8) });
  });

  it("previews exact terms before sending and reuses the same operation after a lost response", async () => {
    const calls: PublishNdaVersionInput[] = [];
    stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${path}`]: () => Response.json(page(calls.length >= 2 ? 9 : 8)),
      [`GET ${path}/9`]: { body: { ...version(9), body: text } },
      [`POST ${path}`]: (_url, init) => {
        calls.push(body(init));
        if (calls.length === 1) throw new TypeError("Synthetic dropped response");
        return Response.json(receipt(9, 8), { status: 201 });
      },
    });
    const { user } = renderRoute(route, { locale: "en" });
    await user.type(await screen.findByRole("textbox", { name: t.body }), text);
    await user.click(screen.getByRole("button", { name: t.review }));
    const dialog = await screen.findByRole("alertdialog");
    expect(calls).toHaveLength(0);
    expect(
      within(dialog)
        .getByText((_content, node) => node?.textContent === text)
        .querySelector("strong"),
    ).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: t.publish }));
    await user.click(await screen.findByRole("button", { name: t.retrySame }));
    await screen.findByText(t.published.replace("{version}", "9"));
    expect(calls).toEqual([expect.objectContaining({ body: text, previousVersionNumber: 8 }), calls[0]]);
  });

  it("preserves draft but requires a new confirmation when the current version has changed", async () => {
    const calls: PublishNdaVersionInput[] = [];
    stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${path}`]: () => Response.json(page(8 + calls.length)),
      [`GET ${path}/10`]: { body: { ...version(10), body: text } },
      [`POST ${path}`]: (url, init) => {
        calls.push(body(init));
        const conflict = problem(409, "nda_version_changed");
        return calls.length === 1 && typeof conflict === "function"
          ? conflict(url, init)
          : Response.json(receipt(10, 9), { status: 201 });
      },
    });
    const { user } = renderRoute(route, { locale: "en" });
    await user.type(await screen.findByRole("textbox", { name: t.body }), text);
    await user.click(screen.getByRole("button", { name: t.review }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: t.publish }));
    await screen.findByText(t.versionChanged);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect((screen.getByRole("textbox", { name: t.body }) as HTMLTextAreaElement).value).toBe(text);
    await waitFor(() =>
      expect((screen.getByRole("button", { name: t.review }) as HTMLButtonElement).disabled).toBe(false),
    );
    await user.click(screen.getByRole("button", { name: t.review }));
    expect(calls).toHaveLength(1);
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: t.publish }));
    await screen.findByText(t.published.replace("{version}", "10"));
    expect(calls.map((call) => call.previousVersionNumber)).toEqual([8, 9]);
    expect(calls[0]?.operationKey).not.toBe(calls[1]?.operationKey);
  });

  it("discards old reviewer state and makes no write after switching to another administrator", async () => {
    let current = session;
    const calls: unknown[] = [];
    stubApi({
      "GET /api/auth/me": () => Response.json(current),
      [`GET ${path}`]: { body: page(8) },
      [`POST ${path}`]: () => {
        calls.push("unexpected publish");
        return Response.json(receipt(9, 8), { status: 201 });
      },
    });
    const { user } = renderRoute(route, { locale: "en" });
    await user.type(await screen.findByRole("textbox", { name: t.body }), text);
    await user.click(screen.getByRole("button", { name: t.review }));
    current = { ...session, user: { ...session.user, id: id(77) } };
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: t.publish }));
    await waitFor(() => expect((screen.getByRole("textbox", { name: t.body }) as HTMLTextAreaElement).value).toBe(""));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(calls).toEqual([]);
  });
});

it("shows NDA history to the director without a publishing action", async () => {
  const director = {
    ...session,
    user: { ...session.user, id: id(70), role: "director" },
    homePath: "/dashboard",
  } satisfies Me;
  const directorPath = "/api/v1/imbc/nda/versions";
  const requests = stubApi({
    "GET /api/auth/me": { body: director },
    [`GET ${directorPath}`]: { body: page(8) },
    [`GET ${directorPath}/8`]: (_url, options) => {
      expect(new Headers(options?.headers).get(ndaAdminScopeHeaders.account)).toBe(director.user.id);
      return Response.json({ ...version(8), body: text });
    },
  });
  const { user } = renderRoute("/imbc/nda", { locale: "en" });
  await user.click(await screen.findByRole("button", { name: namedVersion(8) }));
  await screen.findByText((_content, node) => node?.textContent === text);
  expect(screen.queryByRole("textbox", { name: t.body })).toBeNull();
  expect(screen.queryByRole("button", { name: t.review })).toBeNull();
  expect(requests.mock.calls.some(([url]) => String(url).endsWith(path))).toBe(false);
});

it("keeps a cached agreement hidden until the current scope successfully rereads every displayed resource", async () => {
  const director = {
    ...session,
    user: { ...session.user, id: id(70), role: "director" },
    homePath: "/dashboard",
  } satisfies Me;
  const directorPath = "/api/v1/imbc/nda/versions";
  let phase: "initial" | "deny" | "retry" | "recover" = "initial";
  let retryHead = 0;
  let retryDetail = 0;
  const retained = "Synthetic previously authorized text";
  const reread = "Synthetic successfully reread agreement";
  let resolveDetail!: (reply: Response) => void;
  const delayedDetail = new Promise<Response>((resolve) => {
    resolveDetail = resolve;
  });
  stubApi({
    "GET /api/auth/me": { body: director },
    [`GET ${directorPath}`]: () => {
      if (phase === "deny") return Response.json({ code: "forbidden" }, { status: 403 });
      if (phase === "retry") {
        retryHead += 1;
        return Response.json({ code: "busy" }, { status: 503 });
      }
      return Response.json(page(8));
    },
    [`GET ${directorPath}/8`]: () => {
      if (phase === "retry") {
        retryDetail += 1;
        return delayedDetail;
      }
      return Response.json({ ...version(8), body: phase === "recover" ? reread : retained });
    },
  });
  const { user, queryClient } = renderRoute("/imbc/nda", { locale: "en" });
  await user.click(await screen.findByRole("button", { name: namedVersion(8) }));
  await screen.findByText(retained);
  phase = "deny";
  await act(async () =>
    queryClient.refetchQueries({
      predicate: ({ queryKey }) => queryKey[0] === "nda-versions" && queryKey.at(-1) === "head",
    }),
  );
  await screen.findByText(t.sessionChanged);
  expect(screen.queryByText(retained)).toBeNull();

  phase = "retry";
  await user.click(screen.getByRole("button", { name: t.refresh }));
  await waitFor(() => expect([retryHead, retryDetail]).toEqual([1, 1]));
  expect(screen.queryByText(retained)).toBeNull();
  await act(async () => resolveDetail(Response.json({ ...version(8), body: retained })));
  await waitFor(() =>
    expect((screen.getByRole("button", { name: t.refresh }) as HTMLButtonElement).disabled).toBe(false),
  );
  expect(screen.queryByText(retained)).toBeNull();

  phase = "recover";
  await user.click(screen.getByRole("button", { name: t.refresh }));
  await screen.findByText(reread);
  expect(screen.queryByText(retained)).toBeNull();
});

it("cancels a first detail request made before refusal and requires a fresh post-refusal detail read", async () => {
  const director = {
    ...session,
    user: { ...session.user, id: id(70), role: "director" },
    homePath: "/dashboard",
  } satisfies Me;
  const directorPath = "/api/v1/imbc/nda/versions";
  let refuseHead = false;
  const requests: { signal?: AbortSignal | null; respond: (reply: Response) => void }[] = [];
  stubApi({
    "GET /api/auth/me": { body: director },
    [`GET ${directorPath}`]: () =>
      refuseHead ? Response.json({ code: "forbidden" }, { status: 403 }) : Response.json(page(8)),
    [`GET ${directorPath}/8`]: (_url, init) =>
      new Promise((respond) => {
        requests.push({ signal: init?.signal, respond });
      }),
  });
  const { user, queryClient } = renderRoute("/imbc/nda", { locale: "en" });
  await user.click(await screen.findByRole("button", { name: namedVersion(8) }));
  await waitFor(() => expect(requests).toHaveLength(1));
  refuseHead = true;
  await act(async () =>
    queryClient.refetchQueries({
      predicate: ({ queryKey }) => queryKey[0] === "nda-versions" && queryKey.at(-1) === "head",
    }),
  );
  await screen.findByText(t.sessionChanged);
  refuseHead = false;
  await user.click(screen.getByRole("button", { name: t.refresh }));
  await waitFor(() => expect(requests).toHaveLength(2));
  expect(requests[0]?.signal?.aborted).toBe(true);
  await act(async () => requests[0]?.respond(Response.json({ ...version(8), body: "Synthetic old pending body" })));
  expect(screen.queryByText("Synthetic old pending body")).toBeNull();
  expect(screen.getByText(t.sessionChanged)).toBeTruthy();
  await act(async () =>
    requests[1]?.respond(Response.json({ ...version(8), body: "Synthetic fresh authorized body" })),
  );
  await screen.findByText("Synthetic fresh authorized body");
  expect(screen.queryByText("Synthetic old pending body")).toBeNull();
});
