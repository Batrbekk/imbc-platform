import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AgarRosterPage } from "@/features/agar-roster/page";
import { stubApi } from "./support/api";
import { mockSmallScreen } from "./support/media";
import { renderRoute } from "./support/render";

// IMBC-23/24, OP-01, GEN-08 (SME comment 03.12.2026): the AGAR/CDP participant register. Invented companies only.
const endpoint = "/api/v1/imbc/agar-participants";
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const row = (n: number, status: string, catalogued = true) => ({
  profileId: id(n),
  organizationName: `Fixture AGAR company ${n}`,
  bin: `99000000000${n}`,
  year: 2026,
  status,
  records: n === 1 ? 2 : 0,
  catalogued,
  updatedAt: "2026-12-04T05:00:00.000000Z",
});
const page = (status: string | null) => {
  const items = [row(1, "recommendations_issued"), row(2, "in_implementation", false), row(3, "under_assessment")].filter(
    (r) => !status || r.status === status,
  );
  return {
    year: 2026,
    years: [2026, 2025],
    counts: { under_assessment: 1, recommendations_issued: 1, in_implementation: 1, ceased: 0 },
    summaryTotal: 3,
    items,
    total: items.length,
    offset: 0,
    limit: 20,
  };
};
const actor = (role: "expert" | "director" | "operator") => ({
  user: {
    id: id(9),
    organizationId: id(8),
    organizationType: role === "operator" ? "operator" : "imbc",
    role,
    email: "agar@fixture.local",
    locale: "en",
    fullName: null,
  },
  gates: { mfa: true, responsibility: true },
  homePath: "/imbc/overview",
});
const setup = (role: "expert" | "director" | "operator" = "expert", small = false, location = "/imbc/agar-cdp") => {
  mockSmallScreen(small);
  const calls = stubApi({
    "GET /api/auth/me": { body: actor(role) },
    ["GET " + endpoint]: (url) => Response.json(page(url.searchParams.get("status"))),
  });
  return {
    calls,
    ...renderRoute(location, { locale: "en", routes: [{ path: "/imbc/agar-cdp", element: <AgarRosterPage /> }] }),
  };
};
afterEach(cleanup);

describe("AGAR/CDP register (IMBC-23/24)", () => {
  it("shows the status summary, the participants with BIN, year, status, records and date, and links to their records", async () => {
    const { calls } = setup();
    const summary = await screen.findByRole("group", { name: "Participants by status, 2026" });
    const all = within(summary).getByRole("button", { name: /All participants/ });
    expect(all.getAttribute("aria-pressed")).toBe("true");
    expect(within(summary).getByRole("button", { name: /Recommendations issued/ }).textContent).toContain("1");
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("row")).toHaveLength(4);
    const link = within(table).getByRole("link", { name: "AGAR/CDP records of Fixture AGAR company 1" });
    expect(link.getAttribute("href")).toBe(`/imbc/profiles/${id(1)}/agar-cdp`);
    expect(within(table).getByText("990000000001")).toBeTruthy();
    expect(within(table).getAllByText("04.12.2026")).toHaveLength(3);
    expect(within(table).getByText("Not visible to operators in the registry")).toBeTruthy();
    const url = new URL(String(calls.mock.calls.find(([u]) => String(u).includes(endpoint))![0]), window.location.origin);
    expect(Object.fromEntries(url.searchParams)).toEqual({ limit: "20", offset: "0" });
  });

  it("filters by a clicked status and clears it from the same tile", async () => {
    const { user, calls } = setup();
    const summary = await screen.findByRole("group", { name: "Participants by status, 2026" });
    await user.click(within(summary).getByRole("button", { name: /In implementation/ }));
    await waitFor(() => expect(screen.queryByText("Fixture AGAR company 1")).toBeNull());
    expect(screen.getByText("Fixture AGAR company 2")).toBeTruthy();
    expect(within(summary).getByRole("button", { name: /In implementation/ }).getAttribute("aria-pressed")).toBe("true");
    expect(calls.mock.calls.some(([u]) => String(u).includes("status=in_implementation"))).toBe(true);
    await user.click(within(summary).getByRole("button", { name: /In implementation/ }));
    expect(await screen.findByText("Fixture AGAR company 1")).toBeTruthy();
  });

  it("is readable on a phone as cards, and the director has the same register", async () => {
    setup("director", true);
    const card = (await screen.findByText("Fixture AGAR company 3")).closest("li")!;
    expect(within(card).getByText("BIN")).toBeTruthy();
    expect(within(card).getByText("Under assessment")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("hides the register from roles without AGAR/CDP records and does not ask the server", async () => {
    const { calls } = setup("operator");
    expect(await screen.findByText(/only IMBC specialists/i)).toBeTruthy();
    expect(calls.mock.calls.some(([u]) => String(u).includes(endpoint))).toBe(false);
  });
});
