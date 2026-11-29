import { LPS_POTENTIALS, type LpsOperatorReference, type LpsPotential, type LpsProject, type LpsProjectOverview, type LpsProjectQuery } from "@imbc/contracts";
import { type ReactNode, type CSSProperties, useEffect, useEffectEvent, useState } from "react";
import { Link } from "react-router";
import { useLocale, useTranslations } from "use-intl";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/i18n/format";
import { Choice } from "@/portal/ui/choice";
import { CompanyLogo } from "@/portal/ui/logo";
import { Filter } from "@/portal/ui/filter";
import { Icon } from "@/portal/ui/icon";
import { MobileFilterDrawer } from "@/portal/ui/mobile-filter-drawer";
import { PAGE_SIZES } from "@/portal/ui/table-layout";
import { SortGlyph } from "@/portal/ui/data-table";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { operatorLpsName } from "./name";

const stages = [
  ["planning", "calendar-blank"], ["in_process", "gear"], ["localized", "check-circle"], ["on_hold", "pause-circle"],
] as const;
const columns = ["company", "scopeDescription", "regions", "status", "potential", "plannedLaunch", "lastUpdatedOn"] as const;
const pageButtons = ["table", "cards"] as const;
type Facet = "commodityTypeIds" | "regionIds" | "statusIds" | "potentials";
const snapshot = (query: LpsProjectQuery): Record<Facet, string[]> => ({
  commodityTypeIds:query.commodityTypeIds, regionIds:query.regionIds, statusIds:query.statusIds, potentials:query.potentials,
});
type Patch = Record<string, string | string[] | null>;

function PotentialBadge({ value }: { value: LpsPotential | null }) {
  const t = useTranslations("lpsProjects");
  return value
    ? <span className={`project-potential-badge project-potential-${value}`}><span className="project-potential-dot"/>{t(`levels.${value}`)}</span>
    : <span className="text-slate-500">{t("levels.none")}</span>;
}

function StageBadge({ status }: { status: LpsOperatorReference }) {
  const locale = useLocale();
  const tone = status.code==="localized" ? "border-green-200 bg-green-50 text-green-700"
    : status.code==="in_process" ? "border-blue-200 bg-blue-50 text-blue-700"
    : status.code==="on_hold" ? "border-slate-200 bg-slate-100 text-slate-700"
    : "border-slate-200 bg-slate-50 text-slate-600";
  return <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full border text-[11.5px] font-medium ${tone}`}>{operatorLpsName(status, locale)}</span>;
}

function CompanyName({ row }: { row: LpsProject }) {
  return row.manufacturerProfileId
    ? <Link className="project-company-link" to={`/companies/${row.manufacturerProfileId}`}>{row.company.name}</Link>
    : <span>{row.company.name}</span>;
}

function ProjectOverview({ overview, facets, query, change, clear }: {
  overview: LpsProjectOverview; facets: LpsProjectOverview; query: LpsProjectQuery; change: (patch: Patch) => void; clear: () => void;
}) {
  const t = useTranslations("lpsProjects"), locale = useLocale(), format = useFormat(), mobile=useSmallScreen();
  const groups = stages.map(([code, icon]) => {
    const status = (facets.statuses.find(s=>s.reference.code===code) ?? overview.statuses.find(s=>s.reference.code===code))?.reference;
    const buckets = overview.potentialByStatus.filter(x=>x.statusId===status?.id);
    const count = buckets.reduce((result, bucket)=>result+bucket.count, 0);
    return {code, icon, status, count, buckets};
  });
  const max = Math.max(1, ...groups.map(group=>group.count));
  const choose = (id: string, value?: LpsPotential) => change({statusIds:[id],potentials:value?[value]:null});
  const active = (id: string | undefined, level?: LpsPotential) => query.statusIds.length===1&&query.statusIds[0]===id
    && (level?query.potentials.length===1&&query.potentials[0]===level:!query.potentials.length);
  const definitions=<dl className="project-potential-guide text-xs">{LPS_POTENTIALS.map(level=><div key={level} className="contents"><dt><PotentialBadge value={level}/></dt><dd className="text-slate-600 leading-relaxed">{t(`definitions.${level}`)}</dd></div>)}</dl>;
  return <div id="op04-lps-summary" className="space-y-4"><div className="lps-dashboard" data-lps-dashboard="portfolio">
    <div id="op04-kpi-strip" className="lps-kpi-grid">
      <button type="button" className="lps-kpi-tile project-kpi" onClick={clear}>
        <span className="project-kpi-label"><span>{t("total")}</span><Icon name="stack"/></span><span className="kpi-number">{format.number(facets.totalEntries)}</span>
      </button>
      {groups.map(({code, icon, status, count})=><button key={code} type="button" className="lps-kpi-tile project-kpi" disabled={!status||!count} aria-pressed={active(status?.id)} onClick={()=>status&&choose(status.id)}>
        <span className="project-kpi-label"><span>{status?operatorLpsName(status, locale):t(`stages.${code}`)}</span><Icon name={icon}/></span>
        <span className="kpi-number">{format.number(count)}</span>
      </button>)}
      <button type="button" className="lps-kpi-tile project-kpi" data-op04-metric="investmentUsd" onClick={clear}>
        <span className="project-kpi-label"><span>{t("investment")}</span><Icon name="currency-dollar"/></span><span className="kpi-number">{t("investmentValue")}</span>
      </button>
      <button type="button" className="lps-kpi-tile project-kpi" data-op04-metric="newJobs" onClick={clear}>
        <span className="project-kpi-label"><span>{t("jobs")}</span><Icon name="users"/></span><span className="kpi-number">{t("jobsValue")}</span>
      </button>
    </div>
    <div className="lps-dashboard-lower">
      <div className="lps-dashboard-chart"><h3 className="font-heading text-[14.5px] font-bold text-slate-900">{t("progress")}</h3>
        <div id="op04-lps-stacked-chart" className="mt-4 space-y-3">{groups.map(({code,status,count,buckets})=>{
          const label=status?operatorLpsName(status,locale):t(`stages.${code}`);
          const segments=buckets.toSorted((a,b)=>[...LPS_POTENTIALS,null].indexOf(a.potential)-[...LPS_POTENTIALS,null].indexOf(b.potential));
          return <div className="lps-dashboard-stack" data-lps-portfolio-group={code} key={code}>
            <button type="button" className="project-stage-trigger" aria-pressed={active(status?.id)} disabled={!status||!count} onClick={()=>status&&choose(status.id)}>{label}</button>
            <div className="project-bar-track" onClick={mobile&&status?()=>choose(status.id):undefined}><div className="project-bar-fill" style={{width:`${100*count/max}%`,"--segment-count":segments.length} as CSSProperties}>
              {segments.map(({potential,count:amount})=><span key={potential??"none"} className={`project-bar-portion ${potential?`project-potential-${potential}`:"bg-slate-200 text-slate-700"}`} style={{width:`${100*amount/count}%`}}>
                <span aria-hidden={!!potential}>{format.number(amount)}</span>
                {!mobile&&potential&&status&&<button type="button" className="lps-stack-seg project-segment" aria-pressed={active(status.id,potential)} aria-label={t("segment",{stage:label,potential:t(`levels.${potential}`),count:format.number(amount)})} onClick={()=>choose(status.id,potential)}/>}
              </span>)}
            </div></div><span className="text-right text-xs font-semibold text-slate-600 tabular-nums">{format.number(count)}</span>
            {status&&<div className="project-touch-segments">{segments.flatMap(({potential,count:amount})=>potential?[<button key={potential} type="button" className={`project-touch-segment project-potential-${potential}`} aria-pressed={active(status.id,potential)} onClick={()=>choose(status.id,potential)}>
              <span className="project-potential-dot"/><span>{t(`levels.${potential}`)}</span><strong>{format.number(amount)}</strong>
            </button>]:[])}</div>}
          </div>;
        })}</div>
      </div>
      <div className="lps-dashboard-side">
        {mobile?<details className="mobile-lps-status-disclosure"><summary>{t("guide")} <Icon name="caret-down"/></summary>
          <div className="lps-status-definitions rounded-[9px] border border-border bg-slate-50/55 p-4">{definitions}</div>
        </details>:<div className="lps-status-definitions rounded-[9px] border border-border bg-slate-50/55 p-4">
          <h3 className="font-heading text-[14.5px] font-bold text-slate-900 mb-3">{t("guide")}</h3>{definitions}
        </div>}
      </div>
    </div>
  </div></div>;
}

function ProjectFilters({ query, facets, change, clear, cards, mobile }: {
  query: LpsProjectQuery; facets: LpsProjectOverview | null; change:(patch:Patch, reset?:boolean)=>void;
  clear:()=>void; cards:boolean; mobile:boolean;
}) {
  const t=useTranslations("lpsProjects"), legacy=useTranslations("lpsOperator"), locale=useLocale(), format=useFormat();
  const [draft,setDraft]=useState(query.q??"");
  const [previousQuery,setPreviousQuery]=useState(query.q);
  if(previousQuery!==query.q){setPreviousQuery(query.q);setDraft(query.q??"");}
  const [facetDraft,setFacetDraft]=useState<Record<Facet,string[]>|null>(null);
  const [sortDraft,setSortDraft]=useState<{sort:string;direction:string}|null>(null);
  const search=useEffectEvent((term:string)=>change({q:term||null}));
  // Preserve focus while search results update, and discard pending typing on unmount.
  useEffect(()=>{
    if(draft.trim()===(query.q??""))return;
    const timer=window.setTimeout(()=>search(draft.trim()),240);
    return()=>window.clearTimeout(timer);
  },[draft,query.q]);
  const labelFor = (ref: LpsOperatorReference | null) => ref?operatorLpsName(ref,locale):legacy("unknown");
  const optionsFor = (refs: Array<{ reference: LpsOperatorReference | null }> | undefined) =>
    refs?.map(({reference})=>({value:reference?.id??"unknown", label:labelFor(reference)}))??[];
  const filters = [
    {key:"commodityTypeIds",id:"type",label:t("commodityTypes"),options:optionsFor(facets?.commodityTypes)},
    {key:"regionIds",id:"region",label:t("regions"),options:optionsFor(facets?.regions)},
    {key:"statusIds",id:"stage",label:t("status"),options:optionsFor(facets?.statuses)},
    {key:"potentials",id:"potential",label:t("potential"),options:LPS_POTENTIALS.map(value=>({value,label:t(`levels.${value}`)}))},
  ] as const;
  const hasFilters=!!query.q||filters.some(filter=>query[filter.key].length)||query.commodityGroupIds.length>0||!!query.lastUpdatedFrom||!!query.lastUpdatedTo;
  const currentSort=sortDraft??query;
  const sort = (column: string) => {
    const value={sort:column,direction:currentSort.sort===column&&currentSort.direction==="asc"?"desc":"asc"};
    if(mobile&&facetDraft)setSortDraft(value);else change(value);
  };
  const searching=<form className="relative w-[220px] min-w-0 max-w-full" onSubmit={event=>{event.preventDefault();change({q:draft.trim()||null});}}>
    <Icon name="magnifying-glass" className="text-[15px] text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"/>
    <input id="op04-search-input" type="search" maxLength={200} value={draft} aria-label={t("search")} placeholder={t("placeholder")}
      className="w-full h-9 pl-9 pr-3 rounded-[8px] bg-white border border-border text-[13px] text-slate-900 placeholder:text-slate-400 shadow-xs"
      onChange={event=>setDraft(event.currentTarget.value)}/>
    <button className="sr-only" type="submit">{legacy("searchAction")}</button>
  </form>;
  const cancel=()=>{setFacetDraft(null);setSortDraft(null);};
  return <MobileFilterDrawer scope="op04" count={filters.filter(filter=>query[filter.key].length).length}
    search={searching} panelProps={{className:"space-y-2.5"}}
    onOpen={()=>{setFacetDraft(snapshot(query));setSortDraft({sort:query.sort,direction:query.direction});}}
    onApply={()=>{if(facetDraft)change({...facetDraft,...sortDraft});cancel();}}
    onCancel={cancel}
    onReset={()=>{setFacetDraft({commodityTypeIds:[],regionIds:[],statusIds:[],potentials:[]});setSortDraft({sort:"company",direction:"asc"});}}
  >{field=><>
    <div id="op04-filter-toolbar" className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-1 min-w-0 flex-wrap items-center gap-2">
        {field}
        {filters.map(filter=><Filter key={filter.id} id={`op04-${filter.id}`} label={filter.label} options={filter.options}
          value={(mobile&&facetDraft?facetDraft:query)[filter.key]} onChange={values=>{
            const next=values.map(String);
            if(mobile&&facetDraft)setFacetDraft({...facetDraft,[filter.key]:next});else change({[filter.key]:next});
          }}/>)}

      </div>
      <div className="flex items-center gap-2">
        <Choice id="op04-sort-select" value={currentSort.sort} prefix={t("sort")} options={columns.map(value=>({value,label:t(value)}))} onChange={value=>sort(String(value))}/>
        {!mobile&&<div className="view-toggle" role="group" aria-label={t("view")}>{pageButtons.map(view=><button key={view} type="button" className="lps-view-btn" aria-pressed={cards===(view==="cards")} onClick={()=>change({view},false)}><Icon name={view==="table"?"table":"squares-four"}/><span>{t(view)}</span></button>)}</div>}
      </div>
    </div>
    {!mobile&&hasFilters&&<div id="op04-filter-chips" className="flex flex-wrap items-center gap-2">
      {filters.flatMap(filter=>query[filter.key].map(value=>{
        const label=filter.options.find(option=>option.value===value)?.label??legacy("unknown");
        return <button key={`${filter.key}:${value}`} type="button" className="catalogue-extra-condition" onClick={()=>change({[filter.key]:query[filter.key].filter(item=>item!==value)})} aria-label={legacy("removeFilter",{label:filter.label,value:label})}>{label}<Icon name="x"/></button>;
      }))}
      <button type="button" id="op04-reset-btn" className="filter-btn" onClick={()=>{setDraft("");clear();}}>{legacy("clear")}</button>
      {query.q&&<span className="text-slate-500 text-xs">{t("searchFor",{term:query.q})}</span>}
      {query.lastUpdatedFrom&&<span className="text-slate-500 text-xs">{legacy("from")}: {format.date(query.lastUpdatedFrom)}</span>}
      {query.lastUpdatedTo&&<span className="text-slate-500 text-xs">{legacy("to")}: {format.date(query.lastUpdatedTo)}</span>}
    </div>}
  </>}</MobileFilterDrawer>;
}

export function LocalizationProjects({ query, items, total, overview, facets, pending, cards, change, clear, open, error }: {
  query: LpsProjectQuery; items: LpsProject[]; total?: number; overview:LpsProjectOverview|null; facets:LpsProjectOverview|null;
  pending:boolean; cards:boolean; change:(patch:Patch,reset?:boolean)=>void; clear:()=>void;
  open:(id:string,trigger:HTMLElement)=>void; error:ReactNode;
}) {
  const t=useTranslations("lpsProjects"), legacy=useTranslations("lpsOperator"), lps=useTranslations("lps"), locale=useLocale(), format=useFormat();
  const isMobile=useSmallScreen();
  const references=(values:LpsOperatorReference[])=>values.map(value=>operatorLpsName(value,locale)).join(", ")||"—";
  const openButton=(row:LpsProject)=><Button variant="outline" size="sm" onClick={event=>open(row.id,event.currentTarget)} aria-label={legacy("openDetails",{company:row.company.name})}>{legacy("details")}</Button>;
  const sort=(column:string)=>change({sort:column,direction:query.sort===column&&query.direction==="asc"?"desc":"asc"});
  const field=(row:LpsProject,column:typeof columns[number])=>{
    switch(column){
      case "company": return <div className="flex items-center gap-3"><CompanyLogo name={row.company.name}/><CompanyName row={row}/></div>;
      case "scopeDescription": return <><span className="text-slate-900 font-medium">{row.scopeDescription}</span><div className="text-xs text-slate-500">{references(row.commodityTypes)}</div></>;
      case "regions": return references(row.regions);
      case "status": return <StageBadge status={row.status}/>;
      case "potential": return <PotentialBadge value={row.potential}/>;
      case "plannedLaunch": return row.plannedLaunch==="TBD"?lps("tbd"):row.plannedLaunch??"—";
      case "lastUpdatedOn": return format.date(row.lastUpdatedOn);
    }
  };
  return <section data-screen="OP-04" id="view-op04" className="space-y-5">
    <div className="page-header flex flex-wrap items-center justify-between gap-4"><div><h1 className="page-title" id="op04-title">{t("title")}</h1><p id="op04-project-count" className="section-subtitle">{facets?t("count",{count:facets.totalEntries,total:format.number(facets.totalEntries)}):t("subtitle")}</p></div></div>
    {error}
    {overview&&facets&&<ProjectOverview overview={overview} facets={facets} query={query} change={change} clear={clear}/>}
    <ProjectFilters query={query} facets={facets} change={change} clear={clear} cards={cards} mobile={isMobile}/>
    <div className="imbc-card overflow-hidden"><div id="op04-data-container">
      {pending&&<p className="p-4 text-sm text-slate-600" role="status">{legacy("loading")}</p>}
      {!pending&&!error&&!items.length&&<p className="p-4 text-sm text-slate-600">{legacy("empty")}</p>}
      {!!items.length&&(cards||isMobile?<div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-3 p-3">
        {items.map(row=><article key={row.id} className="lps-row-trigger bg-white border border-border rounded-[10px] p-4 shadow-xs flex flex-col justify-between gap-3.5">
          <div className="flex flex-wrap items-start justify-between gap-3"><div>{field(row,"company")}<p className="text-xs text-slate-500">{field(row,"regions")}</p></div>{openButton(row)}</div>
          <div>{field(row,"scopeDescription")}</div>
          <div className="flex flex-wrap items-center gap-1.5">{field(row,"status")}{field(row,"potential")}</div>
          <div className="pt-2.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-1 text-xs text-slate-500 tabular-nums"><span>{t("plannedLaunch")}: {field(row,"plannedLaunch")}</span><span>{t("lastUpdatedOn")}: {field(row,"lastUpdatedOn")}</span></div>
        </article>)}</div>:<div className="w-full overflow-x-auto"><table className="lps-table w-full border-collapse text-left">
        <colgroup>{[15,18,16,13,11,10,10,7].map((width,index)=><col key={index} style={{width:`${width}%`}}/>)}</colgroup>
        <thead><tr className="border-b border-border bg-slate-50/80 text-[12px] font-medium text-slate-500">
          {columns.map(column=><th key={column} scope="col" className="py-3 px-4" aria-sort={query.sort===column?(query.direction==="asc"?"ascending":"descending"):"none"}><button className="inline-flex items-center gap-1.5 text-left" type="button" onClick={()=>sort(column)}>{t(column)}<SortGlyph direction={query.sort===column?query.direction:null}/></button></th>)}
          <th scope="col" className="py-3 px-4"><span className="sr-only">{legacy("details")}</span></th>
        </tr></thead><tbody className="divide-y divide-slate-100 text-[13px]">{items.map(row=><tr key={row.id} className="lps-row-trigger group hover:bg-slate-50/90 transition-colors">
          {columns.map(column=><td className="py-3.5 px-4 align-top break-words" key={column}>{field(row,column)}</td>)}<td className="py-3.5 px-4 text-right align-top">{openButton(row)}</td>
        </tr>)}</tbody></table></div>)}
      </div>{total!==undefined&&total>0&&<ProjectPagination query={query} total={total} change={change}/>}
    </div>
  </section>;
}

function ProjectPagination({query,total,change}:{query:LpsProjectQuery;total:number;change:(patch:Patch,reset?:boolean)=>void}) {
  const t=useTranslations("portal.ui"),format=useFormat();
  const page=Math.floor(query.offset/query.limit)+1,pages=Math.max(1,Math.ceil(total/query.limit));
  const range=query.offset<total?`${format.number(query.offset+1)}–${format.number(Math.min(query.offset+query.limit,total))}`:format.number(0);
  return <div id="op04-pagination" className="pagination px-4 py-3 border-t border-border bg-slate-50/70 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500">
    <div id="op04-count-summary" className="tabular-nums" role="status">{t("recordsRange",{range,total:format.number(total)})}</div>
    <div className="flex items-center gap-3"><div className="inline-flex items-center gap-1.5"><span>{t("perPage")}</span>
      <Choice id="op04-page-size" value={query.limit} options={[...new Set([...PAGE_SIZES,query.limit])].map(value=>({value,label:format.number(value)}))}
        onChange={value=>change({limit:value})}/>
    </div><div className="inline-flex items-center gap-1">
      <button className="filter-btn" type="button" disabled={page<=1} aria-label={t("previousPage")} onClick={()=>change({offset:String(Math.max(0,query.offset-query.limit))},false)}><Icon name="caret-left"/></button>
      <span id="op04-page-position" className="px-2 font-medium text-slate-800 tabular-nums">{format.number(page)} / {format.number(pages)}</span>
      <button className="filter-btn" type="button" disabled={page>=pages} aria-label={t("nextPage")} onClick={()=>change({offset:String(query.offset+query.limit)},false)}><Icon name="caret-right"/></button>
    </div></div>
  </div>;
}

export function ProjectDetails({ row, close, status }: { row:LpsProject|null; close:()=>void; status:ReactNode }) {
  const t=useTranslations("lpsProjects"), legacy=useTranslations("lpsOperator"), lps=useTranslations("lps"), locale=useLocale(), format=useFormat();
  const refs=(values:LpsOperatorReference[])=>values.map(ref=>operatorLpsName(ref,locale)).join(", ")||"—";
  return <Sheet open onOpenChange={value=>{if(!value)close();}}>
    <SheetContent showCloseButton={false} className="w-full overflow-y-auto sm:max-w-xl">
      <SheetHeader className="border-b border-border"><SheetTitle>{row?.company.name??legacy("details")}</SheetTitle><SheetDescription>{t("title")}</SheetDescription></SheetHeader>
      {status??(row?<dl className="grid grid-cols-2 gap-4 px-4 py-2">
        {([
          ["company",row.manufacturerProfileId?<CompanyName row={row}/>:<>{row.company.name}<p className="text-xs text-slate-500">{t("noProfile")}</p></>],
          ["scopeDescription",row.scopeDescription],["regions",refs(row.regions)],["commodityTypes",refs(row.commodityTypes)],
          ["status",<StageBadge status={row.status}/>],["potential",<PotentialBadge value={row.potential}/>],
          ["plannedLaunch",row.plannedLaunch==="TBD"?lps("tbd"):row.plannedLaunch??"—"],["lastUpdatedOn",format.date(row.lastUpdatedOn)],
        ] as const).map(([label,value])=><div key={label} className="min-w-0"><dt className="mb-1 text-xs text-slate-500">{t(label)}</dt><dd className="break-words">{value}</dd></div>)}
      </dl>:<p className="px-4" role="status">{legacy("loading")}</p>)}
      <div className="px-4"><SheetClose render={<Button variant="outline"/>}>{legacy("close")}</SheetClose></div>
    </SheetContent>
  </Sheet>;
}
