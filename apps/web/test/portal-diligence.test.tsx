// IMBC-09 / IMBC-10 / OPR-09: exercise the user paths, including external non-disclosure and exact totals.
import { catalogDownloadContext } from "@imbc/contracts";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DiligenceCard } from "@/features/portal-diligence/card";
import { DiligenceTasks } from "@/features/portal-diligence/tasks";
import { meKey, type Me } from "@/lib/session";
import { stubApi } from "./support/api";
import { mockSmallScreen } from "./support/media";
import { renderRoute } from "./support/render";

const id = (i: number) => "00000000-0000-4000-8000-" + String(i).padStart(12, "0");
const p = id(1),
  r = id(2),
  thread = id(3),
  task = id(4),
  path = "/api/v1/profiles/" + p + "/portal-diligence",
  queue = "/api/v1/portal-diligence/tasks";
const actor = (role: Me["user"]["role"]): Me => ({
  user: {
    id: id(10),
    role,
    organizationId: id(11),
    organizationType: role === "operator" || role === "observer" ? role : "imbc",
    email: "test@example.local",
    locale: "en",
    fullName: null,
  },
  gates: { mfa: true, responsibility: true },
  homePath: "/dashboard",
});
const request = {
  id: task,
  threadId: thread,
  status: "pending",
  createdAt: "2026-11-21T11:00:00Z",
  completedAt: null,
  reportId: null,
};
const report = {
  id: r,
  checkedAt: "2026-11-20",
  risk: "amber",
  overview: { companyName: "Internal review name", bin: null, taxRegime: null, director: "Internal Director" },
  registries: [{ code: "company_enterprise.01", label: "Source register", mark: "no_answer" }],
  taxPayments: [{ year: 2025, tax: "9007199254740993.55", payroll: null, total: null }],
  contracts: { count: "0", total: null },
};
const summary = {
  profileId: p,
  access: "summary",
  checkedAt: "2026-11-20",
  enhanced: false,
  report: null,
  reports: [],
  request: null,
  canRequest: false,
  publication: { canPublish: false, sourceVersion: null },
};
const staff = {
  ...summary,
  access: "report",
  report,
  reports: [{ id: r, checkedAt: report.checkedAt }],
  publication: { canPublish: false, sourceVersion: null },
};
const show = (tasks = false) =>
  renderRoute("/", {
    locale: "en",
    routes: [
      {
        path: "/",
        element: tasks ? <DiligenceTasks /> : <DiligenceCard profileId={p} companyName="Visible company" />,
      },
    ],
  });
afterEach(cleanup);
describe("OP-03 diligence / IMBC-09", () => {
  it("creates a scoped operator request, opens its thread and refreshes its pending outcome passively", async () => {
    const me = actor("operator");
    let created = false,
      completed = false;
    const post = vi.fn((_u: URL, i?: RequestInit) => {
      created = true;
      expect(new Headers(i?.headers).get("Idempotency-Key")).toMatch(/^[\da-f-]{36}$/i);
      expect(new Headers(i?.headers).get("x-imbc-diligence-context")).toBe(catalogDownloadContext(me.user));
      expect(JSON.parse(String(i?.body))).toEqual({ subject: "Check company", body: "Please confirm the date." });
      return Response.json(request);
    });
    const get = vi.fn((_u: URL, i?: RequestInit) => {
      if (new Headers(i?.headers).has("x-imbc-passive-read") && created) completed = true;
      return Response.json({
        ...summary,
        canRequest: !created,
        request: created
          ? { ...request, ...(completed ? { status: "completed", completedAt: "2026-11-22T11:00:00Z" } : {}) }
          : null,
      });
    });
    stubApi({ "GET /api/auth/me": { body: me }, ["GET " + path]: get, ["POST " + path + "/requests"]: post });
    const { user } = show();
    await user.click(await screen.findByRole("button", { name: /request.*(check|update)/i }));
    const panel = within(screen.getByRole("dialog"));
    // A-15, SYS-06: both fields are visibly and programmatically required; an empty send names each cause under its
    // field, focuses the first one and keeps what was typed elsewhere.
    const subject = panel.getByRole("textbox", { name: "Subject" }),
      message = panel.getByRole("textbox", { name: "Message" });
    expect(subject.closest(".form-field")?.querySelector("label")?.textContent).toBe("Subject *");
    expect([subject.hasAttribute("required"), message.hasAttribute("required")]).toEqual([true, true]);
    await user.clear(subject);
    await user.clear(message);
    await user.type(message, "   ");
    await user.click(panel.getByRole("button", { name: "Send request" }));
    expect(post).not.toHaveBeenCalled();
    expect(subject.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(subject.getAttribute("aria-describedby")!)?.textContent).toBe("Enter a subject");
    expect(document.getElementById(message.getAttribute("aria-describedby")!)?.textContent).toBe("Enter a message");
    expect(document.activeElement).toBe(subject);
    await user.type(subject, "Check company");
    expect(subject.getAttribute("aria-invalid")).toBeNull();
    expect((message as HTMLTextAreaElement).value).toBe("   ");
    await user.clear(message);
    await user.type(message, "Please confirm the date.");
    await user.click(panel.getByRole("button", { name: "Send request" }));
    expect((await screen.findByRole("link", { name: "Open conversation" })).getAttribute("href")).toBe(
      "/operator/requests?inquiry=" + thread,
    );
    expect(post).toHaveBeenCalledTimes(1);
    // P1-№13: focus coming back to a visible window does not re-read at once; a tab shown again does.
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await screen.findByText(/request completed/i);
  });
  // OP-03 (prototype `reviewText(report ? 'requestUpdate' : 'requestCheck')`): without a published report the operator asks
  // for a Due Diligence check, even when a check was run; with a report — for an update.
  it.each([
    [{ ...summary, access: "report", canRequest: true }, "Request a Due Diligence check"],
    [{ ...staff, canRequest: true }, "Request an update"],
  ] as const)("operator request button follows the published report (%#)", async (view, label) => {
    stubApi({ "GET /api/auth/me": { body: actor("operator") }, ["GET " + path]: { body: view } });
    show();
    expect(await screen.findByRole("button", { name: label })).toBeTruthy();
  });
  // Delta v1.4 (owner decisions 30.11.2026, instead of IMBC-09/DATA-13): the operator and the observer read the risk level
  // and the four report tabs, as in the approved design; only the operator asks IMBC for a new check.
  it.each(["operator", "observer"] as const)("%s sees the risk level and opens all four report tabs", async (role) => {
    stubApi({ "GET /api/auth/me": { body: actor(role) }, ["GET " + path]: { body: { ...staff, canRequest: true } } });
    const { user } = show();
    const card = (await screen.findByRole("button", { name: /open.*report/i })).closest("[data-profile-diligence]") as HTMLElement;
    expect(within(card).getByText("Moderate risk")).toBeTruthy();
    expect(Array.from(card.querySelectorAll(".profile-review-check")).map((row) => row.textContent)).toEqual(["EnterpriseNo answer"]);
    expect(!!screen.queryByRole("button", { name: /request.*(check|update)/i })).toBe(role === "operator");
    expect(screen.queryByRole("button", { name: /publish/i })).toBeNull();
    await user.click(within(card).getByRole("button", { name: /open.*report/i }));
    expect(screen.getAllByRole("tab")).toHaveLength(4);
    await screen.findByText("Internal Director");
    await user.click(screen.getByRole("tab", { name: /register/i }));
    await screen.findByText("Source register");
  });
  it.each(["operator", "observer"] as const)(
    "shows only the date to %s while the server still answers with the summary projection",
    async (role) => {
      stubApi({ "GET /api/auth/me": { body: actor(role) }, ["GET " + path]: { body: summary } });
      show();
      await screen.findByText("20.11.2026");
      expect(document.querySelector("[data-report-risk]")).toBeNull();
      expect(document.querySelector(".profile-review-check")).toBeNull();
      expect(screen.queryByRole("button", { name: /open.*report/i })).toBeNull();
    },
  );
  it("the administrator opens the full report without request or publication controls (delta v1.4)", async () => {
    stubApi({ "GET /api/auth/me": { body: actor("administrator") }, ["GET " + path]: { body: { ...staff, canRequest: true } } });
    const { user } = show();
    await user.click(await screen.findByRole("button", { name: /open.*report/i }));
    expect(screen.getAllByRole("tab")).toHaveLength(4);
    await screen.findByText("Internal Director");
    expect(screen.queryByRole("button", { name: /request.*(check|update)/i })).toBeNull();
  });
  it("opens all four report tabs, keeps missing different from zero and drops detail immediately on role change", async () => {
    stubApi({ "GET /api/auth/me": { body: actor("director") }, ["GET " + path]: { body: staff } });
    const { user, queryClient } = show();
    // Карточка прототипа (`diligenceMeta`, `diligenceIndicators`): источник и худшая отметка по группе реестров.
    const card = (await screen.findByRole("button", { name: /open.*report/i })).closest("[data-profile-diligence]") as HTMLElement;
    expect(within(card).getByText("Source").nextElementSibling?.textContent).toBe("Adata");
    expect(Array.from(card.querySelectorAll(".profile-review-check")).map((row) => row.textContent)).toEqual(["EnterpriseNo answer"]);
    await user.click(await screen.findByRole("button", { name: /open.*report/i }));
    expect(screen.getAllByRole("tab")).toHaveLength(4);
    await screen.findByText("Internal Director");
    await user.click(screen.getByRole("tab", { name: /register/i }));
    await screen.findByText("Source register");
    await user.click(screen.getByRole("tab", { name: /tax/i }));
    expect(screen.getByRole("tabpanel").textContent?.replace(/[^0-9.]/g, "")).toContain("9007199254740993.55");
    await user.click(screen.getByRole("tab", { name: /contract/i }));
    expect(within(screen.getByRole("tabpanel")).getByText("0")).toBeTruthy();
    await act(async () => {
      queryClient.setQueryData(meKey, actor("observer"));
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
  it("reaches the 51st SME task, preserves the actor and restores the filtered page on back", async () => {
    const me = actor("expert"),
      seen: string[] = [];
    stubApi({
      "GET /api/auth/me": { body: me },
      ["GET " + queue]: (u, init) => {
        expect(new Headers(init?.headers).get("x-imbc-diligence-context")).toBe(catalogDownloadContext(me.user));
        seen.push(u.search);
        const start = Number(u.searchParams.get("offset") ?? 0),
          completed = u.searchParams.get("status") === "completed";
        const rows = Array.from({ length: completed ? 1 : 51 }, (_, i) => ({
          ...request,
          id: id(i + 301),
          profileId: p,
          companyName: "Task " + (i + 1),
          eligibleReportIds: [],
          ...(completed ? { status: "completed", completedAt: request.createdAt, reportId: r } : {}),
        }));
        return Response.json({ items: rows.slice(start, start + 50), total: rows.length });
      },
    });
    const { user, router } = show(true);
    await screen.findByText("Task 50");
    await user.click(screen.getByRole("button", { name: "Next Page" }));
    await screen.findByText("Task 51");
    expect(screen.queryByText("Task 1")).toBeNull();
    await user.click(screen.getByRole("tab", { name: "Completed" }));
    await screen.findByText("Task 1");
    await act(() => router.navigate(-1));
    await screen.findByText("Task 51");
    await user.click(screen.getByRole("button", { name: "Previous Page" }));
    await screen.findByText("Task 50");
    expect(
      seen.some((q) => {
        const sp = new URLSearchParams(q);
        return sp.get("status") === "pending" && sp.get("offset") === "50" && sp.get("limit") === "50";
      }),
    ).toBe(true);
  });
  it("lets the specialist select an existing report, answer once and revisit the same inquiry", async () => {
    const done = { ...request, status: "completed", completedAt: "2026-11-22T11:00:00Z", reportId: r };
    let saved = false;
    const post = vi.fn((_url: URL, i?: RequestInit) => {
      expect(JSON.parse(String(i?.body))).toEqual({ reportId: r, body: "The check is complete." });
      saved = true;
      return Response.json(done);
    });
    stubApi({
      "GET /api/auth/me": { body: actor("expert") },
      ["GET " + path]: { body: staff },
      ["GET " + queue + "?status=pending&offset=0&limit=50"]: () =>
        Response.json({
          total: saved ? 0 : 1,
          items: saved ? [] : [{ ...request, profileId: p, companyName: "Visible company", eligibleReportIds: [r] }],
        }),
      ["GET " + queue + "?status=completed&offset=0&limit=50"]: {
        body: { total: 1, items: [{ ...done, profileId: p, companyName: "Visible company", eligibleReportIds: [] }] },
      },
      ["POST " + queue + "/" + task + "/complete"]: post,
    });
    const { user } = show(true);
    await user.click(await screen.findByRole("button", { name: "Review request" }));
    const panel = within(screen.getByRole("dialog"));
    // Версия отчёта — Select shadcn/ui: открыть список и выбрать единственную версию (№ 1).
    await user.click(await panel.findByRole("combobox", { name: "Report version" }));
    await user.click(await screen.findByRole("option", { name: /№ 1$/ }));
    await user.type(panel.getByLabelText("Reply"), "The check is complete.");
    await user.click(panel.getByRole("button", { name: "Send reply" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("tab", { name: "Completed" }));
    expect((await screen.findByRole("link", { name: "Open conversation" })).getAttribute("href")).toBe(
      "/imbc/requests?inquiry=" + thread,
    );
  });
  it("fetches a dated version explicitly; a failed history read never substitutes a newer report", async () => {
    const previous = id(8),
      old = {
        ...report,
        id: previous,
        checkedAt: "2026-09-16",
        overview: { companyName: "Past legal name", bin: null, taxRegime: null, director: "Past Director" },
      };
    const fail = vi.fn(() => Response.json({}, { status: 404 }));
    const read = vi
      .fn()
      .mockImplementationOnce(() => Response.json({ ...staff, report: old }))
      .mockImplementation(fail);
    stubApi({
      "GET /api/auth/me": { body: actor("expert") },
      ["GET " + path]: { body: { ...staff, reports: [...staff.reports, { id: previous, checkedAt: old.checkedAt }] } },
      ["GET " + path + "?reportId=" + previous]: read,
    });
    const { user } = show();
    // Прежняя версия — последняя в списке (№ 1), Select shadcn/ui.
    await user.click(await screen.findByRole("combobox", { name: "Report version" }));
    await user.click(await screen.findByRole("option", { name: /№ 1$/ }));
    await user.click(screen.getByRole("button", { name: /open.*report/i }));
    await screen.findByText("Past Director");
    expect(screen.queryByText("Internal Director")).toBeNull();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: /open.*report/i }));
    await screen.findByRole("alert");
    expect(screen.queryByText("Past Director")).toBeNull();
    expect(screen.queryByText("Internal Director")).toBeNull();
  });
  // Owner 06.12.2026: «только смотреть данные, которые предоставляет адата» — no typed field, the server's preview only.
  const rich = {
    checkedAt: "2026-11-20",
    risk: "green",
    reliabilityIndex: null,
    overview: {
      companyName: "Preview company",
      bin: "000040000071",
      taxRegime: "General regime",
      director: "Preview Director",
      founders: ["Caspian Valve Partners LLP", "Second Founder LLP"],
      registeredOn: "2009-11-23",
      legalForm: "Limited liability partnership",
    },
    registries: [
      { code: "company_enterprise.01", label: "Mass registration address", mark: "shown_only", attention: false },
      { code: "company_enterprise.02", label: "Clear register", mark: "clear" },
      { code: "company_finance.02", label: "Debtor under enforcement proceedings", mark: "finding" },
      { code: "company_procurement.04", label: "Participant in public procurement", mark: "shown_only" },
    ],
    taxPayments: [{ year: 2025, tax: "100", payroll: "50", total: "150" }],
    contracts: { count: "3", total: "1000" },
  };
  const publisher = (preview: unknown, post?: (u: URL, init?: RequestInit) => Response) =>
    stubApi({
      "GET /api/auth/me": { body: actor("expert") },
      ["GET " + path]: { body: { ...staff, publication: { sourceVersion: "canonical-1", canPublish: true } } },
      ["GET " + path + "/preview"]: { body: { sourceVersion: "canonical-2", report: preview } },
      ...(post ? { ["POST " + path + "/reports"]: post } : {}),
    });
  const openPublish = async (user: ReturnType<typeof show>["user"]) => {
    await user.click(await screen.findByRole("button", { name: "Publish report version" }));
    const dialog = screen.getByRole("dialog");
    await within(dialog).findByText(/Review date/);
    return dialog;
  };
  it("publishes the server's preview of the source version without any typed value or a provider call", async () => {
    const post = vi.fn((_u: URL, init?: RequestInit) => {
      // The preview's source version, and nothing typed by hand (GEN-08: the server refuses `manual`).
      expect(JSON.parse(String(init?.body))).toEqual({ expectedSourceVersion: "canonical-2" });
      return Response.json(report);
    });
    const fetch = publisher(rich, post);
    const { user } = show();
    const dialog = await openPublish(user);
    const panel = within(dialog);
    expect(dialog.querySelectorAll("input, textarea, select, [role=combobox], [role=spinbutton]")).toHaveLength(0);
    expect(panel.queryByText(/missing, confirmed information/)).toBeNull();
    expect(panel.queryByRole("button", { name: "Add year" })).toBeNull();
    expect(panel.getByText("Visible company")).toBeTruthy();
    expect(panel.getByText("Low risk")).toBeTruthy();
    expect(panel.getByText("Report complete")).toBeTruthy();
    expect(panel.getAllByRole("tab").map((x) => x.textContent)).toEqual([
      "Overview",
      "Register checks",
      "Tax payments",
      "Contracts",
    ]);
    // «Результаты проверки»: IMBC-14 marks; «Нет ответа» and «Недоступно» are zero and hidden.
    const counts = Array.from(dialog.querySelectorAll(".adata-finding")).map((x) => x.textContent);
    expect(counts).toEqual(["Critical1", "Needs attention1", "For information1", "Clear1"]);
    const factors = Array.from(dialog.querySelectorAll(".adata-factors li")).map((x) => x.textContent);
    expect(factors).toEqual([
      "FinanceDebtor under enforcement proceedingsCritical",
      "ProcurementParticipant in public procurementNeeds attention",
    ]);
    const facts = Array.from(dialog.querySelectorAll(".adata-facts > div")).map((x) => x.textContent);
    expect(facts).toEqual([
      "BIN000040000071",
      "DirectorPreview Director",
      "FoundersCaspian Valve Partners LLP, Second Founder LLP",
      "Registration date23.11.2009",
      "Legal formLimited liability partnership",
    ]);
    expect(dialog.querySelector("[data-report-index]")).toBeNull();
    await user.click(panel.getByRole("button", { name: "Publish report version" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(fetch.mock.calls.map((x) => String(x[0])).some((x) => x.includes("/runs") || x.includes("adata."))).toBe(
      false,
    );
  });
  it("skips every tab, block and row Adata returned nothing for, without empty states", async () => {
    const bare = {
      ...rich,
      risk: "amber",
      overview: { companyName: "Bare company", bin: "000040000071", taxRegime: null, founders: [], director: null },
      registries: [
        { code: "company_enterprise.02", label: "Clear register", mark: "clear" },
        { code: "company_enterprise.03", label: "Silent register", mark: "no_answer" },
      ],
      taxPayments: [],
      contracts: { count: null, total: null },
    };
    publisher(bare);
    const { user } = show();
    let dialog = await openPublish(user);
    expect(within(dialog).getAllByRole("tab").map((x) => x.textContent)).toEqual(["Overview", "Register checks"]);
    expect(Array.from(dialog.querySelectorAll(".adata-finding")).map((x) => x.textContent)).toEqual([
      "Critical0",
      "Needs attention0",
      "For information0",
      "Clear1",
      "No answer1",
    ]);
    expect(within(dialog).getByText("The available registers show no material risk factors")).toBeTruthy();
    expect(Array.from(dialog.querySelectorAll(".adata-facts > div")).map((x) => x.textContent)).toEqual([
      "BIN000040000071",
    ]);
    expect(within(dialog).getByText("Partial report")).toBeTruthy();
    expect(within(dialog).queryByText("No data for this section")).toBeNull();
    expect(within(dialog).queryByText("Not available")).toBeNull();
    cleanup();
    // Only the overview has data: no tab switch, no findings block, only the rows Adata returned.
    publisher({ ...bare, registries: [], overview: { ...bare.overview, bin: null, legalForm: "LLP" } });
    const second = show();
    dialog = await openPublish(second.user);
    expect(within(dialog).queryByRole("tablist")).toBeNull();
    expect(within(dialog).queryAllByRole("tab")).toHaveLength(0);
    expect(dialog.querySelector('[data-report-section="findings"]')).toBeNull();
    expect(dialog.querySelector('[data-report-section="riskFactors"]')).toBeNull();
    expect(Array.from(dialog.querySelectorAll(".adata-facts > div")).map((x) => x.textContent)).toEqual([
      "Legal formLLP",
    ]);
  });
  it("shows the reliability index block only when the report has a value", async () => {
    publisher({ ...rich, reliabilityIndex: 94 });
    const { user } = show();
    let dialog = await openPublish(user);
    const index = dialog.querySelector("[data-report-index]") as HTMLElement;
    expect(index.textContent).toBe("Reliability index94of 100");
    expect(index.querySelector("meter")?.getAttribute("value")).toBe("94");
    expect(index.querySelector("meter")?.getAttribute("data-tone")).toBe("success");
    expect(dialog.querySelector(".adata-overview-grid")?.hasAttribute("data-index")).toBe(true);
    cleanup();
    publisher({ ...rich, reliabilityIndex: null });
    const second = show();
    dialog = await openPublish(second.user);
    expect(dialog.querySelector("[data-report-index]")).toBeNull();
    expect(dialog.querySelector(".adata-overview-grid")?.hasAttribute("data-index")).toBe(false);
    expect(within(dialog).queryByText("Reliability index")).toBeNull();
  });
  it("renders tax rows as labelled cards on mobile and suppresses desktop-only operator compose", async () => {
    mockSmallScreen(true);
    stubApi({
      "GET /api/auth/me": { body: actor("operator") },
      ["GET " + path]: { body: { ...summary, canRequest: true } },
    });
    show();
    await screen.findByText("20.11.2026");
    expect(screen.queryByRole("button", { name: /request/i })).toBeNull();
    cleanup();
    stubApi({ "GET /api/auth/me": { body: actor("expert") }, ["GET " + path]: { body: staff } });
    const { user } = show();
    await user.click(await screen.findByRole("button", { name: /open.*report/i }));
    await user.click(screen.getByRole("tab", { name: /tax payments/i }));
    expect(screen.getByRole("tabpanel").querySelector("ul.mobile-card-list")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });
  it("does not request either due diligence projection or SME tasks for a producer", async () => {
    const fetch = stubApi({
      "GET /api/auth/me": {
        body: { ...actor("manufacturer"), user: { ...actor("manufacturer").user, organizationType: "manufacturer" } },
      },
    });
    show();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(document.querySelector("[data-profile-diligence]")).toBeNull();
    cleanup();
    show(true);
    await screen.findByText("This section is unavailable for your role.");
    expect(fetch.mock.calls.map((x) => String(x[0])).some((x) => x.includes("portal-diligence"))).toBe(false);
  });
  it("does not offer an older report to settle a new request even if it is still in company history", async () => {
    stubApi({
      "GET /api/auth/me": { body: actor("expert") },
      ["GET " + path]: { body: staff },
      ["GET " + queue + "?status=pending&offset=0&limit=50"]: {
        body: {
          total: 1,
          items: [{ ...request, profileId: p, companyName: "Visible company", eligibleReportIds: [] }],
        },
      },
    });
    const { user } = show(true);
    await user.click(await screen.findByRole("button", { name: "Review request" }));
    const panel = within(screen.getByRole("dialog"));
    await panel.findByText(/unused report version/i);
    expect(panel.queryByLabelText("Report version")).toBeNull();
    expect((panel.getByRole("button", { name: "Send reply" }) as HTMLButtonElement).disabled).toBe(true);
    expect(panel.getByRole("link", { name: "Open company profile" }).getAttribute("href")).toBe("/companies/" + p);
  });
  it("retains the submitted body, private attachment and key when the operator retries a lost receipt", async () => {
    const f = id(30),
      keys: string[] = [],
      payloads: unknown[] = [];
    let pending = false;
    const upload = vi.fn((_u: URL, i?: RequestInit) => {
      expect(i?.body instanceof FormData).toBe(true);
      return Response.json({ id: f, name: "request.pdf", mimeType: "application/pdf", sizeBytes: 4 });
    });
    const post = vi.fn((_u: URL, i?: RequestInit) => {
      keys.push(new Headers(i?.headers).get("Idempotency-Key")!);
      payloads.push(JSON.parse(String(i?.body)));
      if (keys.length === 1) throw new TypeError("lost");
      pending = true;
      return Response.json(request);
    });
    stubApi({
      "GET /api/auth/me": { body: actor("operator") },
      ["GET " + path]: () => Response.json({ ...summary, canRequest: !pending, request: pending ? request : null }),
      ["POST " + path + "/requests"]: post,
      "POST /api/v1/inquiries/attachments": upload,
    });
    const { user } = show();
    await user.click(await screen.findByRole("button", { name: /request.*(check|update)/i }));
    const panel = within(screen.getByRole("dialog"));
    await user.upload(
      document.querySelector("#final-request-files") as HTMLInputElement,
      new File(["test"], "request.pdf", { type: "application/pdf" }),
    );
    await panel.findByText("request.pdf");
    await user.click(panel.getByRole("button", { name: "Send request" }));
    await panel.findByText(/saving could not be confirmed/i);
    await user.click(panel.getByRole("button", { name: "Send request" }));
    await screen.findByRole("link", { name: "Open conversation" });
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    expect(payloads[1]).toEqual(payloads[0]);
    expect(payloads[0]).toMatchObject({ attachmentIds: [f] });
    expect(upload).toHaveBeenCalledTimes(1);
  });
  it("marks only values supplemented by IMBC, including an explicit zero, on each authorized report tab", async () => {
    const supplemented = {
      ...report,
      overview: {
        ...report.overview,
        taxRegime: "Manual regime",
        manualFields: ["taxRegime", "contracts:count", "tax:2025:tax"],
      },
    };
    stubApi({
      "GET /api/auth/me": { body: actor("expert") },
      ["GET " + path]: { body: { ...staff, report: supplemented } },
    });
    const { user } = show();
    await user.click(await screen.findByRole("button", { name: /open.*report/i }));
    // NFR-06: a version published before 06.12.2026 keeps its marks of values added by IMBC.
    await user.click(screen.getByRole("tab", { name: /tax payments/i }));
    expect(screen.getAllByText("Added by IMBC")).toHaveLength(2);
    expect(screen.getAllByText("Added by IMBC")[0]!.parentElement?.textContent).toContain("Manual regime");
    await user.click(screen.getByRole("tab", { name: /contracts/i }));
    expect(screen.getByText("Added by IMBC").parentElement?.textContent).toContain("0");
  });
});
