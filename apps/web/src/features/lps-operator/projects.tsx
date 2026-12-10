import { useQuery } from "@tanstack/react-query";
import { operatorLpsRequest } from "./params";
import { lpsProjectsApi } from "./api";
import { SearchInput } from "@/portal/ui/search-input";
import { LPS_POTENTIALS, type LpsOperatorReference, type LpsPotential, type LpsProject, type LpsProjectOverview, type LpsProjectQuery } from "@imbc/contracts";
import { Refreshing } from "@/portal/ui/refreshing";
import { SkeletonCards, SkeletonTable } from "@/portal/ui/skeleton";
import { Fragment, type ReactNode, type MouseEvent, type CSSProperties, useEffect, useEffectEvent, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useLocale, useTranslations } from "use-intl";
import { Panel } from "@/portal/ui/panel";
import { Badge } from "@/portal/ui/badge";
import { Button, buttonClass } from "@/portal/ui/button";
import { RowMenu, type RowMenuItem } from "@/portal/ui/row-menu";
import { useFormat } from "@/i18n/format";
import { Choice } from "@/portal/ui/choice";
import { initials } from "@/portal/ui/format";
import { EmptyFiltered } from "@/portal/ui/empty-state";
import { Filter } from "@/portal/ui/filter";
import { Icon } from "@/portal/ui/icon";
import { MobileCardList, MobileCardSkeleton, MobileRowCard } from "@/portal/ui/mobile-cards";
import { MobileFilterDrawer } from "@/portal/ui/mobile-filter-drawer";
import { ListToolbar } from "@/portal/ui/list-toolbar";
import { PAGE_SIZES } from "@/portal/ui/table-layout";
import { SortGlyph } from "@/portal/ui/data-table";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { operatorLpsName, useLaunchText, useStageName } from "./name";

export type ProjectDisplay = Pick<LpsProject,"id"|"scopeDescription"|"status"|"regions"|"commodityTypes"|"potential"|"plannedLaunch"|"manufacturerProfileId"> & {
  company: {name:string}; lastUpdatedOn?:LpsProject["lastUpdatedOn"];
};
type ProjectFigures = Pick<LpsProjectOverview,"totalEntries"|"statuses"|"regions"|"commodityTypes"|"potentialByStatus">;
const stages = [
  ["planning", "calendar-blank"], ["in_process", "gear"], ["localized", "check-circle"], ["on_hold", "pause-circle"],
] as const;
const columns = ["company", "scopeDescription", "regions", "status", "potential", "plannedLaunch", "lastUpdatedOn"] as const;
const tableCell = {
  company:"py-3.5 px-4 whitespace-nowrap", scopeDescription:"py-3.5 px-3.5 text-slate-900 font-medium max-w-[250px]",
  regions:"py-3.5 px-3.5 max-w-[260px]",status:"py-3.5 px-3.5 whitespace-nowrap",potential:"py-3.5 px-3.5 whitespace-nowrap",
  // P2-02: «Срок уточняется» / «Мерзімі нақтыланады» and quarter ranges are shown whole — they wrap, never end in «…».
  plannedLaunch:"py-3.5 px-3.5 text-slate-800 font-medium tabular-nums [text-wrap:balance]",lastUpdatedOn:"py-3.5 px-3.5 text-right text-slate-500 tabular-nums whitespace-nowrap text-[12.5px]",
};
const pageButtons = ["table", "cards"] as const;
type Facet = "commodityTypeIds" | "regionIds" | "statusIds" | "potentials";
const snapshot = (query: LpsProjectQuery): Record<Facet, string[]> => ({
  commodityTypeIds:query.commodityTypeIds, regionIds:query.regionIds, statusIds:query.statusIds, potentials:query.potentials,
});
type Patch = Record<string, string | string[] | null>;

// P2-02, glossary of the design: potential has three levels; a project without one shows the empty field «—».
function PotentialBadge({ value }: { value: LpsPotential | null }) {
  const t = useTranslations("lpsProjects");
  return value
    ? <span className={`project-potential-badge project-potential-${value}`}><span className="project-potential-dot" aria-hidden="true"/>{t(`levels.${value}`)}</span>
    : <span className="text-slate-400">—</span>;
}

function StageBadge({ status, detail=false }: { status: LpsOperatorReference; detail?:boolean }) {
  const stageName = useStageName();
  const tone = status.code==="localized" ? "bg-emerald-50 text-emerald-700 border-emerald-200"
    : status.code==="in_process" ? "bg-blue-50 text-blue-700 border-blue-200" : "bg-slate-100 text-slate-700 border-slate-200";
  const name=stageName(status);
  return <span className={`inline-flex items-center px-2.5 ${detail?"py-1 text-xs":"py-0.5 text-[11.5px]"} rounded-full border font-medium whitespace-nowrap ${tone}`} title={name}>{name}</span>;
}
function Monogram({name,card=false}:{name:string;card?:boolean}) {
  return <span aria-hidden="true" className={`${card?"w-9 h-9 text-xs":"w-8 h-8 text-[11px]"} rounded-[8px] border font-semibold flex items-center justify-center shrink-0 bg-slate-50 text-slate-700 border-border`}>{initials(name)}</span>;
}

function CompanyName({ row }: { row: ProjectDisplay }) {
  return row.manufacturerProfileId
    ? <Link className="project-company-link" data-fa="lps-open-profile" data-fv={row.id} to={`/companies/${row.manufacturerProfileId}`}>{row.company.name}</Link>
    : <span>{row.company.name}</span>;
}

function ProjectOverview({ selection, overview, facets, total, query, change, clear }: {
  selection?: LpsProjectOverview; overview: ProjectFigures; facets: ProjectFigures; total: number; query: LpsProjectQuery; change: (patch: Patch) => void; clear: () => void;
}) {
  const t = useTranslations("lpsProjects"), stageName = useStageName(), locale=useLocale(), format = useFormat(), mobile=useSmallScreen();
  const groups = stages.map(([code, icon]) => {
    const status = (facets.statuses.find(s=>s.reference.code===code) ?? overview.statuses.find(s=>s.reference.code===code))?.reference;
    const buckets = overview.potentialByStatus.filter(x=>x.statusId===status?.id);
    const count = buckets.reduce((result, bucket)=>result+bucket.count, 0);
    return {code, icon, status, count, buckets};
  });
  const max = Math.max(1, ...groups.map(group=>group.count));
  // OBS-01 (owner decision 05.12.2026): the approved static portfolio figures of the design (`shared-views.js`), the same
  // for every role and every selection — full, one project or empty. No sum of the selection: it disclosed closed figures.
  const portfolio = [["investmentUsd", "investment", "currency-dollar", "$59M+"], ["newJobs", "jobs", "users", "350+"]] as const;
  const choose = (id: string, value?: LpsPotential) => change({statusIds:[id],potentials:value?[value]:null});
  const active = (id: string | undefined, level?: LpsPotential) => query.statusIds.length===1&&query.statusIds[0]===id
    && (level?query.potentials.length===1&&query.potentials[0]===level:!query.potentials.length);
  const definitions=<dl className="project-potential-guide text-xs">{LPS_POTENTIALS.map(level=><Fragment key={level}><dt><PotentialBadge value={level}/></dt><dd className="text-slate-600 leading-relaxed">{t(`definitions.${level}`)}</dd></Fragment>)}<dt><span className="project-unrated-key"><i aria-hidden="true" />{t("unrated")}</span></dt><dd className="text-slate-600 leading-relaxed">{t("unratedHelp")}</dd></dl>;
  return <div id="op04-lps-summary" className="space-y-4"><div className="lps-dashboard" data-lps-dashboard="lps">
    <div id="op04-kpi-strip" className="lps-kpi-grid" data-kpi-tiles={7}>
      <button type="button" data-interactive="true" className="lps-kpi-tile project-kpi" onClick={clear}>
        <span className="project-kpi-label"><span>{t("total")}</span><Icon name="stack"/></span><span className="kpi-number">{format.number(total)}</span>
      </button>
      {groups.map(({code, icon, status, count})=><button key={code} type="button" data-interactive="true" className="lps-kpi-tile project-kpi" disabled={!status||!count} aria-pressed={active(status?.id)} onClick={()=>status&&choose(status.id)}>
        <span className="project-kpi-label"><span>{status?stageName(status):t(`stages.${code}`)}</span><Icon name={icon}/></span>
        <span className="kpi-number">{format.number(count)}</span>
      </button>)}
      {portfolio.map(([metric, label, icon, value])=>selection?<div key={metric} className="lps-kpi-tile project-kpi" data-op04-metric={metric}><span className="project-kpi-label"><span>{t(label)} · {t("portfolioScope")}</span><Icon name={icon}/></span><span className="kpi-number" data-op04-metric-value="" translate="no">{value}</span></div>:<button key={metric} type="button" data-interactive="true" className="lps-kpi-tile project-kpi" data-op04-metric={metric} title={t("showAll")} onClick={clear}>
        <span className="project-kpi-label"><span>{t(label)}</span><Icon name={icon}/></span><span className="kpi-number" data-op04-metric-value="" translate="no">{value}</span>
      </button>)}
    </div>
    {selection&&<details className="rounded-[9px] border border-border p-3 text-sm">
      <summary className="cursor-pointer font-medium">{t("selectedCompanies",{count:format.number(selection.totalCompanies)})}</summary>
      {([["regions",selection.regions],["commodityGroups",selection.commodityGroups]] as const).map(([key,buckets])=><div key={key} className="mt-2"><strong>{t(key==="regions"?"selectionRegions":"selectionGroups")}</strong><ul>{buckets.length?buckets.map(b=><li key={b.reference?.id??"-"}>{b.reference?operatorLpsName(b.reference,locale):t("notSpecified")} · {format.number(b.count)}</li>):<li>0</li>}</ul></div>)}
    </details>}
    <div className="lps-dashboard-lower">
      <div className="lps-dashboard-chart"><h3 className="font-heading text-[14.5px] font-bold text-slate-900">{t("progress")}</h3><p className="text-xs text-slate-600 mt-1">{t("chartScale")}</p>
        <div id="op04-lps-stacked-chart" className="mt-4 space-y-3">{groups.map(({code,status,count,buckets})=>{
          const label=status?stageName(status):t(`stages.${code}`);
          // OP-04: only assigned levels are filters. The neutral remainder counts towards the stage total.
          const segments=buckets.flatMap(({potential,count:amount})=>potential?[{potential,count:amount}]:[])
            .toSorted((a,b)=>LPS_POTENTIALS.indexOf(a.potential)-LPS_POTENTIALS.indexOf(b.potential));
          const unrated=buckets.find(bucket=>bucket.potential===null)?.count ?? 0;
          const missingHint=unrated ? `${t("unrated")}: ${format.number(unrated)}` : undefined;
          return <div className="lps-dashboard-stack" data-lps-portfolio-group={code} key={code}>
            <button type="button" className="project-stage-trigger" aria-pressed={active(status?.id)} disabled={!status||!count} onClick={()=>status&&choose(status.id)}>{label}</button>
            <div className="project-bar-track" onClick={mobile&&status?()=>choose(status.id):undefined}><div className="project-bar-fill" style={{width:`${100*count/max}%`,"--segment-count":segments.length+Number(unrated>0)} as CSSProperties}>
              {segments.map(({potential,count:amount})=><span key={potential} className={`project-bar-portion project-potential-${potential}`} style={{width:`${100*amount/count}%`}} title={`${t(`levels.${potential}`)}: ${format.number(amount)}`}>
                <span aria-hidden="true">{format.number(amount)}</span>
                {!mobile&&status&&<button type="button" className="lps-stack-seg project-segment" aria-pressed={active(status.id,potential)} aria-label={t("segment",{stage:label,potential:t(`levels.${potential}`),count:format.number(amount)})} onClick={()=>choose(status.id,potential)}/>}
              </span>)}
              {unrated>0&&<span className="project-bar-portion project-potential-none" aria-label={missingHint} style={{width:`${100*unrated/count}%`}}>
                <span>{format.number(unrated)}</span>
              </span>}
            </div></div><span className="text-right text-xs font-semibold text-slate-600 tabular-nums" title={missingHint}>{format.number(count)}{missingHint&&<span className="sr-only">, {missingHint}</span>}</span>
            <div className="project-touch-segments">{segments.flatMap(({potential,count:amount})=>status?[<button key={potential} type="button" className={`project-touch-segment project-potential-${potential}`} aria-pressed={active(status.id,potential)} onClick={()=>choose(status.id,potential)}>
              <span className="project-potential-dot" aria-hidden="true"/><span>{t(`levels.${potential}`)}</span><strong>{format.number(amount)}</strong>
            </button>]:[])}</div>
          </div>;
        })}</div>
      </div>
      {mobile?<details className="mobile-lps-status-disclosure"><summary className="section-nav-btn"><span>{t("guide")}</span><Icon name="caret-down"/></summary>
          <div className="lps-status-definitions rounded-[9px] border border-border bg-slate-50/55 p-4">{definitions}</div>
        </details>:<div className="lps-status-definitions rounded-[9px] border border-border bg-slate-50/55 p-4">
          <h3 className="font-heading text-[14.5px] font-bold text-slate-900 mb-3">{t("guide")}</h3>{definitions}
        </div>}
    </div>
  </div></div>;
}

function ProjectFilters({ operatorFacetScope, query, facets, change, cards, mobile, hideBusinessDate }: {
  operatorFacetScope?:string; query: LpsProjectQuery; facets: ProjectFigures | null; change:(patch:Patch, reset?:boolean)=>void;
  cards:boolean; mobile:boolean; hideBusinessDate:boolean;
}) {
  const t=useTranslations("lpsProjects"), legacy=useTranslations("lpsOperator"), locale=useLocale(), format=useFormat();
  const overviewText=useTranslations("portal.overview"), ui=useTranslations("portal.ui"), common=useTranslations("common");
  const [draft,setDraft]=useState(query.q??"");
  const [previousQuery,setPreviousQuery]=useState(query.q);
  if(previousQuery!==query.q){setPreviousQuery(query.q);setDraft(query.q??"");}
  const [facetDraft,setFacetDraft]=useState<Record<Facet,string[]>|null>(null);
  const [openFacet,setOpenFacet]=useState<Facet|null>(null);
  // OPR-40 / ABAY-OP-08: count all operator-visible candidates with the OTHER filters, including the mobile draft.
  const queryWithoutOwn = openFacet ? operatorLpsRequest({...query,...(mobile&&facetDraft?{...facetDraft,potentials:LPS_POTENTIALS.filter(level=>facetDraft.potentials.includes(level))}:{}),[openFacet]:[]},true) : "";
  const counts=useQuery({queryKey:["lps-operator",operatorFacetScope,"dashboard",queryWithoutOwn],
    enabled:!!operatorFacetScope&&!!openFacet, staleTime:15_000,gcTime:0,retry:false,
    queryFn:({signal})=>lpsProjectsApi.dashboard(queryWithoutOwn,signal)});
  const measured = operatorFacetScope && openFacet ? counts.data : undefined;
  const countsByValue=new Map<string,number>();
  if(measured && openFacet){
    if(openFacet==="potentials")for(const bucket of measured.potentialByStatus){
      if(bucket.potential)countsByValue.set(bucket.potential,(countsByValue.get(bucket.potential)??0)+bucket.count);
    } else for(const bucket of measured[openFacet==="commodityTypeIds"?"commodityTypes":openFacet==="regionIds"?"regions":"statuses"])
      countsByValue.set(bucket.reference?.id??"unknown",bucket.count);
  }
  const [sortDraft,setSortDraft]=useState<{sort:string;direction:string}|null>(null);
  const search=useEffectEvent((term:string)=>change({q:term||null}));
  // Preserve focus while search results update, and discard pending typing on unmount.
  useEffect(()=>{
    if(draft.trim()===(query.q??""))return;
    const timer=window.setTimeout(()=>search(draft.trim()),240);
    return()=>window.clearTimeout(timer);
  },[draft,query.q]);
  const stageName = useStageName();
  const labelFor = (ref: LpsOperatorReference | null, stage = false) => ref?(stage?stageName(ref):operatorLpsName(ref,locale)):legacy("unknown");
  const optionsFor = (refs: Array<{ reference: LpsOperatorReference | null }> | undefined, stage = false) =>
    refs?.map(({reference})=>({value:reference?.id??"unknown", label:labelFor(reference, stage)}))??[];
  const filters = [
    {key:"commodityTypeIds",id:"type",label:t("commodityTypes"),options:optionsFor(facets?.commodityTypes)},
    {key:"regionIds",id:"region",label:t("regions"),options:optionsFor(facets?.regions)},
    {key:"statusIds",id:"stage",label:t("status"),options:optionsFor(facets?.statuses, true)},
    {key:"potentials",id:"potential",label:t("potential"),options:LPS_POTENTIALS.map(value=>({value,label:t(`levels.${value}`)}))},
  ] as const;
  const hasFilters=!!query.q||filters.some(filter=>query[filter.key].length)||query.commodityGroupIds.length>0||!!query.lastUpdatedFrom||!!query.lastUpdatedTo;
  // Исходная сортировка реестра — «Компания» по возрастанию (как «Сбросить» шторки ниже).
  const sortChanged=query.sort!=="company"||query.direction!=="asc";
  // Вид (таблица / карточки) — не условие выборки: «Сбросить» его не меняет.
  const reset=()=>{setDraft("");change({q:null,commodityTypeIds:null,regionIds:null,statusIds:null,potentials:null,commodityGroupIds:null,lastUpdatedFrom:null,lastUpdatedTo:null,sort:null,direction:null});};
  const currentSort=sortDraft??query;
  const sort = (column: string) => {
    const value={sort:column,direction:currentSort.sort===column&&currentSort.direction==="asc"?"desc":"asc"};
    if(mobile&&facetDraft)setSortDraft(value);else change(value);
  };
  // P2-17: «Компания немесе нысан…» (kk) — полезная ширина ≥ 170 px при 1280 px.
  const searching=<form className="relative w-[272px] shrink-0" onSubmit={event=>{event.preventDefault();change({q:draft.trim()||null});}}>
    <SearchInput fullWidth id="op04-search-input" maxLength={200} value={draft} label={t("search")} placeholder={t("placeholder")} onChange={setDraft}/>
    {/* B-44: кнопка только для Enter (неявная отправка формы); в порядок Tab невидимая кнопка не попадает. */}
    <button className="sr-only" type="submit" tabIndex={-1} aria-hidden="true">{legacy("searchAction")}</button>
  </form>;
  const cancel=()=>{setOpenFacet(null);setFacetDraft(null);setSortDraft(null);};
  return <MobileFilterDrawer scope="op04" count={filters.filter(filter=>query[filter.key].length).length}
    search={searching} panelProps={{className:"space-y-2.5"}}
    onOpen={()=>{setFacetDraft(snapshot(query));setSortDraft({sort:query.sort,direction:query.direction});}}
    onApply={()=>{if(facetDraft)change({...facetDraft,...sortDraft});cancel();}}
    onCancel={cancel}
    onReset={()=>{setFacetDraft({commodityTypeIds:[],regionIds:[],statusIds:[],potentials:[]});setSortDraft({sort:"company",direction:"asc"});}}
  >{field=><>
    {/* Общий тулбар реестров (замечания владельца 06.12.2026): поиск, фильтры по ширине подписи, один «Сбросить»,
        сортировка и вид в той же строке справа; «Сбросить» снимает и фильтры, и сортировку не по умолчанию. */}
    <ListToolbar id="op04-filter-toolbar" search={field}
      reset={mobile?undefined:{scope:"op04",filtersActive:hasFilters,sortChanged,onReset:reset}}
      end={<>
        <Choice id="op04-sort-select" value={currentSort.sort} prefix={t("sort")} options={columns.filter(value=>!hideBusinessDate||value!=="lastUpdatedOn").map(value=>({value,label:t(value==="lastUpdatedOn"?"updated":value==="status"?"stageHeading":value)}))} onChange={value=>sort(String(value))}/>
        {!mobile&&<div className="view-toggle" role="group" aria-label={t("view")}>{pageButtons.map(view=><button key={view} type="button" className="lps-view-btn" aria-pressed={cards===(view==="cards")} onClick={()=>change({view},false)}><Icon name={view==="table"?"table":"squares-four"}/><span>{t(view)}</span></button>)}</div>}
      </>}>
        {filters.map(filter=><Filter key={filter.id} id={`op04-${filter.id}`} label={filter.label}
          onPanelChange={operatorFacetScope?(open=>setOpenFacet(current=>open?filter.key:current===filter.key?null:current)):undefined}
          status={operatorFacetScope&&filter.key===openFacet ? (counts.isError?common("error"):counts.isPending?ui("loading"):undefined) : undefined}
          options={filter.key===openFacet&&measured ? filter.options.map(option=>({...option,count:countsByValue.get(option.value)??0,disabled:!countsByValue.get(option.value)})) : filter.options}
          searchable={filter.id==="type"} searchPlaceholder={overviewText("findTypeOption")} selectAll={mobile?"with-done":true}
          value={(mobile&&facetDraft?facetDraft:query)[filter.key]} onChange={values=>{
            const next=values.map(String);
            if(mobile&&facetDraft)setFacetDraft({...facetDraft,[filter.key]:next});else change({[filter.key]:next});
          }}/>)}
    </ListToolbar>
    {/* Строка чипов — только чипы: общий «Сбросить» — в тулбаре. */}
    {!mobile&&hasFilters&&<div id="op04-filter-chips" className="flex flex-wrap items-center gap-2">
      {filters.flatMap(filter=>query[filter.key].map(value=>{
        const label=filter.options.find(option=>option.value===value)?.label??legacy("unknown");
        return <button key={`${filter.key}:${value}`} type="button" className="catalogue-extra-condition" onClick={()=>change({[filter.key]:query[filter.key].filter(item=>item!==value)})} aria-label={legacy("removeFilter",{label:filter.label,value:label})}>{label}<Icon name="x"/></button>;
      }))}
      {query.q&&<span className="text-slate-500 text-xs">{t("searchFor",{term:query.q})}</span>}
      {query.lastUpdatedFrom&&<span className="text-slate-500 text-xs">{legacy("from")}: {format.date(query.lastUpdatedFrom)}</span>}
      {query.lastUpdatedTo&&<span className="text-slate-500 text-xs">{legacy("to")}: {format.date(query.lastUpdatedTo)}</span>}
    </div>}
  </>}</MobileFilterDrawer>;
}

export function LocalizationProjects({ summaryPending=false, operatorFacetScope, selection, query, items, total, overview, facets, pending, busy=false, cards, change, clear, open, error, overviewError, hideBusinessDate=false, headerActions, navigation, rowActions }: {
  selection?: LpsProjectOverview; query: LpsProjectQuery; items: ProjectDisplay[]; total?: number; overview:ProjectFigures|null; facets:ProjectFigures|null;
  /** First answer missing: skeleton. `busy` — a new selection is loading over the shown rows (owner's remarks 03.12.2026). */
  summaryPending?:boolean; operatorFacetScope?:string; pending:boolean; busy?:boolean; cards:boolean; change:(patch:Patch,reset?:boolean)=>void; clear:()=>void;
  open:(id:string,trigger:HTMLElement)=>void; error:ReactNode; hideBusinessDate?:boolean; headerActions?:ReactNode;
  /** ADM-02: a failed summary in its own block, in place of the KPI and the stage chart; the register below keeps working. */
  overviewError?:ReactNode;
  /** Вкладки раздела под заголовком (у администратора — «Производители / Локализация» каталога, прототип). */
  navigation?:ReactNode;
  /** Extra row-menu items of a role that edits the register (SME: «Изменить», «Удалить»). */
  rowActions?:(id:string)=>RowMenuItem[];
}) {
  const t=useTranslations("lpsProjects"), legacy=useTranslations("lpsOperator"), launch=useLaunchText(), locale=useLocale(), format=useFormat();
  const isMobile=useSmallScreen(), navigate=useNavigate(), actionLabel=useTranslations("portal.ui.rowActions");
  const visibleColumns=columns.filter(column=>!hideBusinessDate||column!=="lastUpdatedOn");
  const references=(values:LpsOperatorReference[])=>values.map(value=>operatorLpsName(value,locale)).join(", ");
  const scopeButton=(row:ProjectDisplay)=><button id={"project-open-"+row.id} type="button" className="text-left text-slate-900 font-medium" onClick={event=>open(row.id,event.currentTarget)} aria-label={legacy("openDetails",{company:row.company.name})}>{row.scopeDescription}</button>;
  const onRowClick=(event:MouseEvent<HTMLElement>,row:ProjectDisplay)=>{
    if(!(event.target instanceof Element)||event.target.closest("a,button,[role=menu]"))return;
    const trigger=event.currentTarget.querySelector<HTMLButtonElement>("[id^='project-open-']");
    if(trigger){trigger.focus({preventScroll:true});open(row.id,trigger);}
  };
  const menu=(row:ProjectDisplay)=><RowMenu fa="project-menu" fv={row.id} name={row.company.name} items={[
    {id:"project-detail",label:actionLabel("project"),icon:"file-text",onSelect:()=>{
      const trigger=document.getElementById("project-open-"+row.id)??document.querySelector<HTMLElement>(`[data-card-key="lps:${row.id}"]`);
      if(trigger){trigger.focus({preventScroll:true});open(row.id,trigger);}
    }},
    // shared-views.js `project-menu`: the role's items (`projectMenuItems`) sit between the details and the company profile.
    ...(rowActions?.(row.id)??[]),
    ...(row.manufacturerProfileId?[{id:"lps-open-profile",label:actionLabel("companyProfile"),icon:"buildings",onSelect:()=>void navigate("/companies/"+row.manufacturerProfileId)}]:[])
  ]}/>;
  const sort=(column:string)=>change({sort:column,direction:query.sort===column&&query.direction==="asc"?"desc":"asc"});
  const field=(row:ProjectDisplay,column:typeof columns[number])=>{
    switch(column){
      case "company": return <div className="flex items-center gap-3"><Monogram name={row.company.name}/><CompanyName row={row}/></div>;
      case "scopeDescription": return scopeButton(row);
      case "regions": return <><div className="text-slate-800 font-medium">{references(row.regions)||t("notSpecified")}</div><div className="text-xs text-slate-500 mt-0.5 leading-snug">{references(row.commodityTypes)}</div></>;
      case "status": return <StageBadge status={row.status}/>;
      case "potential": return <PotentialBadge value={row.potential}/>;
      case "plannedLaunch": return launch(row.plannedLaunch);
      case "lastUpdatedOn": return format.dateNumeric(row.lastUpdatedOn??null);
    }
  };
  const summaryTotal=total??(operatorFacetScope?overview?.totalEntries:undefined);
  return <section data-screen="OP-04" id="view-op04" className="space-y-5">
    <div className="page-header flex flex-wrap items-center justify-between gap-4"><div><h1 className="page-title" id="op04-title">{t("title")}</h1><p id="op04-project-count" data-cabinet-result="lps-open-projects" className="section-subtitle">{total!==undefined?t("count",{count:total,total:format.number(total)}):t("subtitle")}</p></div>{headerActions}</div>
    {navigation}
    {error}
    {summaryPending&&!error&&<div data-project-summary-loading=""><SkeletonCards cards={4}/></div>}
    {overviewError?<div data-lps-summary-error="">{overviewError}</div>:overview&&facets&&summaryTotal!==undefined&&<ProjectOverview selection={selection} overview={overview} facets={facets} total={summaryTotal} query={query} change={change} clear={clear}/>}
    <ProjectFilters operatorFacetScope={operatorFacetScope} query={query} facets={facets} change={change} cards={cards} mobile={isMobile} hideBusinessDate={hideBusinessDate}/>
    <Refreshing busy={busy} dim className="imbc-card overflow-hidden"><div id="op04-data-container">
      {pending&&(isMobile?<MobileCardSkeleton cards={3}/>:<SkeletonTable rows={6} columns={visibleColumns.length}/>)}
      {!pending&&!error&&!items.length&&<EmptyFiltered scope="op04" title={legacy("empty")} onReset={clear}/>}
      {!!items.length&&(isMobile?<div className="w-full overflow-x-auto" data-mobile-cards-viewport=""><MobileCardList label={t("title")}>{items.map(row=><MobileRowCard key={row.id}
        title={row.scopeDescription} open={{fa:"lps",fv:row.id,onClick:()=>{const trigger=document.querySelector<HTMLButtonElement>(`[data-card-key="lps:${row.id}"]`);if(trigger)open(row.id,trigger);}}}
        badges={[<StageBadge key="stage" status={row.status}/>,<PotentialBadge key="potential" value={row.potential}/>]} menu={menu(row)}
        fields={[{label:t("company"),value:<CompanyName row={row}/>},{label:t("regions"),value:field(row,"regions")},{label:t("plannedLaunch"),value:field(row,"plannedLaunch")}]}/>)}</MobileCardList></div>:cards?<div className="p-4 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5 bg-slate-50/40">
        {items.map(row=><article key={row.id} data-open-lps={row.id} onClick={e=>onRowClick(e,row)} className="lps-row-trigger bg-white border border-border hover:border-slate-300 hover:shadow-cardHover rounded-[10px] p-4 shadow-xs transition-all flex flex-col justify-between gap-3.5 cursor-pointer">
          <div className="flex items-start justify-between gap-3"><div className="flex items-center gap-2.5 min-w-0"><Monogram name={row.company.name} card/><div className="min-w-0"><div className="text-[14px] font-semibold"><CompanyName row={row}/></div><div className="text-xs text-slate-500 truncate">{references(row.regions)||t("notSpecified")}</div></div></div>{menu(row)}</div>
          <div><div className="text-[13px] font-medium text-slate-900">{field(row,"scopeDescription")}</div><div className="text-xs text-slate-500 mt-0.5">{references(row.commodityTypes)}</div></div>
          <div className="flex flex-wrap items-center gap-1.5">{field(row,"status")}{field(row,"potential")}</div>
          <div className="pt-2.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-1 text-xs text-slate-500 tabular-nums"><span>{t("plannedLaunch")}: {field(row,"plannedLaunch")}</span>{!hideBusinessDate&&<span>{t("lastUpdatedOn")}: {field(row,"lastUpdatedOn")}</span>}</div>
        </article>)}</div>:<div className="w-full overflow-x-auto"><table className="lps-table w-full border-collapse text-left">
        <colgroup>{(hideBusinessDate?[17,20,18,15,12,11,7]:[15,18,16,13,11,10,10,7]).map((width,index)=><col key={index} style={{width:width===7?"max(7%, 84px)":`${width}%`}}/>)}</colgroup>
        <thead><tr className="border-b border-border bg-slate-50/80 text-[12px] font-medium text-slate-500">
          {visibleColumns.map((column,index)=>{
            const active=query.sort===column,label=t(column==="status"?"stageHeading":column==="lastUpdatedOn"?"updated":column);
            return <th key={column} scope="col" className={`${index?"py-3 px-3.5":"py-3 px-4"} font-medium`} aria-sort={active?(query.direction==="asc"?"ascending":"descending"):"none"}>
              <button className="sort-header-button" type="button" data-op04-sort={["company","item","region","stage","potential","launch","updated"][index]} data-sort-active={active} aria-label={`${label}: ${t(!active?"sortAsc":query.direction==="asc"?"ascNext":"descNext")}`} onClick={()=>sort(column)}>
                <span className="min-w-0 truncate" title={label}>{label}</span><SortGlyph direction={active?query.direction:null}/></button></th>;
          })}
          <th scope="col" className="row-actions-cell">{actionLabel("heading")}</th>
        </tr></thead><tbody className="divide-y divide-slate-100 text-[13px]">{items.map(row=><tr key={row.id} data-open-lps={row.id} onClick={e=>onRowClick(e,row)} className="lps-row-trigger group hover:bg-slate-50/90 transition-colors cursor-pointer">
          {visibleColumns.map(column=><td className={tableCell[column]} key={column}>{field(row,column)}</td>)}<td className="row-actions-cell">{menu(row)}</td>
        </tr>)}</tbody></table></div>)}
      </div>{total!==undefined&&total>0&&<ProjectPagination query={query} total={total} change={change}/>}
    </Refreshing>
  </section>;
}

function ProjectPagination({query,total,change}:{query:LpsProjectQuery;total:number;change:(patch:Patch,reset?:boolean)=>void}) {
  const t=useTranslations("portal.ui"),p=useTranslations("lpsProjects"),format=useFormat();
  const page=Math.floor(query.offset/query.limit)+1,pages=Math.max(1,Math.ceil(total/query.limit));
  const start=query.offset<total?query.offset+1:0,end=query.offset<total?Math.min(query.offset+query.limit,total):0;
  const pageClass="w-8 h-8 inline-flex items-center justify-center rounded-[8px] border border-border bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-30 disabled:cursor-not-allowed";
  return <div id="op04-pagination" className="px-4 py-3 border-t border-border bg-slate-50/70 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500">
    <div id="op04-count-summary" className="tabular-nums" role="status">{p("shown",{start:format.number(start),end:format.number(end),total:format.number(total)})}</div>
    <div className="flex items-center gap-3"><div className="inline-flex items-center gap-1.5"><span>{t("perPage")}</span>
      <Choice id="op04-page-size" value={query.limit} options={[...new Set([...PAGE_SIZES,query.limit])].map(value=>({value,label:format.number(value)}))}
        onChange={value=>change({limit:value})}/>
    </div><div className="inline-flex items-center gap-1">
      <button id="op04-page-prev" className={pageClass} type="button" disabled={page<=1} aria-label={t("previousPage")} onClick={()=>change({offset:String(Math.max(0,query.offset-query.limit)),limit:String(query.limit)},false)}><Icon name="caret-left"/></button>
      <span id="op04-page-position" className="px-2 font-medium text-slate-800 tabular-nums">{format.number(page)} / {format.number(pages)}</span>
      <button id="op04-page-next" className={pageClass} type="button" disabled={page>=pages} aria-label={t("nextPage")} onClick={()=>change({offset:String(query.offset+query.limit),limit:String(query.limit)},false)}><Icon name="caret-right"/></button>
    </div></div>
  </div>;
}

/**
 * P0-01 (owner decision 05.12.2026, instead of 30.11.2026): the operator's card is the open projection — no production
 * site, investment, contacts, comment or source workbook; the «Вложения» block names no file it may not open.
 */
export function ProjectDetails({ row, close, status, audience="operator", internal, actions, attachment }: { row:ProjectDisplay|null; close:()=>void; status:ReactNode; audience?:"observer"|"operator"|"director"; internal?:ReactNode; actions?:ReactNode; attachment?:ReactNode }) {
  const t=useTranslations("lpsProjects"), legacy=useTranslations("lpsOperator"), launch=useLaunchText(), locale=useLocale(), format=useFormat();
  const refs=(values:LpsOperatorReference[])=>values.map(ref=>operatorLpsName(ref,locale)).join(", ");
  return <Panel open onClose={close} title={row?.company.name??legacy("details")} kind="lps-detail" eyebrow={t("projectDetail")} icon="factory"
    footer={<><Button label={legacy("close")} data-fa="close-panel"/>{actions}{row&&(row.manufacturerProfileId
      ?<Link to={`/companies/${row.manufacturerProfileId}`} className={buttonClass({primary:true})} data-fa="lps-open-profile" data-fv={row.id}>{t("profileLookup.open")}<Icon name="arrow-right"/></Link>
      :<span className="text-xs text-slate-500">{t("noProfile")}</span>)}</>}>
    {status??(row?<div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <StageBadge status={row.status} detail/>
        {row.potential ? <PotentialBadge value={row.potential}/> : <Badge label={t("unrated")}/>}
      </div>
      <div className="rounded-[10px] border border-border bg-slate-50/70 p-4 space-y-3">
        <div><div className="text-xs text-slate-500">{t("scopeDescription")}</div><div className="text-sm font-semibold text-slate-900 mt-0.5">{row.scopeDescription}</div></div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-slate-200/70">
          <div><div className="text-xs text-slate-500">{t("regions")}</div><div className="text-[13px] font-medium text-slate-900 mt-0.5">{row.regions.length?refs(row.regions):t("notSpecified")}</div></div>
          <div><div className="text-xs text-slate-500">{t("plannedLaunch")}</div><div className="text-[13px] font-medium text-slate-900 mt-0.5 tabular-nums">{launch(row.plannedLaunch)}</div></div>
        </div>
      </div>
      {/* OP-04/LPS-09: no absent field is evidence of an empty internal record. */}
      <dl className="space-y-3.5 text-[13px]">{[["classification",refs(row.commodityTypes)||t("classificationNotSpecified")],...(audience==="operator"?[["site",t("siteUnavailable")]]:[]),...(audience!=="observer"?[["lastUpdatedOn",format.dateNumeric(row.lastUpdatedOn??null)]]:[])].map(([key,value])=><div key={key} className="flex items-start justify-between gap-4 py-2 border-b border-slate-100"><dt className="text-slate-500">{t(key!)}</dt><dd className={`font-medium text-slate-900 text-right${key==="lastUpdatedOn"?" tabular-nums":""}`}>{value}</dd></div>)}</dl>
      {internal}
      {audience!=="observer"&&<section aria-labelledby="lps-attachments-title" className="space-y-2.5"><h3 id="lps-attachments-title" className="text-[13px] font-semibold text-slate-900">{t("attachments")}</h3>
        <div className="rounded-[10px] border border-border divide-y divide-slate-100 overflow-hidden"><div className="p-4 text-xs text-slate-500">{attachment??t(audience==="operator"?"emptyAttachments":"filesUnavailable")}</div></div>
      </section>}
    </div>:<p role="status">{legacy("loading")}</p>)}
  </Panel>;
}
