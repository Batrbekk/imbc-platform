import { screen, waitFor, within } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { catalogDownloadContext, type SmeTaskItem } from "@imbc/contracts";
import { SmeAssignmentsPage, SmeTasksPage, SmeOverviewPage } from "@/features/sme-tasks/pages";
import { renderRoute } from "./support/render";
import { stubApi } from "./support/api";
import { mockSmallScreen } from "./support/media";
import en from "../messages/en.json";
const json = (body: unknown) => Response.json(body);
const u = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const who = {
    id: u(1),
    organizationId: u(2),
    role: "expert" as const,
    organizationType: "imbc" as const,
    email: "sme@test.local",
    locale: "en" as const,
    fullName: "Case worker",
  },
  me = { user: who, gates: { mfa: true, responsibility: true }, homePath: "/imbc/overview" };
const row: SmeTaskItem = {
  id: u(3),
  profileId: u(4),
  kind: "initial_profile",
  company: "Fixture manufacturer",
  bin: null,
  owner: null,
  createdAt: "2026-11-20T22:00:00Z",
  closedAt: null,
  status: "free",
  revision: "0",
  threadId: null,
  productId: null,
};
function setup() {
  let record = { ...row };
  const overview = {
    free: 1,
    mine: 0,
    pendingDiligence: 0,
    unanswered: 1,
    upcoming: [row],
    recent: [
      {
        id: u(5),
        threadId: u(5),
        subject: "Submitted question",
        company: "Fixture operator",
        date: row.createdAt,
        kind: "inquiry",
      },
    ],
    agar: {
      year: 2026,
      total: 0,
      rosterLoaded: false,
      counts: { under_assessment: 0, recommendations_issued: 0, in_implementation: 0, ceased: 0 },
    },
  };
  return stubApi({
    "GET /api/auth/me": { body: me },
    "GET /api/v1/sme/overview": { body: overview },
    "GET /api/v1/sme/catalog-overview": {
      body: {
        total: 0,
        byRegion: [],
        byCommodityGroup: [],
        siteSurveyed: 0,
        unifiedRegister: 0,
        updateStatus: { active: 0, outdated: 0, unresponsive: 0 },
        tier: { tier_1: 0, tier_2: 0 },
        production: { products: 0, groups: [], types: [] },
        generatedAt: row.createdAt,
      },
    },
    "GET /api/v1/sme/tasks": () =>
      json({
        items: [record],
        total: 1,
        offset: 0,
        limit: 20,
        tabs: { all: 1, free: record.owner ? 0 : 1, mine: record.owner ? 1 : 0, done: 0 },
        owners: [],
      }),
    ["GET /api/v1/sme/tasks/initial_profile/" + row.id]: () => json({ task: record, history: [], surveyResults: [] }),
    ["POST /api/v1/sme/tasks/initial_profile/" + row.id + "/claim"]: (_url, init) => {
      expect(new Headers(init?.headers).get("x-imbc-catalog-context")).toBe(catalogDownloadContext(who));
      expect(JSON.parse(String(init?.body))).toEqual({ expectedRevision: "0" });
      record = { ...row, owner: { id: who.id, name: "Case worker" }, status: "in_progress", revision: "1" };
      return json({ task: record, history: [], surveyResults: [] });
    },
  });
}
describe("REV-01/02: live SME workspaces", () => {
  it("IMBC-11/REV-07: the task card says why operators do not see the company and links to setting the result", async () => {
    const api = setup();
    const visibility = "/api/v1/profiles/" + row.profileId + "/due-diligence/visibility";
    const base = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) =>
      String(input).endsWith(visibility)
        ? json({ profileId: row.profileId, visibleToOperators: false, hiddenReason: "no_diligence_result", diligenceResult: null })
        : base(input, init),
    );
    const { user } = renderRoute("/reviews?tab=free", { locale: "en", routes: [{ path: "/reviews", element: <SmeTasksPage /> }] });
    await user.click(await screen.findByRole("button", { name: row.company }));
    const detail = await screen.findByRole("dialog");
    const notice = await waitFor(() => {
      const node = detail.querySelector<HTMLElement>("[data-catalog-visibility]");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(notice.getAttribute("data-catalog-visibility")).toBe("no_diligence_result");
    expect(notice.textContent).toContain(en.catalogVisibility.hidden);
    expect(notice.textContent).toContain(en.catalogVisibility.reason.no_diligence_result);
    expect(notice.querySelector("a")?.getAttribute("href")).toBe("/imbc/profiles/" + row.profileId + "/due-diligence");
    expect(notice.querySelector("a")?.textContent).toBe(en.catalogVisibility.setResult);
  });
  it("opens the company records of a task directly from the real SME drawer and keeps this exact queue as the return address",async()=>{
    setup();const {user,router}=renderRoute("/reviews?tab=free",{locale:"en",routes:[{path:"/reviews",element:<SmeTasksPage/>},{path:"/imbc/profiles/:id/due-diligence",element:<p>Company record destination</p>}]});
    await user.click(await screen.findByRole("button",{name:row.company}));
    const detail=await screen.findByRole("dialog");
    const links=Array.from(detail.querySelectorAll("a"));
    for(const segment of ["due-diligence","site-surveys","operator-cooperation"]) expect(links.some(a=>a.getAttribute("href")==="/imbc/profiles/"+row.profileId+"/"+segment)).toBe(true);
    // Owner's decision 30.11.2026: operator visits are read on the records page of «Работа с компанией».
    expect(links.some(a=>a.getAttribute("href")==="/companies/"+row.profileId+"/operator-activity?kind=visit")).toBe(true);
    const origin=router.state.location.pathname+router.state.location.search;
    await user.click(links.find(a=>a.getAttribute("href")?.endsWith("/due-diligence"))!);
    expect(router.state.location.state).toEqual({from:origin});
  });
  it("REV-02, REV-03: a review taken by another SME opens only for viewing, from the drawer", async () => {
    const api = setup();
    const foreign = { ...row, owner: { id: u(9), name: "Other SME" }, status: "in_progress" as const, revision: "2" };
    const base = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) => {
      const path = String(input);
      if (path.includes("/api/v1/sme/tasks/initial_profile/" + row.id)) return json({ task: foreign, history: [], surveyResults: [] });
      if (path.includes("/api/v1/sme/tasks?"))
        return json({ items: [foreign], total: 1, offset: 0, limit: 20, tabs: { all: 1, free: 0, mine: 0, done: 0 }, owners: [] });
      return base(input, init);
    });
    const { user } = renderRoute("/reviews", { locale: "en", routes: [{ path: "/reviews", element: <SmeTasksPage /> }] });
    await user.click(await screen.findByRole("button", { name: row.company }));
    const detail = await screen.findByRole("dialog");
    const view = await waitFor(() => {
      const link = Array.from(detail.querySelectorAll("a")).find((a) => a.textContent === en.smeTasks.view);
      expect(link).toBeTruthy();
      return link!;
    });
    expect(view.getAttribute("href")).toBe("/reviews/assignments/" + row.id + "?view=1");
    expect(Array.from(detail.querySelectorAll("a")).some((a) => a.textContent === en.smeTasks.open)).toBe(false);
  });
  it("REV-01: the manager assigns a task without a comment; the comment stays optional", async () => {
    const admin = { ...me, user: { ...who, role: "administrator" as const } };
    const sent: unknown[] = [];
    const page = { items: [row], total: 1, offset: 0, limit: 20, tabs: { all: 1, free: 1, mine: 0, in_progress: 0, done: 0 }, owners: [],
      assignees: [{ id: u(9), name: "Second SME", open: 0 }] };
    stubApi({
      "GET /api/auth/me": { body: admin },
      "GET /api/v1/admin/sme-tasks": { body: page },
      ["GET /api/v1/admin/sme-tasks/initial_profile/" + row.id]: { body: { task: row, history: [], surveyResults: [] } },
      ["POST /api/v1/admin/sme-tasks/initial_profile/" + row.id + "/assign"]: (_url, init) => {
        sent.push(JSON.parse(String(init?.body)));
        return json({ task: { ...row, owner: { id: u(9), name: "Second SME" }, status: "in_progress", revision: "1" }, history: [], surveyResults: [] });
      },
    });
    const { user } = renderRoute("/admin/tasks", { locale: "en", routes: [{ path: "/admin/tasks", element: <SmeAssignmentsPage /> }] });
    await user.click(await screen.findByRole("button", { name: row.company }));
    const detail = await screen.findByRole("dialog");
    await user.click(await within(detail).findByRole("radio", { name: "Second SME" }));
    expect((within(detail).getByRole("textbox") as HTMLTextAreaElement).required).toBe(false);
    const submit = within(detail).getByRole("button", { name: en.smeTasks.assign });
    expect(submit.hasAttribute("disabled")).toBe(false);
    await user.click(submit);
    await waitFor(() => expect(sent).toEqual([{ expectedRevision: "0", expertId: u(9) }]));
  });
  it("SME-TASKS: the third line of a task row is the prototype's summary — changed sections, survey site, AGAR product", async () => {
    const items: SmeTaskItem[] = [
      { ...row, id: u(21), kind: "profile_changes", summary: { changedSections: 3, site: null, product: null } },
      { ...row, id: u(22), kind: "site_inspection", summary: { changedSections: null, site: "Synthetic city, Synthetic street 1", product: null } },
      { ...row, id: u(23), kind: "agar_assessment", productId: u(30), summary: { changedSections: null, site: null, product: { nameRu: "Синтетическая продукция", nameEn: "Synthetic product" } } },
      { ...row, id: u(24), kind: "site_inspection", summary: { changedSections: null, site: null, product: null } },
      { ...row, id: u(25), kind: "initial_profile" },
    ];
    stubApi({
      "GET /api/auth/me": { body: me },
      "GET /api/v1/sme/tasks": () => json({ items, total: items.length, offset: 0, limit: 20, tabs: { all: 5, free: 5, mine: 0, done: 0 }, owners: [] }),
    });
    renderRoute("/reviews", { locale: "en", routes: [{ path: "/reviews", element: <SmeTasksPage /> }] });
    await screen.findAllByRole("button", { name: row.company });
    const lines = Array.from(document.querySelectorAll("[data-task-summary]"), (node) => node.textContent);
    expect(lines).toEqual([
      en.smeTasks.changed.replace("{n}", "3"),
      "Synthetic city, Synthetic street 1",
      "Synthetic product",
      en.smeTasks.site_inspection,
      en.smeTasks.initialSummary,
    ]);
  });
  it("claims at the displayed revision then enters the canonical submission", async () => {
    setup();
    const { user } = renderRoute("/reviews", {
      locale: "en",
      routes: [{ path: "/reviews", element: <SmeTasksPage /> }],
    });
    await user.click(await screen.findByRole("button", { name: "Claim task" }));
    await waitFor(() => expect(screen.getByText("Case worker")).toBeTruthy());
    expect(screen.getByRole("link", { name: /Review|Open|Check/i }).getAttribute("href")).toContain(
      "/reviews/assignments/" + row.id,
    );
  });
  it("renders the SME lead and the shared catalogue, with real KPI drilldowns", async () => {
    const calls = setup();
    const { user, router } = renderRoute("/imbc/overview", {
      locale: "en",
      routes: [
        { path: "/imbc/overview", element: <SmeOverviewPage /> },
        { path: "/reviews", element: <h1>Scoped list</h1> },
      ],
    });
    await screen.findByText("Submitted question");
    expect(document.querySelector('[data-screen="SME-01"] [data-overview-lead]')).toBeTruthy();
    await waitFor(() => expect(document.getElementById("op01-catalogue-btn")).toBeTruthy());
    expect(calls.mock.calls.some(([url]) => String(url).includes("/api/v1/dashboard/"))).toBe(false);
    await user.click(screen.getByRole("button", { name: /Unassigned tasks/ }));
    expect(router.state.location).toMatchObject({ pathname: "/reviews", search: "?tab=free" });
  });
  it("uses the original mobile card and serves a read-only task drawer", async () => {
    mockSmallScreen(true);
    {
      setup();
      const { user } = renderRoute("/reviews", {
        locale: "en",
        routes: [{ path: "/reviews", element: <SmeTasksPage /> }],
      });
      await user.click(await screen.findByRole("button", { name: row.company }));
      expect(await screen.findByRole("dialog")).toBeTruthy();
      expect(document.querySelector("[data-task-id].task-card")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Claim task" })).toBeNull();
    }
  });
});
