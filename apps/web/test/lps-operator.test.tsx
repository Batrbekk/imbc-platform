import { StrictMode,useEffect } from 'react';
import { LPS_OPERATOR_SORT_COLUMNS,ROLES,type Role } from '@imbc/contracts';
import { useQueryClient,focusManager } from '@tanstack/react-query';
import { act,render,screen,waitFor,within } from '@testing-library/react';
import { describe,expect,it,vi } from 'vitest';
import { api } from '@/lib/api';
import { meKey } from '@/lib/session';
import { OperatorLpsPage } from '@/routes/app/lps-operator';
import en from '../messages/en.json';
import ru from '../messages/ru.json';
import kk from '../messages/kk.json';
import { stubApi,type ApiReply } from './support/api';
import { createMemoryRouter,Link,Outlet,RouterProvider } from 'react-router';
import { useMe } from '@/lib/session';
import { mockSmallScreen } from './support/media';
import { renderRoute } from './support/render';
import { Providers } from '@/components/app/providers';
import { createQueryClient } from '@/lib/query-client';
import { routes as applicationRoutes } from '@/router';
const id='00000000-0000-4000-8000-000000000001',r='00000000-0000-4000-8000-000000000002';
const ref={id:r,code:'A',names:{en:'Group Alpha',ru:'Группа Альфа',kk:'Альфа тобы'}};
const row={id,company:{id:r,name:'Fixture permitted company'},scopeDescription:'Full permitted product description\n'+ 'Long scope text. '.repeat(35),status:{...ref,code:'planning'},commodityGroups:[ref],regions:[],plannedLaunch:'Q4 2027 / Q1 2028',lastUpdatedOn:'2026-11-01'};
const list={items:[row],total:1,offset:0,limit:50},dashboard={totalEntries:1,totalCompanies:1,statuses:[{reference:row.status,count:1}],commodityGroups:[{reference:ref,count:1}],regions:[{reference:null,count:1}]};
const project={...row,potential:'high',manufacturerProfileId:null,commodityTypes:[ref]};
const projectEndpoints={
 'GET /api/v1/lps/operator/projects':{body:{...list,items:[project]}},
 'GET /api/v1/lps/operator/projects/overview':{body:{...dashboard,commodityTypes:[{reference:ref,count:1}],potentialByStatus:[{statusId:row.status.id,potential:'high',count:1}]}},
 [`GET /api/v1/lps/operator/projects/${id}`]:{body:project},
};
const me=(role:Role='operator',patch={})=>({user:{id,email:'fixture@lps.local',fullName:null,role,organizationId:r,organizationType:role==='operator'?'operator':role==='manufacturer'?'manufacturer':role==='observer'?'observer':'imbc',locale:'en',...patch},gates:{mfa:true,responsibility:true},homePath:role==='operator'?'/dashboard':'/catalog'});
const routes=[{path:'/lps/operator',Component:OperatorLpsPage}];
const stub=(role:Role='operator',extra:Record<string,ApiReply>={})=>stubApi({'GET /api/auth/me':{body:me(role)},'GET /api/v1/lps/operator/entries':{body:list},'GET /api/v1/lps/operator/dashboard':{body:dashboard},[`GET /api/v1/lps/operator/entries/${id}`]:{body:row},...extra});
describe('Human-approved LPS7 operator route',()=>{
  it('actual StrictMode root cold-load recovers the cancelled first auth read with signal-aware transport',async()=>{
    let aborts=0;const calls=stubApi({
      'GET /api/auth/me':(_url,init)=>new Promise<Response>((resolve,reject)=>{
        expect(init?.signal).toBeTruthy();const timer=setTimeout(()=>resolve(Response.json(me())),30);
        const abort=()=>{aborts++;clearTimeout(timer);reject(new DOMException('Cancelled transport','AbortError'));};
        if(init!.signal!.aborted)abort();else init!.signal!.addEventListener('abort',abort,{once:true});
      }),
      ...projectEndpoints,
    });
    const client=createQueryClient();client.setDefaultOptions({queries:{retry:false}});const router=createMemoryRouter(applicationRoutes,{initialEntries:['/lps/operator']});
    try{
      render(<StrictMode><Providers initialLocale='en' initialMessages={en} queryClient={client}><RouterProvider router={router}/></Providers></StrictMode>);
      await screen.findByRole('table');expect(aborts).toBeGreaterThan(0);expect(calls.mock.calls.filter(([url])=>String(url)==='/api/auth/me').length).toBeGreaterThan(1);
      expect(client.getQueryState(meKey)?.status).toBe('success');expect(client.getQueryData(meKey)).toEqual(me());expect(screen.queryByText(en.lpsOperator.forbidden)).toBeNull();
    }finally{router.dispose();client.clear();}
  });
  it('changing the URL filter cancels the old pending G transport and renders only the new filtered response',async()=>{
    let releaseOld:(()=>void)|undefined,oldSignal:AbortSignal|undefined,oldAborted=false;
    stub('operator',{'GET /api/v1/lps/operator/entries':(url,init)=>{
      if(url.searchParams.get('q')==='Old')return new Promise<Response>((resolve,reject)=>{
        oldSignal=init?.signal??undefined;releaseOld=()=>resolve(Response.json({...list,items:[{...row,company:{...row.company,name:'Old permitted response'}}]}));
        init?.signal?.addEventListener('abort',()=>{oldAborted=true;reject(new DOMException('Cancelled transport','AbortError'));},{once:true});
      });
      return Response.json({...list,items:[{...row,company:{...row.company,name:'New permitted response'}}]});
    }});
    const {router}=renderRoute('/lps/operator?q=Old',{routes,locale:'en'});await waitFor(()=>expect(releaseOld).toBeDefined());
    await act(async()=>{await router.navigate('/lps/operator?q=New');});await screen.findByText('New permitted response');
    expect(oldSignal).toBeDefined();expect(oldAborted).toBe(true);await act(async()=>releaseOld!());
    expect(screen.queryByText('Old permitted response')).toBeNull();expect(screen.queryByText(en.lpsOperator.unexpected)).toBeNull();expect(new URLSearchParams(router.state.location.search).get('q')).toBe('New');
  });

  it.each(['en','ru','kk'] as const)('renders only seven fields and accessible readonly exact details in %s',async locale=>{
    const calls=stub(),{user,router}=renderRoute('/lps/operator?q=Fixture&statusIds='+r,{routes,locale}),t={en,ru,kk}[locale].lpsOperator;
    const table=await screen.findByRole('table');expect(within(table).getAllByRole('columnheader')).toHaveLength(8);
    for(const column of LPS_OPERATOR_SORT_COLUMNS)expect(within(table).getByRole('button',{name:t.columns[column]})).toBeTruthy();
    const trigger=within(table).getByRole('button',{name:t.openDetails.replace('{company}',row.company.name)});trigger.focus();await user.keyboard('{Enter}');
    const dialog=await screen.findByRole('dialog',{name:t.details});const full=await within(dialog).findByText(/Full permitted product description/);expect(full.textContent).toBe(row.scopeDescription);
    expect(within(dialog).getByText(row.plannedLaunch)).toBeTruthy();expect(within(dialog).queryAllByRole('textbox')).toHaveLength(0);expect(within(dialog).queryByRole('button',{name:/Save|Сохранить|Сақтау/})).toBeNull();
    for(const key of ['contacts','countries','investmentUsd','cities','commodityTypes','sourceType','rowNumber','createdAt','updatedAt'])expect(dialog.textContent).not.toContain(key);
    const oldQuery=router.state.location.search;await user.keyboard('{Escape}');await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());expect(router.state.location.search).toBe(oldQuery);await waitFor(()=>expect(document.activeElement).toBe(trigger));
    expect(calls.mock.calls.every(([,init])=>!init?.method||init.method==='GET')).toBe(true);expect(calls.mock.calls.some(([url])=>String(url).includes('/dictionaries')||String(url).includes('/v1/lps/companies'))).toBe(false);
  });
  it.each(ROLES.filter(role=>role!=='operator'))('%s never queries the compact or staff register',async role=>{
    const calls=stub(role);renderRoute('/lps/operator',{routes,locale:'en'});await screen.findByText(en.lpsOperator.forbidden);expect(calls.mock.calls.filter(([url])=>String(url).includes('/v1/lps'))).toHaveLength(0);
  });
  it('normal AppShell navigation opens the independent compact route, preserving existing staff routes',async()=>{
    const calls=stub('operator',projectEndpoints);renderRoute('/lps/operator',{locale:'en'});await screen.findByRole('table');const link=screen.getByRole('link',{name:en.portal.shell.localization});expect(link.getAttribute('href')).toBe('/lps/operator');expect(calls.mock.calls.some(([url])=>/^\/api\/v1\/lps\/(entries|companies|dashboard)/.test(String(url)))).toBe(false);
  });
  it('the actual OP-04 route drills down to a stage and rating, without disclosing an unlinked profile',async()=>{
    const calls=stub('operator',projectEndpoints),{user,router}=renderRoute('/lps/operator?q=Fixture',{locale:'en'});
    await screen.findByRole('heading',{name:en.lpsProjects.title});
    // P2-02: a known stage code is named by the glossary, not by the stored dictionary name.
    await user.click(await screen.findByRole('button',{name:'Planning, High, 1'}));
    const params=new URLSearchParams(router.state.location.search);
    expect(params.get('q')).toBe('Fixture');expect(params.getAll('statusIds')).toEqual([r]);expect(params.getAll('potentials')).toEqual(['high']);
    const table=await screen.findByRole('table');
    await user.click(within(table).getByRole('button',{name:en.lpsOperator.openDetails.replace('{company}',row.company.name)}));
    const sheet=await screen.findByRole('dialog',{name:row.company.name});
    const description=document.getElementById(sheet.getAttribute('aria-describedby')!);
    expect(description?.textContent).toBe(en.lpsProjects.noProfile);
    expect(description?.closest('header')).toBe(within(sheet).getByRole('heading',{name:row.company.name}).closest('header'));
    expect(within(sheet).queryByRole('link')).toBeNull();
    expect(calls.mock.calls.some(([url])=>String(url).includes('potentials=high'))).toBe(true);
  });
  it.each([{locale:'ru',i18n:ru},{locale:'kk',i18n:kk}] as const)('OP-04 localizes undecided launches on rows and in details ($locale)',async({locale,i18n})=>{
    const undecided={...project,plannedLaunch:'TBD'};
    stub('operator',{...projectEndpoints,'GET /api/v1/lps/operator/projects':{body:{...list,items:[undecided]}},[`GET /api/v1/lps/operator/projects/${id}`]:{body:undecided}});
    const {user}=renderRoute('/lps/operator',{locale});
    const table=await screen.findByRole('table');
    expect(within(table).getByText(i18n.lps.tbd)).toBeTruthy();
    await user.click(within(table).getByRole('button',{name:i18n.lpsOperator.openDetails.replace('{company}',row.company.name)}));
    const detail=await screen.findByRole('dialog',{name:row.company.name});
    expect(within(detail).getByText(i18n.lps.tbd)).toBeTruthy();
    // P2-02: the localized «TBD» is shown whole in the table — the cell wraps instead of cutting it with «…».
    expect(within(table).getByText(i18n.lps.tbd).closest('td')?.className).not.toContain('whitespace-nowrap');
  });
  // OBS-01 (owner decision 05.12.2026, instead of the server sums of 30.11.2026): the approved static «$59M+» and «350+»
  // are the same on a full, a one-project and an empty selection, and no sum is read from the server.
  it.each([['full',3],['one',1],['empty',0]] as const)("shows the static portfolio tiles «$59M+» and «350+» on a %s selection",async(_name,total)=>{
    stub("operator",{...projectEndpoints,"GET /api/v1/lps/operator/projects":{body:{...list,items:total?[project]:[],total}}});
    renderRoute("/lps/operator?q=Fixture",{locale:"en"});
    await screen.findByText(en.lpsProjects.total);
    await waitFor(()=>expect(document.querySelector('[data-op04-metric="investmentUsd"] [data-op04-metric-value]')?.textContent).toBe("$59M+"));
    expect(document.querySelector('[data-op04-metric="newJobs"] [data-op04-metric-value]')?.textContent).toBe("350+");
    expect(document.querySelector('[data-op04-metric="investmentUsd"]')?.textContent).toContain(en.lpsProjects.investment);
    expect(document.querySelector('[data-op04-metric="newJobs"]')?.textContent).toContain(en.lpsProjects.jobs);
    expect(document.querySelector("#op04-kpi-strip")?.getAttribute("data-kpi-tiles")).toBe("7");
  });
  it("opens a project from the scope cell in the prototype detail panel and restores focus on Escape",async()=>{
    const calls=stub("operator",projectEndpoints);const {user}=renderRoute("/lps/operator",{locale:"en"});
    const table=await screen.findByRole("table");
    await user.click(within(table).getByText(/Full permitted product description/));
    const panel=await screen.findByRole("dialog",{name:row.company.name});
    expect(panel.getAttribute("data-panel-kind")).toBe("lps-detail");
    // P0-01 (owner decision 05.12.2026, instead of 30.11.2026): only the open projection — no record fields, no source
    // workbook; the «Attachments» block names no file and no request for one is issued.
    expect(within(panel).getByRole("heading",{name:"Attachments"})).toBeTruthy();
    expect(within(panel).getByText(en.lpsProjects.emptyAttachments)).toBeTruthy();
    expect(within(panel).getByText("Production site").nextElementSibling?.textContent).toBe(en.lpsProjects.siteUnavailable);
    expect(panel.textContent).not.toMatch(/xlsx|Sheet .*row|Fixture contact|@fixture\.local|\+7701/i);
    expect(calls.mock.calls.some(([url])=>String(url).includes('source-evidence'))).toBe(false);
    expect(within(panel).getByText("01.11.2026")).toBeTruthy();
    expect(table.querySelector('th [data-op04-sort="updated"]')?.textContent).toBe("Updated");
    await user.keyboard("{Escape}");await waitFor(()=>expect(screen.queryByRole("dialog")).toBeNull());
  });
  it("opens the exact project linked by an operator news article",async()=>{
    const calls=stub("operator",projectEndpoints);renderRoute("/lps/operator#project="+project.id,{locale:"en"});
    const panel=await screen.findByRole("dialog",{name:row.company.name});expect(within(panel).getByText("01.11.2026")).toBeTruthy();
    expect(calls.mock.calls.some(([url])=>String(url).includes("/projects/"+project.id+"?"))).toBe(true);
  });
  it("keeps the accessible profile action in the project menu for a visible linked manufacturer",async()=>{
    stub("operator",{...projectEndpoints,"GET /api/v1/lps/operator/projects":{body:{...list,items:[{...project,manufacturerProfileId:id}]}}});
    const {user,router}=renderRoute("/lps/operator",{locale:"en"});const table=await screen.findByRole("table");
    await user.click(within(table).getByRole("button",{name:en.portal.ui.rowActions.forRow.replace("{name}",row.company.name)}));
    await user.click(await screen.findByRole("menuitem",{name:en.portal.ui.rowActions.companyProfile}));
    await waitFor(()=>expect(router.state.location.pathname).toBe("/companies/"+id));
  });
  it("shows the project match count in the heading and total tile while searching", async () => {
    stub("operator", { ...projectEndpoints,
      "GET /api/v1/lps/operator/projects": { body: { ...list, items: [project], total: 1 } },
      "GET /api/v1/lps/operator/projects/overview": {
        body: { ...projectEndpoints["GET /api/v1/lps/operator/projects/overview"].body, totalEntries: 12 },
      },
    });
    renderRoute("/lps/operator?q=Fixture", { locale: "en" });
    const total = (await screen.findByText(en.lpsProjects.total)).closest("button");
    expect(total?.querySelector(".kpi-number")?.textContent).toBe("1");
    expect(document.querySelector("#op04-project-count")?.textContent).toMatch(/1/);
    expect(document.querySelector("#op04-project-count")?.textContent).not.toMatch(/12/);
  });
  it("can reset a filtered empty project portfolio from its empty state",async()=>{
    stub("operator",{...projectEndpoints,"GET /api/v1/lps/operator/projects":{body:{...list,items:[],total:0}}});
    const {user,router}=renderRoute("/lps/operator?q=Nothing",{locale:"en"});
    await user.click(await screen.findByRole("button",{name:en.portal.ui.resetFilters}));
    await waitFor(()=>expect(router.state.location.search).toBe(""));
  });
  it("one toolbar row: sort and view next to the filters; one «Reset» returns filters and a non-default sort, keeps the view",async()=>{
    mockSmallScreen(false);
    stub("operator",projectEndpoints);
    const {user,router}=renderRoute(`/lps/operator?view=cards&regionIds=${r}&sort=regions&direction=desc`,{locale:"en"});
    await screen.findByRole("heading",{name:en.lpsProjects.title});
    await waitFor(()=>expect(document.getElementById("op04-filter-chips")).toBeTruthy());
    const toolbar=document.getElementById("op04-filter-toolbar")!;
    // Owner 06.12.2026: search, filters, the reserved «Reset», then sort and view — one ListToolbar, not two rows.
    expect(toolbar.matches(".list-toolbar")).toBe(true);
    expect(toolbar.querySelector(".list-toolbar-end #op04-sort-select")).toBeTruthy();
    expect(toolbar.querySelector(".list-toolbar-end .view-toggle")).toBeTruthy();
    // The chips row holds chips only: no second «Clear filters» button there.
    const chips=document.getElementById("op04-filter-chips")!;
    expect(within(chips).queryByRole("button",{name:en.portal.ui.reset})).toBeNull();
    expect(chips.querySelector("#op04-reset-btn")).toBeNull();
    const slot=toolbar.querySelector(".filter-reset-slot")!;
    expect(slot.getAttribute("data-reset-visible")).toBe("true");
    await user.click(within(toolbar).getByRole("button",{name:en.portal.ui.reset}));
    await waitFor(()=>expect(router.state.location.search).toBe("?view=cards"));
    // A non-default sort alone still shows the reset, and it returns the sort.
    await act(()=>router.navigate("/lps/operator?sort=regions"));
    await waitFor(()=>expect(document.querySelector("#op04-filter-toolbar .filter-reset-slot")?.getAttribute("data-reset-visible")).toBe("true"));
    await user.click(within(document.getElementById("op04-filter-toolbar")!).getByRole("button",{name:en.portal.ui.reset}));
    await waitFor(()=>expect(router.state.location.search).toBe(""));
    expect(document.querySelector("#op04-filter-toolbar .filter-reset-slot")?.getAttribute("data-reset-visible")).toBe("false");
  });
  it("uses the localization object to open a phone card while keeping company navigation independent",async()=>{
    mockSmallScreen(true);
    const linked={...project,manufacturerProfileId:id};
    stub("operator",{...projectEndpoints,"GET /api/v1/lps/operator/projects":{body:{...list,items:[linked]}}});
    const {user}=renderRoute("/lps/operator",{locale:"en"});
    await waitFor(()=>expect(document.getElementById("op04-page-size")?.textContent).toContain("10"));
    expect(document.querySelector(".mobile-lps-status-disclosure > summary.section-nav-btn")).toBeTruthy();
    const name=await screen.findByRole("link",{name:row.company.name});expect(name.getAttribute("href")).toBe("/companies/"+id);
    const card=name.closest("li.mobile-row-card");expect(card?.closest("[data-mobile-cards-viewport]")).toBeTruthy();
    const open=within(card as HTMLElement).getByRole("button",{name:/Full permitted product description/});
    await user.click(open);expect((await screen.findByRole("dialog")).dataset.panelKind).toBe("lps-detail");
  });
  it('OP-04 searches product types and selects or clears all supplied options without widening the role projection',async()=>{
    stub('operator',projectEndpoints);const {user,router}=renderRoute('/lps/operator',{locale:'en'});
    await screen.findByRole('table');
    await user.click(screen.getByRole('button',{name:en.lpsProjects.commodityTypes}));
    const query=screen.getByPlaceholderText(en.portal.overview.findTypeOption);
    await user.type(query,'Does not exist');expect(screen.queryByRole('checkbox')).toBeNull();
    await user.click(screen.getByRole('button',{name:en.portal.ui.selectAll}));
    await waitFor(()=>expect(new URLSearchParams(router.state.location.search).getAll('commodityTypeIds')).toEqual([r]));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button',{name:en.lpsProjects.potential}));
    expect(screen.queryByRole('searchbox',{name:en.portal.ui.searchInFilter})).toBeNull();
    await user.click(screen.getByRole('button',{name:en.portal.ui.selectAll}));
    await waitFor(()=>expect(new URLSearchParams(router.state.location.search).getAll('potentials').sort()).toEqual(['high','low','medium']));
    await user.click(document.querySelector('[data-fa="clear-facet"][data-fv="op04-potential"]')!);
    await waitFor(()=>expect(new URLSearchParams(router.state.location.search).has('potentials')).toBe(false));
    expect(new URLSearchParams(router.state.location.search).getAll('commodityTypeIds')).toEqual([r]);
  });
  it('OP-04 mobile shows cards and applies stage or potential filters only on confirmation',async()=>{
    mockSmallScreen(true);
    stub('operator',projectEndpoints);const {user,router}=renderRoute('/lps/operator',{locale:'en'});
    await screen.findByText(row.company.name);expect(screen.queryByRole('table')).toBeNull();
    const selectHigh=async()=>{
      await user.click(screen.getByRole('button',{name:en.portal.ui.filters}));
      const drawer=await screen.findByRole('dialog',{name:en.portal.ui.filters});
      await user.click(within(drawer).getByRole('button',{name:en.lpsProjects.potential}));
      await user.click(await screen.findByRole('checkbox',{name:en.lpsProjects.levels.high}));
      await user.click(screen.getByRole('button',{name:en.portal.ui.done}));
      return drawer;
    };
    const cancelDrawer=await selectHigh();expect(router.state.location.search).not.toContain('potentials');
    await user.click(within(cancelDrawer).getByRole('button',{name:en.portal.ui.close}));
    expect(router.state.location.search).not.toContain('potentials');
    const applyDrawer=await selectHigh();await user.click(within(applyDrawer).getByRole('button',{name:en.portal.ui.apply}));
    expect(new URLSearchParams(router.state.location.search).getAll('potentials')).toEqual(['high']);
  });
  it('copied hidden filters are explicit invalid links and never become a broad request',async()=>{
    const calls=stub(),{user}=renderRoute('/lps/operator?cities=SECRET&sort=investmentUsd',{routes,locale:'en'});await screen.findByText(en.lpsOperator.invalidFilters);expect(calls.mock.calls.filter(([url])=>String(url).includes('/v1/lps'))).toHaveLength(0);await user.click(screen.getByRole('button',{name:en.lpsOperator.clear}));await screen.findByRole('table');
  });
  it('dashboard drilldown retains search/date/other filter dimensions and replaces only the selected facet',async()=>{
    const calls=stub(),{user,router}=renderRoute(`/lps/operator?view=dashboard&q=Fixture&statusIds=${r}&lastUpdatedFrom=2026-11-01&regionIds=${r}`,{routes,locale:'en'});
    const region=await screen.findByRole('region',{name:en.lpsOperator.dashboard});await user.click(within(region).getByRole('button',{name:/Unknown/}));await screen.findByRole('table');const p=new URLSearchParams(router.state.location.search);expect(p.get('q')).toBe('Fixture');expect(p.getAll('statusIds')).toEqual([r]);expect(p.get('lastUpdatedFrom')).toBe('2026-11-01');expect(p.getAll('regionIds')).toEqual(['unknown']);expect(p.get('view')).toBe('table');
    const request=calls.mock.calls.filter(([url])=>String(url).includes('/entries?')).at(-1)![0];expect(String(request)).toContain('regionIds=unknown');expect(String(request)).not.toContain('cities');
  });
  it('facet selections retain repeated OR values and typed sorting resets the current page',async()=>{
    const calls=stub(),{user,router}=renderRoute(`/lps/operator?offset=50&regionIds=${r}`,{routes,locale:'en'});await screen.findByRole('table');await user.click(screen.getByText(en.lpsOperator.advanced));await user.click(screen.getByRole('checkbox',{name:'Unknown'}));expect(new URLSearchParams(router.state.location.search).getAll('regionIds')).toEqual([r,'unknown']);expect(new URLSearchParams(router.state.location.search).has('offset')).toBe(false);
    await user.click(within(await screen.findByRole('table')).getByRole('button',{name:en.lpsOperator.columns.plannedLaunch}));expect(new URLSearchParams(router.state.location.search).get('sort')).toBe('plannedLaunch');expect(calls.mock.calls.some(([url])=>String(url).includes('sort=plannedLaunch'))).toBe(true);
  });
  it.each([403,404])('exact detail %i keeps all private values hidden until that retained detail is freshly proven',async status=>{
    let denied=true;const calls=stub('operator',{[`GET /api/v1/lps/operator/entries/${id}`]:()=>denied?Response.json({status,code:status===403?'forbidden':'not_found',title:'refused'},{status}):Response.json(row)}),{user}=renderRoute('/lps/operator',{routes,locale:'en'});
    await user.click(within(await screen.findByRole('table')).getByRole('button',{name:en.lpsOperator.openDetails.replace('{company}',row.company.name)}));await screen.findByText(en.lpsOperator.forbidden);expect(screen.queryByRole('table')).toBeNull();expect(screen.queryByRole('dialog')).toBeNull();expect(screen.queryByText(row.company.name)).toBeNull();
    await user.click(screen.getByRole('button',{name:en.lpsOperator.retry}));await screen.findByRole('button',{name:en.lpsOperator.retry});expect(screen.queryByRole('table')).toBeNull();
    denied=false;await user.click(screen.getByRole('button',{name:en.lpsOperator.retry}));await screen.findByRole('table');expect(calls.mock.calls.filter(([url])=>String(url)==='/api/auth/me').length).toBeGreaterThan(1);
  });
  it.each([{role:'operator',organizationType:'imbc'},{role:'observer',organizationType:'observer'}])('fresh same UID scope change to $organizationType hides cached compact values',async patch=>{
    let latest=me();stub('operator',{'GET /api/auth/me':()=>Response.json(latest)});renderRoute('/lps/operator',{routes,locale:'en'});await screen.findByRole('table');latest=me('operator',{...patch,organizationId:'00000000-0000-4000-8000-000000000003'});const time=vi.spyOn(Date,'now').mockReturnValue(Date.now()+61000);await act(async()=>{focusManager.setFocused(false);focusManager.setFocused(true);});await screen.findByText(en.lpsOperator.forbidden);expect(screen.queryByText(row.company.name)).toBeNull();expect(screen.queryByRole('table')).toBeNull();time.mockRestore();focusManager.setFocused(undefined);
  });
  it('a late MeA cannot restore previously cached G after MeB authority was observed',async()=>{
    let reads=0,release:((value:Response)=>void)|undefined,gDenied=false,observedClient:ReturnType<typeof useQueryClient>|undefined;
    const calls=stub('operator',{'GET /api/auth/me':()=>{reads++;if(reads===2)return new Promise<Response>(resolve=>{release=resolve;});return Response.json(reads>=3?me('observer'):me());},'GET /api/v1/lps/operator/entries':()=>gDenied?Response.json({status:403,code:'forbidden',title:'forbidden'},{status:403}):Response.json(list)});
    function Harness(){const client=useQueryClient();useEffect(()=>{observedClient=client;},[client]);return <><button onClick={()=>void api('/auth/me').then(value=>client.setQueryData(meKey,value))}>Observe current identity</button><OperatorLpsPage/></>;}
    const {user}=renderRoute('/lps/operator',{routes:[{path:'/lps/operator',Component:Harness}],locale:'en'});await screen.findByRole('table');const time=vi.spyOn(Date,'now').mockReturnValue(Date.now()+61000);
    await act(async()=>{focusManager.setFocused(false);focusManager.setFocused(true);});await waitFor(()=>expect(release).toBeDefined());gDenied=true;await user.click(screen.getByRole('button',{name:'Observe current identity'}));await waitFor(()=>expect(observedClient!.getQueryData(meKey)).toEqual(me('observer')));const atB=calls.mock.calls.filter(([url])=>String(url).includes('/entries?')).length;expect(screen.queryByText(row.company.name)).toBeNull();
    await act(async()=>release!(Response.json(me())));await screen.findByText(en.lpsOperator.forbidden);expect(observedClient!.getQueryData(meKey)).toEqual(me('observer'));expect(screen.queryByRole('table')).toBeNull();expect(screen.queryByText(row.company.name)).toBeNull();expect(calls.mock.calls.filter(([url])=>String(url).includes('/entries?'))).toHaveLength(atB);time.mockRestore();focusManager.setFocused(undefined);
  });
  it('active facet/date filters remain visible outside the closed advanced panel',async()=>{
    stub();const {user,router}=renderRoute(`/lps/operator?statusIds=${r}&commodityGroupIds=${r}&regionIds=unknown&lastUpdatedFrom=2026-11-01`,{routes,locale:'en'});await screen.findByRole('table');const active=screen.getByRole('region',{name:en.lpsOperator.activeFilters});expect(active.textContent).toContain('Status: Group Alpha');expect(active.textContent).toContain('Localization regions: Unknown');expect(active.textContent).toContain('Last updated from:');expect(document.querySelector('details')?.open).toBe(false);await user.click(within(active).getByRole('button',{name:/Remove Localization regions/}));expect(new URLSearchParams(router.state.location.search).has('regionIds')).toBe(false);expect(new URLSearchParams(router.state.location.search).getAll('statusIds')).toEqual([r]);
  });
  it('actual router leave/re-entry never restores a previous lifetime G cache after403',async()=>{
    let readCount=0,release:((value:Response)=>void)|undefined;
    stub('operator',{'GET /api/v1/lps/operator/entries':()=>{readCount++;if(readCount===2)return Response.json({status:403,code:'forbidden',title:'forbidden'},{status:403});if(readCount>=3)return new Promise<Response>(resolve=>{release=resolve;});return Response.json(list);}});
    function Layout(){const me=useMe(),client=useQueryClient();return me.data?<><Link to='/away'>Leave register</Link><button onClick={()=>void api('/auth/me').then(value=>client.setQueryData(meKey,value))}>Observe fresh identity</button><Outlet/></>:<p>Loading identity</p>;}
    const {user}=renderRoute('/lps/operator',{routes:[{Component:Layout,children:[{path:'/lps/operator',Component:OperatorLpsPage},{path:'/away',Component:()=> <Link to='/lps/operator'>Return to register</Link>}]}],locale:'en'});await screen.findByRole('table');await user.click(screen.getByRole('button',{name:'Observe fresh identity'}));await screen.findByText(en.lpsOperator.forbidden);await user.click(screen.getByRole('link',{name:'Leave register'}));await user.click(screen.getByRole('link',{name:'Return to register'}));await waitFor(()=>expect(release).toBeDefined());expect(screen.queryByRole('table')).toBeNull();expect(screen.queryByText(row.company.name)).toBeNull();await act(async()=>release!(Response.json({status:503,code:'busy',title:'busy'},{status:503})));await screen.findByText(en.lpsOperator.busy);expect(screen.queryByText(row.company.name)).toBeNull();
  });
  it('background Me503 hides prior data; Me200 alone cannot restore it without an actual new G read',async()=>{
    let authBusy=false,gBusy=false;const calls=stub('operator',{'GET /api/auth/me':()=>authBusy?Response.json({status:503,code:'busy',title:'busy'},{status:503}):Response.json(me()),'GET /api/v1/lps/operator/entries':()=>gBusy?Response.json({status:403,code:'forbidden',title:'forbidden'},{status:403}):Response.json(list)}),{user}=renderRoute('/lps/operator',{routes,locale:'en'});await screen.findByRole('table');authBusy=true;const time=vi.spyOn(Date,'now').mockReturnValue(Date.now()+61000);await act(async()=>{focusManager.setFocused(false);focusManager.setFocused(true);});await waitFor(()=>expect(screen.queryByRole('table')).toBeNull());authBusy=false;gBusy=true;await user.click(await screen.findByRole('button',{name:en.auth.retry}));await screen.findByText(en.lpsOperator.forbidden);expect(screen.queryByText(row.company.name)).toBeNull();expect(calls.mock.calls.filter(([url])=>String(url).includes('/entries?')).length).toBeGreaterThan(1);time.mockRestore();focusManager.setFocused(undefined);
  });
});
