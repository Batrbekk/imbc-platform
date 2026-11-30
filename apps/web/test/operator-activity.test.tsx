// Owner's decision 30.11.2026 (delta v1.4, item 8): the earlier operator notes, visits and cooperation pages are gone.
// Their records were moved into «Работа с компанией» (migration 0107); IMBC reads them on one page, the old addresses
// redirect, and «Прежние обращения» open the mailbox. OPR-22, IMBC-04, GEN-08: the server decides, the UI only hides.
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Me } from "@/lib/session";

import { stubApi } from "./support/api";
import { renderRoute } from "./support/render";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import kk from "../messages/kk.json";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ID = uuid(10);
const ACTIVITY = `/api/v1/profiles/${ID}/operator-activity`;
type Role = "operator" | "observer" | "expert" | "director" | "administrator" | "manufacturer";
function me(role: Role): Me {
  const type = role === "operator" || role === "observer" || role === "manufacturer" ? role : "imbc";
  return {
    user: { id: uuid(1), email: `${role}@example.local`, fullName: null, role, organizationId: uuid(2), organizationType: type, locale: "en" },
    gates: { mfa: true, responsibility: true },
    homePath: "/dashboard",
    otpDelivery: "email",
  };
}
const note = { id: uuid(20), kind: "note", authorName: "Synthetic author", organizationName: "Synthetic operator", date: "2026-11-02", text: "Synthetic moved note", attachments: [] };
const visit = {
  id: uuid(21), kind: "visit", authorName: "Synthetic author", organizationName: "Synthetic operator", date: "2026-11-03", text: "",
  attachments: [{ id: uuid(22), name: "visit-act.pdf", mimeType: "application/pdf", sizeBytes: 1024 }], legacyDecision: "validated",
};
const fresh = { ...visit, id: uuid(23), date: "2026-11-04", attachments: [], legacyDecision: undefined };
function mount(role: Role, path: string, locale: "en" | "ru" | "kk" = "en") {
  const fetcher = stubApi({
    "GET /api/auth/me": { body: me(role) },
    [`GET ${ACTIVITY}?kind=note&offset=0`]: { body: { items: [note], hasMore: false } },
    [`GET ${ACTIVITY}?kind=visit&offset=0`]: { body: { items: [fresh, visit], hasMore: false } },
  });
  return { ...renderRoute(path, { locale }), fetcher };
}
const where = (router: ReturnType<typeof renderRoute>["router"]) => router.state.location.pathname + router.state.location.search;
afterEach(() => vi.restoreAllMocks());

describe("operator records for IMBC after the move (OPR-22, IMBC-04)", () => {
  it.each([["en", en], ["ru", ru], ["kk", kk]] as const)("expert reads moved notes and visits with the earlier decision (%s)", async (locale, messages) => {
    const { user } = mount("expert", `/companies/${ID}/operator-activity?kind=note`, locale);
    const t = messages.privateWork.staff;
    expect(await screen.findByRole("heading", { level: 1, name: t.pageNote })).toBeTruthy();
    expect(await screen.findByText("Synthetic moved note")).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: t.pageVisit }));
    expect(await screen.findByRole("heading", { level: 1, name: t.pageVisit })).toBeTruthy();
    const records = await screen.findAllByRole("article");
    expect(records).toHaveLength(2);
    // Only the visit moved from the earlier page carries the IMBC decision it had there; a new visit has none.
    expect(within(records[1]!).getByText(t.decision)).toBeTruthy();
    expect(within(records[1]!).getByText(messages.operatorVisits.states.validated)).toBeTruthy();
    expect(within(records[0]!).queryByText(t.decision)).toBeNull();
    expect(within(records[1]!).getByRole("link", { name: "visit-act.pdf" }).getAttribute("href")).toBe(`${ACTIVITY}/${visit.id}/attachments/${uuid(22)}`);
  });

  it("director reads the same page; the request carries the actor context and nothing is written", async () => {
    const { fetcher } = mount("director", `/companies/${ID}/operator-activity?kind=visit`);
    expect(await screen.findAllByRole("article")).toHaveLength(2);
    const call = fetcher.mock.calls.find(([url]) => String(url).includes("/operator-activity?"));
    expect(new Headers(call?.[1]?.headers).get("x-imbc-work-context")).toBeTruthy();
    expect(fetcher.mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
  });

  it.each(["observer", "administrator", "manufacturer"] as const)("%s gets no operator records and no request is sent", async (role) => {
    const { fetcher, router } = mount(role, `/companies/${ID}/operator-activity?kind=note`);
    await waitFor(() => expect(fetcher.mock.calls.some(([url]) => String(url).includes("/auth/me"))).toBe(true));
    // The address is the IMBC readers' (destinationFor): the shell sends any other role home before the page mounts.
    await waitFor(() => expect(router.state.location.pathname).not.toBe(`/companies/${ID}/operator-activity`));
    expect(screen.queryByRole("article")).toBeNull();
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes("/operator-activity"))).toHaveLength(0);
  });
});

describe("addresses of the earlier pages", () => {
  it.each(["operator-notes", "operator-visits", "operator-cooperation"])("operator: /companies/:id/%s opens «Работа с компанией»", async (page) => {
    const { router } = mount("operator", `/companies/${ID}/${page}`);
    await waitFor(() => expect(where(router)).toBe(`/companies/${ID}?tab=work`));
  });

  it.each([
    [`/companies/${ID}/operator-notes`, `/companies/${ID}/operator-activity?kind=note`],
    [`/companies/${ID}/operator-visits`, `/companies/${ID}/operator-activity?kind=visit`],
    [`/imbc/profiles/${ID}/operator-visits`, `/companies/${ID}/operator-activity?kind=visit`],
    [`/companies/${ID}/operator-cooperation`, `/imbc/profiles/${ID}/operator-cooperation`],
  ])("expert: %s → %s", async (from, to) => {
    const { router } = mount("expert", from);
    await waitFor(() => expect(where(router)).toBe(to));
  });

  it.each([
    ["operator", "/operator/requests?archive=1&status=open", "/operator/requests?status=open"],
    ["operator", "/operator/requests/manufacturer?archive=1", "/operator/requests/manufacturer"],
    ["manufacturer", "/manufacturer/requests?archive=1", "/manufacturer/requests"],
    ["expert", "/imbc/requests?archive=1", "/imbc/requests"],
  ] as const)("%s: «Прежние обращения» %s open the mailbox", async (role, from, to) => {
    const { router } = mount(role, from);
    await waitFor(() => expect(where(router)).toBe(to));
    expect(screen.queryByRole("link", { name: en.portalInquiries.archive })).toBeNull();
  });
});
