import { computeBinCheckDigit } from "@imbc/contracts";
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SmeJournalPage } from "@/features/portal-diligence/journal";
import { stubApi } from "./support/api";
import { mockSmallScreen } from "./support/media";
import { renderRoute } from "./support/render";
const id = "00000000-0000-4000-8000-000000000011",
  bin = "00423000000" + computeBinCheckDigit("00423000000");
const endpoint = "/api/v1/portal-diligence/journal",
  row = {
    id,
    bin,
    companyName: "Fixture outside company",
    profileId: null,
    state: "queued",
    reportId: null,
    checkedAt: null,
    risk: null,
    initiator: "imbc",
    expertName: null,
    startedAt: "2026-11-29T12:10:00Z",
    failure: null,
  };
const me = {
  user: {
    id,
    organizationId: "00000000-0000-4000-8000-000000000022",
    organizationType: "imbc",
    role: "expert",
    email: "journal@fixture.local",
    locale: "en",
    fullName: null,
  },
  gates: { mfa: true, responsibility: true },
  homePath: "/imbc/overview",
};
const companies = [
  { profileId: id, name: "Fixture Alpha", bin, legalForm: null },
  { profileId: "00000000-0000-4000-8000-000000000033", name: "Fixture Beta", bin: "005230000001", legalForm: null },
];
const setup = (small = false, location = "/imbc/due-diligence", actor = me) => {
  mockSmallScreen(small);
  let done = false;
  const post = vi.fn((_: URL, init?: RequestInit) => {
    const input = JSON.parse(String(init?.body));
    expect(input).toEqual({
      selection: { mode: "bin", bin, companyName: row.companyName },
      basis: "Current qualification",
    });
    expect(new Headers(init?.headers).get("idempotency-key")).toBeTruthy();
    done = true;
    return Response.json({ ...row, basis: input.basis, threadId: null, report: null });
  });
  const calls = stubApi({
    "GET /api/auth/me": { body: actor },
    ["GET " + endpoint]: () =>
      Response.json({
        items: done ? [row] : [],
        total: done ? 1 : 0,
        limit: 25,
        offset: 0,
        summary: { reports: 0, lowRisk: 0, otherRisk: 0, pendingRequests: 0 },
      }),
    ["GET " + endpoint + "/companies"]: (url: URL) =>
      Response.json({ items: companies.filter((company) => company.name.includes(url.searchParams.get("q") ?? "")) }),
    ["GET " + endpoint + "/" + id]: { body: { ...row, basis: "Current qualification", threadId: null, report: null } },
    ["POST " + endpoint]: post,
  });
  return {
    post, calls,
    ...renderRoute(location, {
      locale: "en",
      routes: [{ path: "/imbc/due-diligence", element: <SmeJournalPage /> }],
    }),
  };
};
afterEach(cleanup);
describe("IMBC-09/21 SME Due Diligence journal", () => {
  it("records an outside BIN with a basis, shows its real pending state and returns to the same journal", async () => {
    const { user, post } = setup();
    await user.click(await screen.findByRole("button", { name: "Request a check" }));
    const panel = within(screen.getByRole("dialog"));
    await user.click(panel.getByLabelText("Enter BIN manually"));
    await user.type(panel.getByLabelText("BIN"), bin);
    await user.type(await panel.findByLabelText("Company name"), row.companyName);
    await user.type(panel.getByLabelText("Reason / comment"), "Current qualification");
    await user.click(panel.getByRole("button", { name: "Run Adata check" }));
    await screen.findByText("Current qualification");
    expect(post).toHaveBeenCalledTimes(1);
    expect(within(screen.getByRole("dialog")).queryByText("Low")).toBeNull();
  });
  it("can clear the selected company and choose a different one without losing the reason", async () => {
    const { user, post } = setup(false, "/imbc/due-diligence?new=1");
    const panel = within(await screen.findByRole("dialog"));
    const field = panel.getByRole("combobox", { name: "Company" });
    const reason = panel.getByLabelText("Reason / comment");
    await user.type(reason, "Annual review");
    await user.click(field);
    await user.keyboard("{ArrowDown}");
    await user.click(await screen.findByRole("option", { name: /Fixture Alpha/ }));
    expect(panel.getByText(companies[0].bin)).toBeTruthy();
    await user.clear(field);
    expect(panel.queryByText(companies[0].bin)).toBeNull();
    await user.keyboard("{ArrowDown}");
    await user.click(await screen.findByRole("option", { name: /Fixture Beta/ }));
    expect((field as HTMLInputElement).value).toBe("Fixture Beta");
    expect(panel.getByText(companies[1].bin)).toBeTruthy();
    expect((reason as HTMLTextAreaElement).value).toBe("Annual review");
    expect(post).not.toHaveBeenCalled();
  });
  it("makes the journal readable on mobile without offering a start action or exposing a form by URL", async () => {
    setup(true, "/imbc/due-diligence?new=1");
    await screen.findByRole("heading", { name: "Due Diligence (Adata)" });
    expect(screen.queryByRole("button", { name: "Request a check" })).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it.each([["operator", "operator"], ["observer", "observer"], ["manufacturer", "manufacturer"], ["director", "imbc"], ["administrator", "imbc"]])("does not fetch or expose the journal to %s on a direct link", async (role, organizationType) => {
    const { calls } = setup(false, "/imbc/due-diligence?new=1", { ...me, user: { ...me.user, role, organizationType } });
    await screen.findByRole("status");
    await screen.findByText("This section is unavailable for your role.");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls.mock.calls.some(([url]) => String(url).includes(endpoint))).toBe(false);
  });
});
