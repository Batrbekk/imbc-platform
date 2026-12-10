import { LPS_SORT_COLUMNS, LPS_STAFF_ROLES, ROLES } from "@imbc/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LpsCompaniesPage } from "@/routes/app/lps-companies";
import { LpsPage } from "@/routes/app/lps";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import kk from "../messages/kk.json";
import { problem } from "./support/api";
import { LPS_COMPANY, LPS_ENTRY, lpsId, lpsList, lpsEntryDetailsForTest, stubLps } from "./support/lps";
import { renderRoute } from "./support/render";

const routes = [{ path: "/lps", Component: LpsPage }, { path: "/lps/companies", Component: LpsCompaniesPage }, { path: "/away", element: <p>Away</p> }];
const responses = (calls: ReturnType<typeof stubLps>, method: string, path: string) => calls.mock.calls.filter(([url, init]) => String(url).startsWith(`/api/v1/lps/${path}`) && (init?.method ?? "GET") === method);

describe("LPS producer-independent register", () => {
  it("QA-09: empty LPS forms identify each missing field and send no write", async () => {
    const calls = stubLps("expert"); const {user, router} = renderRoute("/lps",{routes,locale:"ru"});
    await user.click(await screen.findByRole("button",{name:ru.lps.newEntry}));
    let dialog = within(await screen.findByRole("dialog"));
    await user.click(dialog.getByRole("button",{name:ru.lps.save}));
    const company = await dialog.findByText(ru.lps.fieldErrors.company), scope = dialog.getByText(ru.lps.fieldErrors.scope);
    expect(dialog.getByRole("combobox",{name:ru.lpsProjects.form.company}).getAttribute("aria-describedby")).toBe(company.id);
    expect(dialog.getByRole("textbox",{name:ru.lpsProjects.form.scope}).getAttribute("aria-describedby")).toBe(scope.id);
    expect(dialog.queryByText(ru.lps.errors.validation)).toBeNull();
    expect(responses(calls,"POST","entries")).toHaveLength(0);
    await user.click(dialog.getByRole("button",{name:ru.lpsProjects.form.cancel}));
    await act(() => router.navigate("/lps/companies"));
    await user.click(await screen.findByRole("button",{name:ru.lps.newCompany}));
    dialog=within(await screen.findByRole("dialog")); await user.click(dialog.getByRole("button",{name:ru.lps.save}));
    const name=await dialog.findByText(ru.lps.companyNameMissing);
    expect(dialog.getByRole("textbox",{name:ru.lps.companyNameRequired}).getAttribute("aria-describedby")).toBe(name.id);
    expect(responses(calls,"POST","companies")).toHaveLength(0);
  });
  it.each([ ["ru", "Казахстан"], ["kk", "Қазақстан"] ] as const)("DES-20.5: blank country is a dash and a real country is localized in %s", async (locale, country) => {
    const items = [ { ...LPS_COMPANY, name:"A", countries:[] }, { ...LPS_COMPANY,id:lpsId(18), name:"B",countries:[] },
      { ...LPS_COMPANY,id:lpsId(19),name:"C",countries:[{...LPS_COMPANY.countries[0]!,id:lpsId(13),code:"KZ",names:{ru:"Казахстан",kk:"Қазақстан",en:"Kazakhstan"},retiredAt:null}]} ];
    stubLps("expert", {"GET /api/v1/lps/companies":{body:{items,total:3,offset:0,limit:20}}});
    renderRoute("/lps/companies",{routes,locale});
    const rows = within(await screen.findByRole("table")).getAllByRole("row").slice(1);
    expect(rows.map(row => within(row).getAllByRole("cell")[1]?.textContent)).toEqual(["—","—",country]);
  });
  it("returns to the first page of the filtered companies with the selected page size", async () => {
    const companies = Array.from({ length: 61 }, (_, i) => ({ ...LPS_COMPANY, id: lpsId(i + 100), name: `Company ${i + 1}` }));
    stubLps("expert", { "GET /api/v1/lps/companies": (url) => {
      const offset = Number(url.searchParams.get("offset")), limit = Number(url.searchParams.get("limit"));
      return Response.json({ total: companies.length, offset, limit, items: companies.slice(offset, offset + limit) });
    } });
    const { user, router } = renderRoute("/lps/companies?q=Company&offset=20", { routes, locale: "en" });
    await screen.findByText("Company 21");
    await user.click(screen.getByRole("button", { name: "20" }));
    await user.click(await screen.findByRole("option", { name: "10" }));
    await screen.findByText("Company 1");
    const query = new URLSearchParams(router.state.location.search);
    expect([query.get("offset"), query.get("limit"), query.get("q")]).toEqual([null, "10", "Company"]);
    expect(screen.getByText("1 / 7")).toBeTruthy();
    const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(10);
    expect(within(rows[9]).getByText("Company 10")).toBeTruthy();
  });
  it.each(["expert","administrator"] as const)("LPS-03: %s keeps the old file accessible; the replacement is sent only with the confirmed project", async role=>{
    const first={fileObjectId:lpsId(191),fileVersionId:lpsId(192),versionNumber:1,name:"saved.pdf",byteSize:80,mediaType:"application/pdf" as const};
    const entry=lpsEntryDetailsForTest(), route="/api/v1/lps/entries/"+entry.id;
    const captured: {name:string;input:Record<string,unknown>}[]=[];
    const calls=stubLps(role,{["GET "+route]:{body:{...entry,attachment:first}},["PUT "+route+"/with-attachment"]:(_url,init)=>{
      const body=init!.body as FormData;
      captured.push({name:(body.get("file") as File).name,input:JSON.parse(String(body.get("input"))) as Record<string,unknown>});
      return Response.json({...entry,attachment:{...first,fileVersionId:lpsId(193),name:"updated.pdf",versionNumber:2}});
    }});
    const {user}=renderRoute("/lps",{routes,locale:"en"});
    await user.click(await screen.findByRole("button",{name:en.lps.edit}));
    const dialog=within(await screen.findByRole("dialog"));
    expect((await dialog.findByRole("link",{name:"saved.pdf"})).getAttribute("href")).toBe("/api/v1/files/"+first.fileObjectId+"/content?version=1");
    expect(calls.mock.calls.some(([u])=>{const s=new URL(String(u),"http://localhost");return s.pathname===route&&s.searchParams.get("includeAttachment")==="1";})).toBe(true);
    const newFile=new File(["%PDF-1.7"],"updated.pdf",{type:"application/pdf"}), input=dialog.getByLabelText(en.lpsProjects.form.attachment);
    await user.upload(input,newFile);expect(captured).toEqual([]);
    await user.click(dialog.getByRole("button",{name:en.lpsProjects.form.removeSelection}));
    expect(dialog.getByRole("link",{name:"saved.pdf"})).toBeTruthy();expect(captured).toEqual([]);
    await user.upload(input,newFile);await user.click(dialog.getByRole("button",{name:en.lps.save}));
    await waitFor(()=>expect(captured).toHaveLength(1));
    expect(captured[0]).toMatchObject({name:"updated.pdf",input:{expectedVersionId:first.fileVersionId,expectedAccountId:lpsId(1),entry:{companyId:entry.company.id,scopeDescription:entry.scopeDescription}}});
  });
  it.each(ROLES)("%s receives only its permitted controls and denied roles issue no G request", async (role) => {
    const calls = stubLps(role);
    renderRoute("/lps", { routes, locale: "en" });
    if (["expert", "administrator", "director"].includes(role)) {
      expect(await screen.findByText(LPS_COMPANY.name)).toBeTruthy();
      // P1-01 (owner decision 05.12.2026): the director reads the register without change controls.
      expect(Boolean(screen.queryByRole("button", { name: en.lps.newEntry }))).toBe(["expert", "administrator"].includes(role));
      expect(Boolean(screen.queryByRole("button", { name: en.lps.edit }))).toBe(["expert", "administrator"].includes(role));
      expect(screen.queryByText(/NDA/)).toBeNull();
    } else {
      expect(await screen.findByText(en.lps.errors.forbidden)).toBeTruthy();
      expect(calls.mock.calls.filter(([url]) => String(url).includes("/v1/lps/")).length).toBe(0);
    }
  });
  it.each(["en", "ru", "kk"] as const)("all nineteen columns, eighteen sorts and aligned unknown contacts render in %s", async (locale) => {
    stubLps("expert");
    renderRoute("/lps", { routes, locale });
    const t = { en, ru, kk }[locale].lps;
    const table = await screen.findByRole("table");
    expect(within(table).getAllByRole("columnheader")).toHaveLength(20);
    for (const key of LPS_SORT_COLUMNS) expect(within(table).getByRole("button", { name: t.columns[key] })).toBeTruthy();
    expect(within(table).getAllByText("Demo region")).toHaveLength(2);
    expect(within(table).getByText("general@lps.local")).toBeTruthy();
    expect(within(table).getByText("+70000000002 ext. 001")).toBeTruthy();
    // P2-02: the stored «Q2 2028 / Q1 2029» is read out in the interface language.
    expect(within(table).getByText({ en: "Q2 2028 – Q1 2029", ru: "II кв. 2028 – I кв. 2029", kk: "2028 ж. II тоқсан – 2029 ж. I тоқсан" }[locale])).toBeTruthy();
    expect(within(table).getAllByRole("columnheader")[11].textContent).toBe(t.columns.newJobs);
    expect(document.body.textContent).not.toContain(lpsId(40));
    expect(document.body.textContent).not.toContain("MISSING_MESSAGE");
  });
  // P1-01: only the LPS editors (SME, administrator) save; the director has no editor (before: all three staff roles).
  it.each(LPS_STAFF_ROLES.filter(role => role !== "director").flatMap(role => (["en", "ru", "kk"] as const).map(locale => ({role,locale}))))("$role saves full staff business fields in $locale without replacing business date", async ({role,locale}) => {
    const t={en,ru,kk}[locale].lps, f={en,ru,kk}[locale].lpsProjects.form;
    let current={...LPS_ENTRY};
    const calls=stubLps(role,{
      "GET /api/v1/lps/entries":()=>new Response(JSON.stringify(lpsList([current])),{headers:{"content-type":"application/json"}}),
      [`PUT /api/v1/lps/entries/${LPS_ENTRY.id}`]:(_url,init)=>{
        const body=JSON.parse(String(init?.body));
        current={...current,scopeDescription:body.scopeDescription,investmentUsd:body.investmentUsd,newJobs:body.newJobs,
          comment:body.comment,plannedLaunch:body.plannedLaunch,lastUpdatedOn:body.lastUpdatedOn,contacts:body.contacts};
        const output={...current};delete(output as Partial<typeof output>).rowNumber;
        return new Response(JSON.stringify(output),{headers:{"content-type":"application/json"}});
      },
    });
    const {user}=renderRoute("/lps",{routes,locale});
    await user.click(await screen.findByRole("button",{name:t.edit}));
    const dialog=screen.getByRole("dialog");
    expect(within(dialog).getByRole("combobox",{name:f.company})).toBeTruthy();
    await user.click(within(dialog).getByRole("button",{name:f.more,expanded:false}));
    expect(within(dialog).getByRole("button",{name:t.addContact})).toBeTruthy();
    expect(within(dialog).getByRole("button",{name:t.addLocation})).toBeTruthy();
    const scope=within(dialog).getByRole("textbox",{name:f.scope});await user.clear(scope);await user.type(scope,`Staff revised ${role} ${locale}`);
    const money=within(dialog).getByRole("textbox",{name:t.columns.investmentUsd});await user.clear(money);await user.type(money,"9007199254740993.0001200");
    const launch=within(dialog).getByRole("textbox",{name:t.columns.plannedLaunch});await user.clear(launch);await user.type(launch,"Q4 2028 / Q1 2029");
    await user.click(within(dialog).getByRole("button",{name:t.save}));
    await waitFor(()=>expect(screen.queryByRole("dialog")).toBeNull());
    await screen.findAllByText(`Staff revised ${role} ${locale}`);
    const body=JSON.parse(String(responses(calls,"PUT","entries")[0][1]?.body));
    expect(body).toMatchObject({companyId:LPS_COMPANY.id,investmentUsd:"9007199254740993.0001200",newJobs:null,
      plannedLaunch:"Q4 2028 / Q1 2029",lastUpdatedOn:"2026-10-12",commodityTypeIds:[LPS_ENTRY.commodityTypes[0].id],
      locations:LPS_ENTRY.locations.map(row=>({id:row.id,city:row.city,regionId:row.region!.id})),contacts:LPS_ENTRY.contacts});
    expect(body).not.toHaveProperty("createdBy");expect(body).not.toHaveProperty("updatedAt");
  });
  it("operator pending compact-view boundary displays denial and never requests full staff facts",async()=>{
    const calls=stubLps("operator");renderRoute("/lps",{routes,locale:"en"});
    await screen.findByText(en.lps.errors.forbidden);
    expect(responses(calls,"GET","entries")).toHaveLength(0);expect(responses(calls,"GET","dashboard")).toHaveLength(0);
    expect(screen.queryByText(LPS_ENTRY.company.name)).toBeNull();expect(screen.queryByRole("button",{name:en.lps.newEntry})).toBeNull();
  });
  it("new LPS project requests eligible commodity choices and explains an empty result", async () => {
    const calls = stubLps("expert", {
      "GET /api/v1/dictionaries/commodity_type/choices": { body: { total: 0, page: 1, pageSize: 100, items: [] } },
    });
    const { user } = renderRoute("/lps", { routes, locale: "en" });
    await user.click(await screen.findByRole("button", { name: en.lps.newEntry }));
    const dialog = screen.getByRole("dialog");
    // Prototype `projects()`: «Товарный вид» is a searchable list; an empty eligible list says so when opened.
    await user.click(within(dialog).getByRole("combobox", { name: en.lpsProjects.form.productType }));
    await screen.findByText(en.lpsProjects.form.noMatches);
    expect(calls.mock.calls.some(([url]) => {
      const query = new URL(String(url), "http://localhost");
      return query.pathname === "/api/v1/dictionaries/commodity_type/choices" && query.searchParams.get("scope") === "lps";
    })).toBe(true);
  });
  it("a dashboard Unknown drilldown retains repeated type/city filters and resets only paging", async () => {
    const calls = stubLps("director");
    const { user, router } = renderRoute(`/lps?view=dashboard&offset=100&commodityTypeIds=${lpsId(23)}&commodityTypeIds=${lpsId(28)}&cities=Demo+city&cities=Other+demo+city`, { routes, locale: "en" });
    const buttons = await screen.findAllByRole("button", { name: "Show entries: Unknown (1)" });
    await user.click(buttons[0]);
    await screen.findByRole("table");
    const url = new URLSearchParams(router.state.location.search);
    expect(url.get("view")).toBe("table");
    expect(url.getAll("regionIds")).toEqual(["unknown"]);
    expect(url.getAll("commodityTypeIds")).toEqual([lpsId(23), lpsId(28)]);
    expect(url.getAll("cities")).toEqual(["Demo city", "Other demo city"]);
    expect(url.has("offset")).toBe(false);
    const sent = new URL(String(responses(calls, "GET", "entries").at(-1)![0]), "http://localhost");
    expect(sent.searchParams.getAll("commodityTypeIds")).toEqual(url.getAll("commodityTypeIds"));
  });
  it("invalid copied ranges do not send a business request and can be cleared", async () => {
    const calls = stubLps("expert");
    const { user } = renderRoute("/lps?lastUpdatedFrom=2026-12-31&lastUpdatedTo=2026-01-01", { routes, locale: "en" });
    await screen.findByText(en.lps.invalidFilters);
    expect(responses(calls, "GET", "entries")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: en.lps.clearFilters }));
    await screen.findByRole("table");
  });
  it("failed entry save keeps exact draft and grouped methods, then retry publishes current saved values", async () => {
    let writes = 0, saved = { ...LPS_ENTRY };
    const calls = stubLps("expert", {
      "GET /api/v1/lps/entries": () => new Response(JSON.stringify(lpsList([saved])), { headers: { "content-type": "application/json" } }),
      [`PUT /api/v1/lps/entries/${LPS_ENTRY.id}`]: (_url, init) => {
        writes++;
        if (writes === 1) return new Response(JSON.stringify({ code: "lps_reference", title: "unsafe raw server message", status: 409 }), { status: 409 });
        const input = JSON.parse(String(init?.body)); saved = { ...saved, scopeDescription: input.scopeDescription, investmentUsd: input.investmentUsd, contacts: input.contacts };
        const entry = { ...saved }; delete (entry as Partial<typeof entry>).rowNumber;
        return new Response(JSON.stringify(entry), { headers: { "content-type": "application/json" } });
      },
    });
    const { user } = renderRoute("/lps", { routes, locale: "en" });
    await user.click(await screen.findByRole("button", { name: en.lps.edit }));
    const dialog = screen.getByRole("dialog"), scope = within(dialog).getByRole("textbox", { name: en.lpsProjects.form.scope });
    await user.clear(scope); await user.type(scope, "Demo updated scope");
    const more = within(dialog).getByRole("button", { name: en.lpsProjects.form.more });
    await user.click(more);
    const phone = within(dialog).getAllByRole("textbox", {name: en.lps.phoneNumber.replace("{number}", "1")})[0]!;
    await user.clear(phone); await user.paste("+44 20 7946 0958");
    expect((phone as HTMLInputElement).value).toBe("+7"); expect(phone.getAttribute("aria-invalid")).toBe("true");
    await user.click(more);
    await user.click(within(dialog).getByRole("button", { name: en.lps.save }));
    expect(writes).toBe(0);
    await waitFor(() => expect(more.getAttribute("aria-expanded")).toBe("true"));
    await user.clear(phone); await user.paste("+77012345678");
    const ext = within(dialog).getAllByLabelText(en.lps.phoneExtension)[0]!;
    await user.type(ext, "007");

    expect(within(dialog).getByRole("textbox", { name: en.lps.columns.investmentUsd }).getAttribute("value")).toBe("9007199254740993.12500");
    await user.click(within(dialog).getByRole("button", { name: en.lps.save }));
    await screen.findByText(en.lps.errors.reference);
    expect(scope).toHaveProperty("value", "Demo updated scope");
    expect(document.body.textContent).not.toContain("unsafe raw server message");
    await user.click(within(dialog).getByRole("button", { name: en.lps.save }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await screen.findAllByText("Demo updated scope");
    const body = JSON.parse(String(responses(calls, "PUT", "entries")[1][1]?.body));
    expect(body.contacts[0].phones).toEqual(["+77012345678 ext. 007"]);
    expect(body.contacts[1]).toMatchObject({ fullName: null, emails: ["general@lps.local"], phones: ["+70000000002 ext. 001"] });
    expect(body.investmentUsd).toBe("9007199254740993.12500");
    expect(body.newJobs).toBeNull();
    expect(body.lastUpdatedOn).toBe("2026-10-12");
  });
  it("cancel keeps dirty edits; confirmed close clears the latch for a fresh editor", async () => {
    const calls = stubLps("expert"), { user } = renderRoute("/lps", { routes, locale: "en" });
    await user.click(await screen.findByRole("button", { name: en.lps.edit }));
    await user.type(screen.getByRole("textbox", { name: en.lpsProjects.form.scope }), " changed");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: en.lpsProjects.form.cancel }));
    await user.click(screen.getByRole("button", { name: en.portal.ui.keepEditing }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("textbox", { name: en.lpsProjects.form.scope })).toHaveProperty("value", "Demo equipment manufacture changed");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: en.lpsProjects.form.cancel }));
    await user.click(screen.getByRole("button", { name: en.portal.ui.discardChanges }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(screen.getByRole("button", { name: en.lps.edit }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("textbox", { name: en.lpsProjects.form.scope })).toHaveProperty("value", LPS_ENTRY.scopeDescription);
    expect(responses(calls, "PUT", "entries")).toHaveLength(0);
  });
  it("navigation while save is in flight cannot discard a write whose outcome is unknown", async () => {
    let complete!: (response: Response) => void;
    stubLps("expert", { [`PUT /api/v1/lps/entries/${LPS_ENTRY.id}`]: () => new Promise((resolve) => { complete = resolve; }) });
    const { user, router } = renderRoute("/lps", { routes, locale: "en" });
    await user.click(await screen.findByRole("button", { name: en.lps.edit }));
    await user.type(screen.getByRole("textbox", { name: en.lpsProjects.form.scope }), " changed");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: en.lps.save }));
    await act(async () => { void router.navigate("/away"); });
    expect(await screen.findByText(en.lps.savingDescription)).toBeTruthy();
    expect(screen.queryByRole("button", { name: en.lps.discard })).toBeNull();
    expect(router.state.location.pathname).toBe("/lps");
    await user.click(screen.getByRole("button", { name: en.lps.keepEditing }));
    const entry = { ...LPS_ENTRY }; delete (entry as Partial<typeof entry>).rowNumber;
    await act(async () => complete(new Response(JSON.stringify(entry), { headers: { "content-type": "application/json" } })));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await act(async () => { await router.navigate("/away"); });
    expect(router.state.location.pathname).toBe("/away");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
  it("company deletion conflict is explicit and keeps the confirmation open", async () => {
    stubLps("expert", { [`DELETE /api/v1/lps/companies/${LPS_COMPANY.id}`]: problem(409, "lps_company_in_use") });
    const { user } = renderRoute("/lps/companies", { routes, locale: "en" });
    await user.click(await screen.findByRole("button", {name:/^Actions for /}));
    await user.click(await screen.findByRole("menuitem", { name: en.lps.delete }));
    // Prototype `sme-project-delete`: the confirmation is an alert panel.
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: en.lps.delete }));
    await screen.findByText(en.lps.errors.companyInUse);
    expect(screen.getByRole("alertdialog")).toBeTruthy();
  });
  it("links only a selected published profile found by name or BIN, with no UUID field", async () => {
    const profile = {id:lpsId(94),name:"Fixture pump manufacturer",bin:"000000000000"};
    const calls = stubLps("expert",{"GET /api/v1/lps/manufacturer-profiles":{body:{items:[profile]}},
      [`PUT /api/v1/lps/entries/${LPS_ENTRY.id}`]:{body:{...LPS_ENTRY,manufacturerProfileId:profile.id}}});
    const {user}=renderRoute("/lps",{routes,locale:"en"});await user.click(await screen.findByRole("button",{name:en.lps.edit}));
    const dialog=await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button",{name:en.lpsProjects.form.more}));
    const search=within(dialog).getByRole("searchbox",{name:"Search manufacturers by name or BIN"});
    await user.type(search,"pump");await user.click(await within(dialog).findByRole("button",{name:/Fixture pump manufacturer/}));
    expect(within(dialog).queryByDisplayValue(profile.id)).toBeNull();
    await user.click(within(dialog).getByRole("button",{name:en.lps.save}));
    await waitFor(()=>expect(JSON.parse(String(responses(calls,"PUT","entries")[0]?.[1]?.body??"{}")).manufacturerProfileId).toBe(profile.id));
  });
  it("administrators may change the company and its profile link like the other staff editors (delta v1.4, owner decision 30.11.2026)",async()=>{
    const entry={...LPS_ENTRY,manufacturerProfileId:lpsId(94)};
    stubLps("administrator",{"GET /api/v1/lps/entries":{body:lpsList([entry])},[`GET /api/v1/lps/entries/${entry.id}`]:{body:entry},"GET /api/v1/lps/manufacturer-profiles":{body:{items:[]}}});
    const {user}=renderRoute("/lps",{routes,locale:"en"});await user.click(await screen.findByRole("button",{name:en.lps.edit}));
    const dialog=await screen.findByRole("dialog");
    expect(within(dialog).queryByText("Only an SME or the general director can change the project company or its manufacturer profile link.")).toBeNull();
    expect(within(dialog).getByRole("radio",{name:en.lpsProjects.form.outside})).toHaveProperty("disabled",false);
  });
  it("a new entry reuses the chosen company, uses the LPS default and preserves unknown values", async () => {
    const calls = stubLps("expert", { "POST /api/v1/lps/entries": (_url, init) => {
      const input = JSON.parse(String(init?.body));
      const entry = { ...LPS_ENTRY, ...input, sourceType: LPS_ENTRY.sourceType, company: LPS_COMPANY, status: LPS_ENTRY.status };
      delete entry.rowNumber; delete entry.companyId; delete entry.statusId; delete entry.sourceTypeId; delete entry.commodityTypeIds;
      return new Response(JSON.stringify(entry), { headers: { "content-type": "application/json" } });
    } });
    const { user } = renderRoute("/lps", { routes, locale: "en" });
    await user.click(await screen.findByRole("button", { name: en.lps.newEntry }));
    const dialog = screen.getByRole("dialog");
    await waitFor(() => expect(within(dialog).getByRole("combobox", { name: en.lpsProjects.form.company }).hasAttribute("disabled")).toBe(false));
    await user.click(within(dialog).getByRole("combobox", { name: en.lpsProjects.form.company }));
    await user.click(await screen.findByRole("option", { name: /Demo LPS company/ }));
    await user.click(await within(dialog).findByRole("radio", { name: /Planning/ }));
    await user.type(within(dialog).getByRole("textbox", { name: en.lpsProjects.form.scope }), "Demo second entry");
    await user.click(within(dialog).getByRole("button", { name: en.lps.save }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const input = JSON.parse(String(responses(calls, "POST", "entries")[0][1]?.body));
    expect(input).toMatchObject({ companyId: LPS_COMPANY.id, scopeDescription: "Demo second entry", investmentUsd: null, newJobs: null, plannedLaunch: null, lastUpdatedOn: null });
    expect(input).not.toHaveProperty("sourceTypeId");
    expect(responses(calls, "POST", "companies")).toHaveLength(0);
  });
  it("company create and rename update the list immediately without silently merging an existing name", async () => {
    let company = { ...LPS_COMPANY };
    const createdId = lpsId(12);
    const calls = stubLps("expert", {
      "GET /api/v1/lps/companies": () => new Response(JSON.stringify({ total: 1, offset: 0, limit: 50, items: [company] }), { headers: { "content-type": "application/json" } }),
      "POST /api/v1/lps/companies": (_url, init) => { const input = JSON.parse(String(init?.body)); company = { ...company, id: createdId, name: input.name, countries: [] }; return new Response(JSON.stringify(company), { headers: { "content-type": "application/json" } }); },
      [`PUT /api/v1/lps/companies/${createdId}`]: (_url, init) => { company = { ...company, name: JSON.parse(String(init?.body)).name }; return new Response(JSON.stringify(company), { headers: { "content-type": "application/json" } }); },
    });
    const { user } = renderRoute("/lps/companies", { routes, locale: "en" });
    await user.click(await screen.findByRole("button", { name: en.lps.newCompany }));
    await user.type(screen.getByRole("textbox", { name: en.lps.companyNameRequired }), LPS_COMPANY.name);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: en.lps.save }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(JSON.parse(String(responses(calls, "POST", "companies")[0][1]?.body))).toEqual({ name: LPS_COMPANY.name, countryIds: [] });
    await user.click(await screen.findByRole("button", {name:/^Actions for /}));
    await user.click(screen.getByRole("menuitem", { name: en.lps.edit }));
    await user.type(screen.getByRole("textbox", { name: en.lps.companyNameRequired }), " renamed");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: en.lps.save }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText(`${LPS_COMPANY.name} renamed`)).toBeTruthy();
    expect(responses(calls, "PUT", "companies")[0][0]).toBe(`/api/v1/lps/companies/${createdId}`);
    await user.click(screen.getByRole("link", { name: en.lps.title }));
    expect(await screen.findByRole("heading", { name: en.lps.title })).toBeTruthy();
    expect(screen.queryByText(en.lps.savingDescription)).toBeNull();
  });
  it("saves an outside company and its project in a single request; changing mode keeps the draft", async () => {
    const calls=stubLps("expert", { "POST /api/v1/lps/entries": {body:LPS_ENTRY} });
    const {user}=renderRoute("/lps",{routes,locale:"en"});
    await user.click(await screen.findByRole("button",{name:en.lps.newEntry}));
    const form=en.lpsProjects.form;
    await user.type(screen.getByRole("textbox",{name:form.scope}),"Demo draft preserved");
    await user.click(screen.getByRole("radio",{name:form.outside}));
    await user.type(screen.getByRole("textbox",{name:form.companyName}),"Demo outside company");
    await user.click(await screen.findByRole("radio",{name:/Planning/}));
    await user.click(screen.getByRole("radio",{name:form.pick}));
    await user.click(screen.getByRole("radio",{name:form.outside}));
    expect(screen.getByRole("textbox",{name:form.scope})).toHaveProperty("value","Demo draft preserved");
    await user.click(within(screen.getByRole("dialog")).getByRole("button",{name:en.lps.save}));
    await waitFor(()=>expect(responses(calls,"POST","entries")).toHaveLength(1));
    const payload=JSON.parse(String(responses(calls,"POST","entries")[0][1]?.body));
    expect(payload).toMatchObject({outsideCompanyName:"Demo outside company",scopeDescription:"Demo draft preserved"});
    expect(payload).not.toHaveProperty("companyId");
    expect(responses(calls,"POST","companies")).toHaveLength(0);
  });
  it("table paging, sort and Back retain the same repeated filters; errors have a separate retry", async () => {
    let requests = 0;
    const calls = stubLps("expert", { "GET /api/v1/lps/entries": (url) => {
      requests++;
      if (requests === 1) return new Response(JSON.stringify({ code: "busy", title: "busy", status: 409 }), { status: 409 });
      return new Response(JSON.stringify(lpsList([LPS_ENTRY], 120, Number(url.searchParams.get("offset") ?? 0))), { headers: { "content-type": "application/json" } });
    } });
    const { user, router } = renderRoute(`/lps?cities=Demo+city&cities=Other+demo+city&countryIds=unknown`, { routes, locale: "en" });
    await screen.findByText(en.lps.errors.busy);
    await user.click(screen.getByRole("button", { name: en.lps.retry }));
    const table = await screen.findByRole("table");
    await user.click(within(table).getByRole("button", { name: en.lps.columns.investmentUsd }));
    await waitFor(() => expect(new URLSearchParams(router.state.location.search).get("sort")).toBe("investmentUsd"));
    const next = screen.getAllByRole("button", { name: en.lps.next }).at(-1)!;
    await user.click(next);
    await waitFor(() => expect(new URLSearchParams(router.state.location.search).get("offset")).toBe("50"));
    await act(async () => { await router.navigate(-1); });
    const restored = new URLSearchParams(router.state.location.search);
    expect(restored.getAll("cities")).toEqual(["Demo city", "Other demo city"]);
    expect(restored.getAll("countryIds")).toEqual(["unknown"]);
    expect(restored.get("sort")).toBe("investmentUsd");
    expect(restored.has("offset")).toBe(false);
    expect(responses(calls, "GET", "entries").length).toBeGreaterThanOrEqual(4);
  });
});
