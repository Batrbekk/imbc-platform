import { MIGRATION_INVITATION_ACCOUNT_HEADER, type MigrationInvitationReport } from "@imbc/contracts";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { meKey, type Me } from "@/lib/session";
import { stubApi } from "./support/api";
import { mockSmallScreen } from "./support/media";
import { renderRoute } from "./support/render";

const page = "/admin/migration-invitations";
const endpoint = "/api/v1" + page;
const admin: Me = {
  user: {
    id: "00000000-0000-4000-8000-000000000001", organizationId: "00000000-0000-4000-8000-000000000002",
    role: "administrator", organizationType: "imbc", email: "admin@migration.local", fullName: null, locale: "en",
  },
  gates: { mfa: true, responsibility: true },
  homePath: "/admin/accounts",
};
const report: MigrationInvitationReport = {
  batchId: "00000000-0000-4000-8000-000000000011",
  reviewToken: "a".repeat(64),
  companies: [
    { profileId: "00000000-0000-4000-8000-000000000012", companyName: "Migration fixture A", bin: "000000000012", status: "ready" },
    { profileId: "00000000-0000-4000-8000-000000000013", companyName: "Migration fixture B", bin: "000000000013", status: "excluded", reason: "missing_approved_login_email" },
  ],
};
const scoped = endpoint + "/" + report.batchId;
const reads = {
  "GET /api/auth/me": { body: admin },
  ["GET " + endpoint]: { body: { batchId: report.batchId } },
  ["GET " + scoped]: { body: report },
};
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

afterEach(() => {
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
});

describe("ADM-04 migration invitations", () => {
  it("QA-19: searches across pages and intersects company, reason and status without changing batch eligibility", async () => {
    const companies = Array.from({ length: 24 }, (_, index) => ({ ...report.companies[0]!, profileId: crypto.randomUUID(),
      companyName: "Factory " + index, bin: String(index).padStart(12, "0") }));
    stubApi({ ...reads, ["GET " + scoped]: { body: { ...report, companies: [...companies, report.companies[1]] } } });
    const { user } = renderRoute(page, { locale: "en" });
    const input = await screen.findByPlaceholderText("Company name or BIN");
    expect(screen.queryByText("Migration fixture B")).toBeNull();
    await user.type(input, "migration FIXTURE");
    expect(screen.getByRole("table").textContent).toContain("Migration fixture B");
    await user.clear(input);
    await user.click(document.getElementById("invitation-issue")!);
    await user.click(await screen.findByRole("option", { name: "No approved sign-in email" }));
    expect(screen.getByRole("table").querySelectorAll("tbody tr")).toHaveLength(1);
    await user.type(input, "000000000013");
    expect(screen.getByRole("table").textContent).toContain("Migration fixture B");
    await user.click(document.getElementById("invitation-status")!);
    await user.click(await screen.findByRole("option", { name: "Ready to invite" }));
    expect(screen.queryByRole("table")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Review invitations" }));
    expect((await screen.findByRole("alertdialog")).textContent).toContain("Eligible profiles in this report: 24");
  });
  it("on a phone keeps eligible companies readable and cancels an existing desktop confirmation without sending mail", async () => {
    const media = mockSmallScreen(false), posted = vi.fn(() => json(report));
    stubApi({ ...reads, ["POST " + scoped]: posted });
    const { user } = renderRoute(page, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: "Review invitations" }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    media.set(true);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "Review invitations" })).toBeNull();
    expect(within(screen.getByRole("list", { name: "Profile eligibility" })).getByText("Migration fixture B")).toBeTruthy();
    media.set(false);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(posted).not.toHaveBeenCalled();
  });
  it("reads only the accepted batch, gives profile-level issues, and posts only after explicit confirmation", async () => {
    const posted = vi.fn((_url: URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get(MIGRATION_INVITATION_ACCOUNT_HEADER)).toBe(admin.user.id);
      expect(JSON.parse(String(init?.body))).toEqual({ reviewToken: report.reviewToken });
      return json({ ...report, companies: [{ ...report.companies[0], status: "requested" }, report.companies[1]] });
    });
    const fetch = stubApi({ ...reads, ["POST " + scoped]: posted });
    const { user } = renderRoute(page, { locale: "en" });
    expect(await screen.findByText("No approved sign-in email")).toBeTruthy();
    expect(screen.getByText("Migration fixture B")).toBeTruthy();
    // В меню администратора по прототипу пункта нет: страница открыта по адресу.
    expect(document.querySelector('#desktop-role-nav a[href="/admin/migration-invitations"]')).toBeNull();
    expect(screen.getByRole("table").textContent).not.toContain("@");
    for (const [, init] of fetch.mock.calls.filter(([path]) => String(path).includes(endpoint)))
      expect(new Headers(init?.headers).get(MIGRATION_INVITATION_ACCOUNT_HEADER)).toBe(admin.user.id);
    await user.click(screen.getByRole("button", { name: "Review invitations" }));
    let dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Latest accepted manufacturer import · companies: " + report.companies.length)).toBeTruthy();
    expect(within(dialog).getByText(/Eligible profiles in this report: 1/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(posted).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Review invitations" }));
    dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Request invitations" }));
    expect(await screen.findByText("Invitation requests were recorded. The messages are processed separately")).toBeTruthy();
    expect(posted).toHaveBeenCalledTimes(1);
    const unavailable = screen.getByRole("button", { name: "Review invitations" });
    expect(unavailable.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(unavailable.getAttribute("aria-describedby")!)?.textContent).toMatch(/No profiles are ready/);
    await user.click(unavailable);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("does not automatically retry an unknown outcome, and manual retry posts the same reviewed token", async () => {
    const posted = vi.fn()
      .mockRejectedValueOnce(new TypeError("synthetic disconnected fetch"))
      .mockImplementationOnce(() => new Response(JSON.stringify({ code: "migration_invitation_plan_changed" }), { status: 409 }));
    stubApi({ ...reads, ["POST " + scoped]: posted });
    const { user } = renderRoute(page, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: "Review invitations" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Request invitations" }));
    expect(await screen.findByText(/We could not confirm the outcome/)).toBeTruthy();
    expect(posted).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Retry the reviewed plan" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Request invitations" }));
    expect(await screen.findByText(/eligibility or your session changed/)).toBeTruthy();
    expect(posted).toHaveBeenCalledTimes(2);
    expect(posted.mock.calls[0]?.[1].body).toBe(posted.mock.calls[1]?.[1].body);
    expect(screen.queryByText("Migration fixture A")).toBeNull();
    expect(screen.queryByRole("button", { name: "Review invitations" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Reload report" }));
    expect(await screen.findByText("Migration fixture A")).toBeTruthy();
    expect(posted).toHaveBeenCalledTimes(2);
  });

  it("does not display a response that arrived after the administrator changed accounts", async () => {
    let settle: (response: Response) => void = () => undefined;
    const posted = vi.fn(() => new Promise<Response>(resolve => { settle = resolve; }));
    const secondAdmin: Me = { ...admin, user: { ...admin.user,
      id: "00000000-0000-4000-8000-000000000003", email: "second@migration.local" } };
    const fetch = stubApi({
      ...reads,
      ["GET " + endpoint]: (_url, init) => json({
        batchId: new Headers(init?.headers).get(MIGRATION_INVITATION_ACCOUNT_HEADER) === admin.user.id ? report.batchId : null,
      }),
      ["POST " + scoped]: posted,
    });
    const { user, queryClient } = renderRoute(page, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: "Review invitations" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Request invitations" }));
    await waitFor(() => expect(posted).toHaveBeenCalledTimes(1));
    await act(async () => { queryClient.setQueryData(meKey, secondAdmin); });
    expect(await screen.findByText("There is no accepted and applied manufacturer migration yet")).toBeTruthy();
    await act(async () => { settle(json(report)); });
    expect(screen.queryByText("Migration fixture A")).toBeNull();
    expect(screen.queryByText(/requests were recorded/)).toBeNull();
    expect(fetch.mock.calls.find(([resource, init]) =>
      String(resource) === scoped && init?.method === "POST")?.[1]?.signal?.aborted).toBe(true);
  });

  it("clears a reviewed confirmation offline and hides the report until a fresh Me completes", async () => {
    let recovering = false;
    let recover: ((response: Response) => void) | undefined;
    const posted = vi.fn(() => json(report));
    stubApi({
      ...reads,
      "GET /api/auth/me": () => recovering ? new Promise<Response>(resolve => { recover = resolve; }) : json(admin),
      ["POST " + scoped]: posted,
    });
    const { user, queryClient } = renderRoute(page, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: "Review invitations" }));
    await screen.findByRole("alertdialog");

    const hidden = () => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(screen.queryByRole("table")).toBeNull();
      expect(screen.queryByText("Migration fixture A")).toBeNull();
      expect(screen.queryByRole("button", { name: "Request invitations" })).toBeNull();
    };
    await act(async () => {
      focusManager.setFocused(false);
      onlineManager.setOnline(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(queryClient.getQueryState(meKey)?.fetchStatus).toBe("paused"));
    expect(queryClient.getQueryData<Me>(meKey)?.user.id).toBe(admin.user.id);
    hidden();

    recovering = true;
    await act(async () => onlineManager.setOnline(true));
    await waitFor(() => expect(recover).toBeDefined());
    hidden();
    await act(async () => recover?.(json(admin)));
    expect(await screen.findByText("Migration fixture A")).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(posted).not.toHaveBeenCalled();
  });

  it("does not open the report or navigation item for a director", async () => {
    const fetch = stubApi({
      "GET /api/auth/me": { body: { ...admin, user: { ...admin.user, role: "director" }, homePath: "/dashboard" } },
    });
    const { router } = renderRoute(page, { locale: "en" });
    await waitFor(() => expect(router.state.location.pathname).toBe("/dashboard"));
    expect(document.querySelector('a[href="/admin/migration-invitations"]')).toBeNull();
    expect(fetch.mock.calls.some(([path]) => String(path).includes(endpoint))).toBe(false);
  });
});
