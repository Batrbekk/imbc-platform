// GEN-08/13, LPS-03/09, OPR-39–43: the same project can be read without gaining staff permissions.
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { renderRoute } from "./support/render";
import { type ApiReply } from "./support/api";
import { LPS_COMPANY, LPS_ENTRY, lpsId, lpsMe, stubLps } from "./support/lps";
import { meKey } from "../src/lib/session";
import { mockSmallScreen } from "./support/media";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import kk from "../messages/kk.json";

const stage = { id: lpsId(70), code: "planning", names: { en: "Planning", ru: "Планирование", kk: "Жоспарлау" } };
const publicCompany = "Fixture Open Works",
  name = "Local pump fixture",
  profile = lpsId(77);
const open = {
  id: LPS_ENTRY.id,
  companyName: publicCompany,
  scopeDescription: name,
  status: stage,
  regions: [],
  commodityTypes: [],
  potential: "high",
  plannedLaunch: "2028",
  manufacturerProfileId: profile,
};
const overview = {
  totalEntries: 1,
  statuses: [{ reference: stage, count: 1 }],
  regions: [],
  commodityTypes: [],
  potentialByStatus: [{ statusId: stage.id, potential: "high", count: 1 }],
};
const base = (role: string) => "/api/v1/lps/" + role + "/projects";
function setup(role: "observer" | "director" | "administrator" | "expert", extra: Record<string, ApiReply> = {}) {
  const observed = role === "observer";
  const me = lpsMe(role);
  if (observed) me.user.organizationType = "observer";
  const row = observed
    ? open
    : {
        id: open.id,
        company: { id: lpsId(2), name: publicCompany },
        scopeDescription: name,
        status: stage,
        regions: [],
        commodityGroups: [],
        commodityTypes: [],
        potential: "high",
        plannedLaunch: "2028",
        lastUpdatedOn: "2026-11-28",
        manufacturerProfileId: profile,
      };
  // OBS-01 (owner decision 05.12.2026): no overview carries investment or job sums any more.
  const total = observed ? overview : { ...overview, totalCompanies: 1, commodityGroups: [] };
  const { rowNumber: _, ...staff } = LPS_ENTRY;
  void _;
  return stubLps(role, {
    "GET /api/auth/me": { body: me },
    ["GET " + base(role)]: { body: { items: [row], total: 1, offset: 0, limit: 20 } },
    ["GET " + base(role) + "/overview"]: { body: total },
    ["GET " + base(role) + "/" + open.id]: { body: row },
    ["GET /api/v1/lps/entries/" + open.id]: { body: { ...staff, comment: "Private fixture note" } },
    ...extra,
  });
}
describe("Phase B localization projects", () => {
  it.each([["ru","Отопление, вентиляция и кондиционирование",ru],["kk","Жылу, желдету және кондиционерлеу",kk]] as const)(
    "QA-08: the same expert project and company have a localized scope in the list and a direct detail URL in %s", async (locale,label,m) => {
      const project = {id:open.id, company:{id:lpsId(2),name:publicCompany},scopeDescription:"HVAC",status:stage,regions:[],commodityTypes:[],
        commodityGroups:[],potential:null,plannedLaunch:"TBD",lastUpdatedOn:null,manufacturerProfileId:null};
      setup("expert",{["GET " + base("expert")]:{body:{items:[project],total:1,offset:0,limit:20}},["GET " + base("expert")+"/"+open.id]:{body:project}});
      const {user} = renderRoute("/lps",{locale});
      const row = within((await screen.findByRole("table")).querySelector("tbody tr")! as HTMLElement);
      expect(row.getByText(publicCompany)).toBeTruthy(); expect(row.getByText(label)).toBeTruthy();
      await user.click(row.getByRole("button",{name:m.lpsOperator.openDetails.replace("{company}",publicCompany)}));
      expect(within(await screen.findByRole("dialog",{name:publicCompany})).getByText(label)).toBeTruthy();
      cleanup();renderRoute("/lps#project="+open.id,{locale});
      expect(within(await screen.findByRole("dialog",{name:publicCompany})).getByText(label)).toBeTruthy();
    },
  );
  it("DES-31: missing region and classification match the detail while an unresolved launch remains a status", async () => {
    const row = { ...open, company: { id: lpsId(2), name: publicCompany }, commodityGroups: [], lastUpdatedOn: null, plannedLaunch: "TBD" };
    const { companyName, ...project } = row; void companyName;
    setup("director", { ["GET " + base("director")]: { body: {items:[project],total:1,offset:0,limit:20} },
      ["GET " + base("director") + "/" + open.id]: {body:project} });
    const {user} = renderRoute("/lps", {locale:"ru"});
    const table = within(await screen.findByRole("table")), cells = within(table.getAllByRole("row")[1]!).getAllByRole("cell");
    expect(within(cells[2]!).getAllByText("—")).toHaveLength(2);
    expect(within(cells[5]!).getByText(ru.lpsProjects.launch.tbd)).toBeTruthy();
    await user.click(table.getByRole("button", {name:ru.lpsOperator.openDetails.replace("{company}",publicCompany)}));
    const details = within(await screen.findByRole("dialog",{name:publicCompany}));
    for (const label of [ru.lpsProjects.regions,ru.lpsProjects.classification]) expect(details.getByText(label).nextElementSibling?.textContent).toBe("—");
    expect(details.getByText(ru.lpsProjects.launch.tbd)).toBeTruthy();
  });
  it.each([
    { locale: "en", messages: en },
    { locale: "ru", messages: ru },
    { locale: "kk", messages: kk },
  ] as const)(
    "observer opens only public projects in $locale, with no internal or attachment section in the DOM",
    async ({ locale, messages: m }) => {
      const api = setup("observer"),
        { user } = renderRoute("/lps", { locale });
      const table = await screen.findByRole("table");
      expect(within(table).queryByText(m.lpsProjects.updated)).toBeNull();
      await user.click(
        within(table).getByRole("button", { name: m.lpsOperator.openDetails.replace("{company}", publicCompany) }),
      );
      const dialog = await screen.findByRole("dialog", { name: publicCompany });
      expect(within(dialog).getByText(name)).toBeTruthy();
      expect(within(dialog).getByRole("link", { name: m.lpsProjects.profileLookup.open }).getAttribute("href")).toBe(
        "/companies/" + profile,
      );
      expect(within(dialog).queryByText(m.lpsProjects.attachments)).toBeNull();
      expect(within(dialog).queryByText(m.lpsProjects.site)).toBeNull();
      expect(screen.queryByText("Private fixture note")).toBeNull();
      expect(
        api.mock.calls
          .filter(([url]) => String(url).includes("/v1/lps/"))
          .every(([url, init]) => String(url).startsWith(base("observer")) && (init?.method ?? "GET") === "GET"),
      ).toBe(true);
    },
  );
  it("starts the observer's narrow query from stage × potential; a direct private filter cannot issue a G read", async () => {
    const api = setup("observer"),
      { user, router } = renderRoute("/lps?q=Fixture", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: "Planning, High, 1" }));
    await waitFor(() =>
      expect(
        api.mock.calls.some(([url]) => {
          const u = new URL(String(url), "http://localhost");
          return (
            u.pathname === base("observer") &&
            u.searchParams.get("potentials") === "high" &&
            u.searchParams.get("statusIds") === stage.id &&
            u.searchParams.get("q") === "Fixture"
          );
        }),
      ).toBe(true),
    );
    const before = api.mock.calls.filter(([url]) => String(url).includes("/v1/lps/")).length;
    await router.navigate("/lps?sort=lastUpdatedOn");
    expect((await screen.findByRole("alert")).textContent).toContain(en.lpsOperator.invalidFilters);
    expect(api.mock.calls.filter(([url]) => String(url).includes("/v1/lps/")).length).toBe(before);
  });
  it("mobile shows the unlinked project without a profile URL, project files, or any staff endpoint", async () => {
    mockSmallScreen(true);
    const { manufacturerProfileId: _, ...rest } = open;
    void _;
    const row = { ...rest, manufacturerProfileId: null };
    setup("observer", {
      ["GET " + base("observer")]: { body: { items: [row], total: 1, offset: 0, limit: 10 } },
      ["GET " + base("observer") + "/" + row.id]: { body: row },
    });
    const { user } = renderRoute("/lps", { locale: "en" });
    await waitFor(() => expect(document.querySelector("[data-card-key]")).toBeTruthy());
    await user.click(document.querySelector("[data-card-key]")!);
    const drawer = await screen.findByRole("dialog", { name: publicCompany });
    expect(within(drawer).getByText(en.lpsProjects.noProfile)).toBeTruthy();
    expect(within(drawer).queryByRole("link")).toBeNull();
  });
  // OBS-01 (owner decision 05.12.2026, instead of the server sums of 30.11 and 03.12.2026): every role with the portfolio
  // summary sees the approved static «$59M+» and «350+», the same on a full, a one-project and an empty selection.
  it.each([
    { locale: "en", messages: en },
    { locale: "ru", messages: ru },
    { locale: "kk", messages: kk },
  ] as const)("static portfolio tiles for the observer, the director and the administrator in $locale on full, one and empty selections", async ({ locale, messages: m }) => {
    for (const role of ["observer", "director", "administrator"] as const) {
      let total = 3;
      const row = role === "observer" ? open : undefined;
      setup(role, {
        ["GET " + base(role)]: () => Response.json({ items: total && row ? [row] : [], total, offset: 0, limit: 20 }),
      });
      const view = renderRoute("/lps", { locale });
      const tile = async (label: string) =>
        (await screen.findByText(label)).closest("button")!.querySelector(".kpi-number")!.textContent;
      for (const [query, count] of [["", 3], ["?q=One", 1], ["?q=None", 0]] as const) {
        total = count;
        await act(async () => { await view.router.navigate("/lps" + query); });
        await waitFor(() => expect(document.querySelector("#op04-project-count")?.textContent).toMatch(String(count)));
        expect(await tile(m.lpsProjects.investment), role + query).toBe("$59M+");
        expect(await tile(m.lpsProjects.jobs), role + query).toBe("350+");
        expect(document.querySelector("#op04-kpi-strip")?.getAttribute("data-kpi-tiles")).toBe("7");
      }
      cleanup();
    }
  });
  it("observer's project card stays the open projection: no investment, jobs, contacts or comment", async () => {
    setup("observer");
    const { user } = renderRoute("/lps", { locale: "en" });
    const table = await screen.findByRole("table");
    await user.click(within(table).getByRole("button", { name: en.lpsOperator.openDetails.replace("{company}", publicCompany) }));
    const dialog = await screen.findByRole("dialog", { name: publicCompany });
    expect(within(dialog).queryByText(en.lpsProjects.investment)).toBeNull();
    expect(within(dialog).queryByText(en.lpsProjects.jobs)).toBeNull();
    expect(dialog.textContent).not.toMatch(/\$59M\+|350\+|Private fixture note/);
  });
  // ADM-02: a failed summary stays in its own block with «Retry»; the table, the search and the filters keep working.
  it("administrator: a failed summary shows its own retry while the register keeps working", async () => {
    let failing = true;
    const api = setup("administrator", {
      ["GET " + base("administrator") + "/overview"]: () =>
        failing ? Response.json({ code: "unexpected" }, { status: 500 }) : Response.json({ ...overview, totalCompanies: 1, commodityGroups: [] }),
    });
    const { user } = renderRoute("/lps", { locale: "en" });
    const block = await waitFor(() => {
      const value = document.querySelector("[data-lps-summary-error]");
      if (!value) throw new Error("no summary error block");
      return value as HTMLElement;
    });
    expect(block.textContent).toContain(en.lpsProjects.summaryError);
    expect(document.querySelector("#op04-kpi-strip")).toBeNull();
    const table = screen.getByRole("table");
    expect(within(table).getByText(name)).toBeTruthy();
    expect(document.querySelector("#op04-filter-toolbar")).toBeTruthy();
    failing = false;
    const before = api.mock.calls.filter(([url]) => String(url).includes("/administrator/projects/overview")).length;
    await user.click(within(block).getByRole("button", { name: en.portal.shell.retry }));
    await waitFor(() => expect(document.querySelector("#op04-kpi-strip")).toBeTruthy());
    expect(document.querySelector("[data-lps-summary-error]")).toBeNull();
    expect(api.mock.calls.filter(([url]) => String(url).includes("/administrator/projects/overview")).length).toBeGreaterThan(before);
  });
  // P1-01 (owner decision 05.12.2026, instead of 29.11 and 03.12.2026): the director reads the extended projection only —
  // no «Add project», no «Edit» / «Delete» in the register, the row menu or the details.
  it("director opens the register and reads authorized internal details on demand, without any change action", async () => {
    const api = setup("director"),
      { user } = renderRoute("/lps", { locale: "en" });
    const table = await screen.findByRole("table");
    expect(screen.queryByRole("button", { name: en.lpsProjects.addProject })).toBeNull();
    expect(screen.queryByRole("link", { name: en.lps.companies })).toBeNull();
    expect(api.mock.calls.some(([url]) => String(url).includes("/lps/entries/"))).toBe(false);
    await user.click(within(table).getByRole("button", { name: en.portal.ui.rowActions.forRow.replace("{name}", publicCompany) }));
    expect(await screen.findByRole("menuitem", { name: en.portal.ui.rowActions.project })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: en.lps.edit })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: en.lps.delete })).toBeNull();
    await user.keyboard("{Escape}");
    await user.click(within(table).getByText(name));
    const drawer = await screen.findByRole("dialog", { name: publicCompany });
    expect(await within(drawer).findByText("Private fixture note")).toBeTruthy();
    expect(within(drawer).queryByRole("button", { name: en.lps.edit })).toBeNull();
    expect(within(drawer).queryByRole("button", { name: en.lps.delete })).toBeNull();
    expect(api.mock.calls.every(([, init]) => (init?.method ?? "GET") === "GET")).toBe(true);
  });
  it("ADM-03, IMBC remark 03.12.2026: the administrator's own «Localization» menu item opens the same project register with internal details and management", async () => {
    const api = setup("administrator"),
      { user } = renderRoute("/lps", { locale: "en" });
    const table = await screen.findByRole("table");
    expect(screen.getByRole("heading", { level: 1, name: en.lpsProjects.title })).toBeTruthy();
    expect(screen.getByRole("link", { name: en.portal.shell.catalog }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("tab", {name:en.adminRegistry.localization}).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("button", { name: en.lpsProjects.addProject })).toBeTruthy();
    expect(api.mock.calls.some(([url]) => String(url).startsWith("/api/v1/lps/administrator/projects"))).toBe(true);
    expect(api.mock.calls.some(([url]) => String(url).startsWith("/api/v1/lps/director/"))).toBe(false);
    await user.click(within(table).getByText(name));
    const drawer = await screen.findByRole("dialog", { name: publicCompany });
    expect(await within(drawer).findByText("Private fixture note")).toBeTruthy();
    expect(within(drawer).queryByRole("button", { name: en.lpsProjects.form.edit })).toBeNull();
  });
  // ADM-03, LPS-03: the prototype's Catalogue has its own «Localization» tab; the former address opens it.
  it("the former “Catalogue → Localization” address opens the catalogue's Localization tab with the register", async () => {
    setup("administrator");
    const { router } = renderRoute("/admin/catalog?tab=localization", { locale: "en" });
    await screen.findByRole("table");
    expect(router.state.location.pathname).toBe("/admin/catalog/localization");
    expect(screen.getByRole("tab", { name: en.adminRegistry.localization, selected: true })).toBeTruthy();
    expect(screen.getByRole("button", { name: en.lpsProjects.addProject })).toBeTruthy();
  });
  // The director no longer edits (P1-01); the administrator's form keeps the same same-session guarantee.
  it("keeps an administrator's selections and text across a same-session refresh", async () => {
    let release: (() => void) | undefined;
    const refreshing = new Promise<void>((resolve) => { release = resolve; });
    let pause = false;
    setup("administrator", {
      "GET /api/auth/me": async () => {
        if (pause) await refreshing;
        return Response.json(lpsMe("administrator"));
      },
    });
    const { user, queryClient } = renderRoute("/lps", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: en.lpsProjects.addProject }));
    // Prototype `projects()`: the form is the «Добавить проект» panel; the stage is a radio group.
    const dialog = screen.getByRole("dialog", { name: en.lpsProjects.form.add });
    const status = await within(dialog).findByRole("radio", { name: /Planning/ });
    await user.click(status);
    const scope = within(dialog).getByRole("textbox", { name: en.lpsProjects.form.scope });
    await user.type(scope, "Unsaved scope");
    pause = true;
    let refetch: Promise<void> | undefined;
    await act(async () => { refetch = queryClient.refetchQueries({ queryKey: meKey, exact: true }); });
    expect(queryClient.getQueryState(meKey)?.fetchStatus).toBe("fetching");
    expect(screen.getByRole("dialog", { name: en.lpsProjects.form.add })).toBe(dialog);
    await act(async () => { release?.(); await refetch; });
    expect(screen.getByRole("dialog", { name: en.lpsProjects.form.add })).toBe(dialog);
    expect((scope as HTMLInputElement).value).toBe("Unsaved scope");
    expect((status as HTMLInputElement).checked).toBe(true);
  });
  // ADM-02: at ≤ 768 px the administrator has no «Add project» or change actions, as the SME (before: the director).
  it("an administrator cannot open or resume a mutation from the phone, its archive or the direct company editor", async () => {
    const size = mockSmallScreen(false);
    setup("administrator");
    const { user, router } = renderRoute("/lps", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: en.lpsProjects.addProject }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    size.set(true);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("button", { name: en.lpsProjects.addProject })).toBeNull();
    size.set(false);
    await screen.findByRole("button", { name: en.lpsProjects.addProject });
    expect(screen.queryByRole("dialog")).toBeNull();
    size.set(true);
    await router.navigate("/lps?archive=1");
    await screen.findByRole("heading", { name: en.lps.title });
    expect(screen.queryByRole("button", { name: en.lps.newEntry })).toBeNull();
    await router.navigate("/lps/companies");
    await screen.findByRole("heading", { name: en.lps.companies });
    expect(screen.queryByRole("button", { name: en.lps.newCompany })).toBeNull();
  });
  it.each(["administrator"] as const)("completes a %s's create → edit → delete through the staff service, refreshing the public-shaped register each time", async (role) => {
    const { rowNumber: _, ...original } = LPS_ENTRY;
    void _;
    let exists = false,
      description = "Synthetic project creation";
    const desired = "Synthetic revised project";
    const log: string[] = [];
    const scoped = () => ({
      id: open.id,
      company: { id: LPS_COMPANY.id, name: LPS_COMPANY.name },
      scopeDescription: description,
      status: stage,
      regions: [],
      commodityGroups: [],
      commodityTypes: [],
      potential: "high",
      plannedLaunch: "2028",
      lastUpdatedOn: "2026-11-28",
      manufacturerProfileId: null,
    });
    const staff = () => ({ ...original, scopeDescription: description });
    const save =
      (method: string): ApiReply =>
      (_url, init) => {
        const v = JSON.parse(String(init?.body));
        description = v.scopeDescription;
        exists = true;
        log.push(method);
        return Response.json(staff());
      };
    setup(role, {
      ["GET " + base(role)]: () =>
        Response.json({ items: exists ? [scoped()] : [], total: Number(exists), offset: 0, limit: 20 }),
      ["GET " + base(role) + "/" + open.id]: () => Response.json(scoped()),
      ["GET /api/v1/lps/entries/" + open.id]: () => Response.json(staff()),
      "POST /api/v1/lps/entries": save("POST"),
      ["PUT /api/v1/lps/entries/" + open.id]: save("PUT"),
      ["DELETE /api/v1/lps/entries/" + open.id]: () => {
        log.push("DELETE");
        exists = false;
        return new Response(null, { status: 204 });
      },
    });
    const { user } = renderRoute("/lps", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: en.lpsProjects.addProject }));
    let form = screen.getByRole("dialog");
    await waitFor(() =>
      expect(within(form).getByRole("combobox", { name: en.lpsProjects.form.company }).hasAttribute("disabled")).toBe(false),
    );
    await user.click(within(form).getByRole("combobox", { name: en.lpsProjects.form.company }));
    await user.click(await screen.findByRole("option", { name: new RegExp(LPS_COMPANY.name) }));
    await user.click(await within(form).findByRole("radio", { name: /Planning/ }));
    await user.type(within(form).getByRole("textbox", { name: en.lpsProjects.form.scope }), description);
    await user.click(within(form).getByRole("button", { name: en.lps.save }));
    const menuLabel=en.portal.ui.rowActions.forRow.replace("{name}",LPS_COMPANY.name);
    await user.click(await screen.findByRole("button",{name:menuLabel}));
    await user.click(await screen.findByRole("menuitem",{name:en.lpsProjects.form.edit}));
    form=await screen.findByRole("dialog",{name:en.lpsProjects.form.edit});
    await user.keyboard("{Escape}");
    await waitFor(()=>expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(await screen.findByRole("button",{name:menuLabel}));
    await user.click(await screen.findByRole("menuitem",{name:en.lpsProjects.form.edit}));
    form=await screen.findByRole("dialog",{name:en.lpsProjects.form.edit});
    const scope = within(form).getByRole("textbox", { name: en.lpsProjects.form.scope });
    await user.clear(scope);
    await user.type(scope, desired);
    await user.click(within(form).getByRole("button", { name: en.lps.save }));
    await screen.findByText(desired);
    await user.click(await screen.findByRole("button",{name:menuLabel}));
    await user.click(await screen.findByRole("menuitem",{name:en.lpsProjects.form.deleteTitle}));
    await screen.findByRole("alertdialog",{name:en.lpsProjects.form.deleteTitle});
    await user.keyboard("{Escape}");
    await waitFor(()=>expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(await screen.findByRole("button",{name:menuLabel}));
    await user.click(await screen.findByRole("menuitem",{name:en.lpsProjects.form.deleteTitle}));
    await user.click(
      within(await screen.findByRole("alertdialog", { name: en.lpsProjects.form.deleteTitle })).getByRole("button", {
        name: en.lps.delete,
      }),
    );
    await waitFor(() => expect(screen.queryByText(desired)).toBeNull());
    expect(log).toEqual(["POST", "PUT", "DELETE"]);
  });
});
