// Owner's decision 30.11.2026 (delta v1.4, item 8): the earlier operator notes, visits and cooperation pages are gone.
// Their records were moved into «Работа с компанией» (migration 0107); IMBC reads them on one page, the old addresses
// redirect, and «Прежние обращения» open the mailbox. OPR-22, IMBC-04, GEN-08: the server decides, the UI only hides.
import { cleanup, screen, waitFor } from "@testing-library/react";
import { roleHome } from "@imbc/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Me } from "@/lib/session";

import { stubApi } from "./support/api";
import { renderRoute } from "./support/render";
import en from "../messages/en.json";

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

// P1-05 (owner's decision 05.12.2026, designer's wave 2; instead of OPR-22 «visible to SME and director» of 30.11.2026):
// operator notes and visits are visible to the operator's own organisation only. No IMBC role reads the page.
describe("operator records are the operator organisation's only (P1-05)", () => {
  it.each(["expert", "director"] as const)("%s is led home from the records page and no request is sent", async (role) => {
    for (const kind of ["note", "visit"]) {
      const { fetcher, router } = mount(role, `/companies/${ID}/operator-activity?kind=${kind}`);
      await waitFor(() => expect(router.state.location.pathname).toBe(roleHome(role)));
      expect(screen.queryByRole("article")).toBeNull();
      expect(fetcher.mock.calls.filter(([url]) => String(url).includes("/operator-activity"))).toHaveLength(0);
      cleanup();
    }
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

  // P1-05 (05.12.2026): the earlier notes and visits addresses lead the SME home; cooperation stays.
  it.each([
    [`/companies/${ID}/operator-notes`, "/imbc/overview"],
    [`/companies/${ID}/operator-visits`, "/imbc/overview"],
    [`/imbc/profiles/${ID}/operator-visits`, "/imbc/overview"],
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
