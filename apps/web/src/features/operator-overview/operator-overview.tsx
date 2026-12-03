import { can, catalogDownloadContext, catalogOverviewSchema, COMMODITY_GROUPS, type CatalogOverview, type CommodityGroup } from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useLocale, useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useCommodityDirectory } from "./use-commodity-directory";
import { CommodityTypesPanel } from "./commodity-types-panel";
import { type CatalogAuthority, readCatalog, useCatalogSessionInvalidated } from "@/features/catalog-downloads/session-proof";
import { useFormat } from "@/i18n/format";
import { serializeCatalog } from "@/lib/catalog-params";
import { meKey, useMe } from "@/lib/session";
import { ErrorState } from "@/portal/ui/error-state";
import { Filter } from "@/portal/ui/filter";
import { Icon } from "@/portal/ui/icon";
import { MobileFilterDrawer } from "@/portal/ui/mobile-filter-drawer";
import { useSmallScreen } from "@/portal/ui/use-small-screen";

import { OperationalSummary } from "./operational-summary";
import { DirectorSummary } from "./director-summary";
import { AgarOverview } from "./agar-overview";
import { MapLegend, MapStage, type RegionCount, RegionsList } from "./overview-map";
import { REGIONS } from "./region-codes";

type Criteria = {
  region: string[];
  group: CommodityGroup[];
  type: string[];
  includeInactive: boolean;
};
const EMPTY: Criteria = { region: [], group: [], type: [], includeInactive: true };
type LocalCriteria = Omit<Criteria, "includeInactive">;
/**
 * P2-09: «Показать неактивные» lives in the address, in the catalogue's format (OPR-05, delta v1.4): on by default and
 * without a parameter; off writes `updateStatus=active,outdated`. A reload or a new sign-in to the same address keeps it.
 */
const ACTIVE_ONLY = "active,outdated";
function strip(value: Criteria): LocalCriteria;
function strip(value: Partial<Criteria>): Partial<LocalCriteria>;
function strip(value: Partial<Criteria>): Partial<LocalCriteria> {
  const { includeInactive: ignored, ...rest } = value;
  void ignored;
  return rest;
}
const queryFor = (s: Criteria) => serializeCatalog({
  region: s.region, group: s.group, type: s.type, updateStatus: s.includeInactive ? [] : ["active", "outdated"],
});
const toggle = <T,>(items: T[], item: T) => items.includes(item) ? items.filter((v) => v !== item) : [...items, item];
const isGroup = (value: string): value is CommodityGroup => COMMODITY_GROUPS.some((group) => group === value);
const GROUP_COLOR: Record<CommodityGroup, string> = { A: "#2563EB", B: "#7C3AED", C: "#0EA5E9", D: "#F59E0B", E: "#10B981" };
type ProductType = CatalogOverview["production"]["types"][number];

function overviewFrame(title: string, subtitle: string, children: ReactNode, catalogue?: ReactNode, mobile = false, lead?:ReactNode, leadTitle?:string) {
  return (
    <section id="view-op01" data-screen={lead?"SME-01":"OP-01"} data-mobile-dashboard={mobile || undefined} className="space-y-5">
      <PageTitle title={title} />
      {lead?<div className="space-y-5" data-overview-lead="">{lead}</div>:null}
      <div className="page-header flex flex-wrap items-center justify-between gap-4">
        <div>{lead?<h2 className="section-title" data-manufacturer-dashboard-title="">{leadTitle}</h2>:<h1 className="page-title">{title}</h1>}<p className="section-subtitle">{subtitle}</p></div>
        {catalogue}
      </div>
      {children}
    </section>
  );
}

// Delta v1.4: the administrator reads the same published analytics under the own overview (other `/catalog` links
// of this screen lead to `/admin/catalog` through the role gate).
type OverviewRole = "operator" | "observer" | "director" | "expert" | "administrator";
export function PortalOverview() {
  const t = useTranslations("portal.overview");
  const common = useTranslations("common");
  const client = useQueryClient();
  const me = useMe({ revalidateSensitiveView: true });
  const invalidated = useCatalogSessionInvalidated(client);
  const session = me.data;
  if (me.isError) return overviewFrame(t("title"), t("subtitle"), <ErrorState title={common("error")} onRetry={() => void me.refetch()} />);
  if (!session || !me.isSuccess || me.fetchStatus !== "idle" || invalidated) {
    return overviewFrame(t("title"), t("subtitle"), <p role="status">{common("loading")}</p>);
  }
  const role = session.user.role;
  if ((role !== "operator" && role !== "observer" && role !== "director") || session.user.organizationType !== (role === "director" ? "imbc" : role) || !can(role, "dashboard.read") ||
    !session.gates.mfa || !session.gates.responsibility || session.gates.initialNdaRequired) {
    return overviewFrame(t("title"), t("subtitle"), <p role="alert">{common("error")}</p>);
  }
  const identity = catalogDownloadContext(session.user);
  const proof = client.getQueryState(meKey)?.dataUpdateCount ?? 0;
  return <OverviewWorkspace key={identity} role={role} authority={{ identity, proof }} />;
}

function useOverview(authority: CatalogAuthority, role: OverviewRole, query: string, enabled = true) {
  const client = useQueryClient();
  const locale = useLocale();
  const params = new URLSearchParams(query);
  params.set("lang", locale);
  return useQuery({
    queryKey: ["catalog", authority.identity, authority.proof, "overview", query, locale],
    queryFn: async ({ signal }) => {
      const value = catalogOverviewSchema.parse(await readCatalog(client, authority, `/v1/${role==="expert"?"sme/catalog-overview":"dashboard/overview"}?${params}`, signal));
      if (role !== "observer") return value;
      const { tier3Manufacturers: privateTierCount, ...visible } = value;
      void privateTierCount;
      return visible;
    },
    enabled,
    gcTime: 0,
  });
}

export function OverviewWorkspace({ authority, role, lead }: { authority: CatalogAuthority; role: OverviewRole; lead?:ReactNode }) {
  const sme=useTranslations("smeTasks");
  const navigate = useNavigate();
  const t = useTranslations("portal.overview");
  const common = useTranslations("common");
  const fmt = useFormat();
  const mobile = useSmallScreen();
  const [local, setLocal] = useState<LocalCriteria>(strip(EMPTY));
  const [params, setParams] = useSearchParams();
  const includeInactive = params.get("updateStatus") !== ACTIVE_ONLY;
  const criteria: Criteria = { ...local, includeInactive };
  const writeInactive = (value: boolean) => {
    if (value === includeInactive) return;
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (value) next.delete("updateStatus");
      else next.set("updateStatus", ACTIVE_ONLY);
      return next;
    }, { replace: true, preventScrollReset: true });
  };
  const set = (next: Criteria) => {
    setLocal(strip(next));
    writeInactive(next.includeInactive);
  };
  const [expandedRegions,setExpandedRegions]=useState(false);
  const [typesOpen, setTypesOpen] = useState(false);
  const snapshot = useRef<Criteria | null>(null);
  const query = queryFor(criteria);
  const base = useOverview(authority, role, "");
  const directory = useCommodityDirectory(authority, Boolean(base.data));
  const filtered = useOverview(authority, role, query, !!query);
  const results = query ? filtered : base;
  // Each region bar compares the same group/type/activity criteria, independently of map selection.
  const comparisonQuery = queryFor({ ...criteria, region: [] });
  const comparison = useOverview(authority, role, comparisonQuery, comparisonQuery !== query && !!comparisonQuery);
  // The share denominator follows the activity toggle, keeping all regions and products.
  const denominatorQuery = queryFor({ ...EMPTY, includeInactive: criteria.includeInactive });
  const denominator = useOverview(authority, role, denominatorQuery, denominatorQuery !== query && denominatorQuery !== comparisonQuery && !!denominatorQuery);
  const regional = !comparisonQuery ? base : comparisonQuery === query ? results : comparison;
  const population = !denominatorQuery ? base : denominatorQuery === query ? results : denominatorQuery === comparisonQuery ? regional : denominator;
  // The all-types panel removes just the type condition. Its bars still respect region, group and activity.
  const typesQuery = queryFor({...criteria,type:[]});
  const extraTypes = useOverview(authority, role,typesQuery,typesOpen && !["",query,comparisonQuery,denominatorQuery].includes(typesQuery));
  const typeCounts = !typesQuery ? base : typesQuery===query ? results : typesQuery===comparisonQuery ? regional : typesQuery===denominatorQuery ? population : extraTypes;
  const selected = results.data;
  const all = base.data;
  const patch = (diff: Partial<Criteria>) => {
    if (diff.includeInactive !== undefined) writeInactive(diff.includeInactive);
    const rest = strip(diff);
    if (Object.keys(rest).length) setLocal((value) => ({ ...value, ...rest }));
  };
  const toggleRegion = (code: string) => setLocal((value) => ({ ...value, region: toggle(value.region, code) }));
  const toggleGroup = (group: CommodityGroup) => setLocal((value) => ({ ...value, group: toggle(value.group, group) }));
  const toggleType = (type: string) => setLocal((value) => ({ ...value, type: toggle(value.type, type) }));
  const drilldown = (filter: string) => {
    const params = new URLSearchParams(filter); if (role === "director" || role === "expert" || role === "administrator") params.set("register", "published");
    return params.size ? "?" + params.toString() : "";
  };
  const href = (role === "administrator" ? "/admin/catalog" : "/catalog") + drilldown(query);
  const catalogLink = <Link className={`section-nav-btn${mobile ? " mobile-overview-catalogue" : ""}`} id="op01-catalogue-btn" to={href} data-selection-active={!!query}>
    <span>{query && selected ? t("filtered", { total: fmt.number(selected.total) }) : t("catalogue")}</span>
    <Icon name="arrow-right" className="text-[15px]" />
  </Link>;

  if (!all && base.isError) return overviewFrame(t("title"), t("subtitle"), <ErrorState title={common("error")} onRetry={() => void base.refetch()} />,undefined,mobile,lead,sme("section"));
  if (!all) return overviewFrame(t("title"), t("subtitle"), <p role="status">{common("loading")}</p>,undefined,mobile,lead,sme("section"));

  const regionName = (code: string) => {
    const id = Object.keys(REGIONS).find((key) => REGIONS[key]?.includes(code));
    return id ? t(`regions.${id}`) : code;
  };
  const regionCounts = new Map(regional.data?.byRegion.map(({ region, count }) => [region, count]));
  const observed = new Set([...all.byRegion.map(({region})=>region),...criteria.region]);
  // Keep all mapped regions selectable at zero. Prefer the dictionary's observed alias when supplied.
  const geographicCodes = Object.values(REGIONS).flatMap(aliases=>aliases.filter(code=>observed.has(code)).length?aliases.filter(code=>observed.has(code)):aliases.slice(0,1));
  const regions: RegionCount[] = [...new Set([...geographicCodes,...observed])]
    .map((code) => ({ code, label: regionName(code), count: regionCounts.get(code) ?? 0 }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  // Keep observed historical types in the selection even if they have since been retired.
  const typesByCode = new Map(all.production.types.map(row=>[row.code,row]));
  for(const entry of directory.data??[]) {
    const previous=typesByCode.get(entry.code);
    typesByCode.set(entry.code,{code:entry.code,label:entry.name,group:entry.parentCode&&isGroup(entry.parentCode)?entry.parentCode:previous?.group??null,count:previous?.count??0});
  }
  const allTypes=[...typesByCode.values()];
  const filters = (
    <div className="overview-filter-row">
      <div className="overview-filter-controls">
        <Filter id="op01-region" label={t("region")} options={regions.map(({ code, label }) => ({ value: code, label }))}
          value={criteria.region} onChange={(values) => patch({ region: values.map(String) })} />
        <Filter id="op01-group" label={t("group")} options={COMMODITY_GROUPS.map((value) => ({ value, label: `${t("groupName", { group: value })} · ${t(`groups.${value}`)}` }))}
          value={criteria.group} onChange={(values) => patch({ group: values.map(String).filter(isGroup) })} />
        <Filter id="op01-type" label={t("type")} options={allTypes.map(({ code, label }) => ({ value: code, label }))}
          value={criteria.type} onChange={(values) => patch({ type: values.map(String) })} />
        {!!query && !mobile && <button id="op01-reset-btn" type="button" className="filter-reset filter-reset-static" onClick={() => set(EMPTY)}>
          <Icon name="x" className="text-[14px]" /><span>{t("reset")}</span>
        </button>}
      </div>
      <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
        <button id="toggle-inactive-btn" type="button" role="switch" aria-checked={criteria.includeInactive} aria-label={t("inactive")} onClick={()=>patch({includeInactive:!criteria.includeInactive})}
          className={`relative inline-flex h-5 w-9 items-center rounded-full ${criteria.includeInactive?"bg-primary":"bg-slate-300"} transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-primary/25`}>
          <span id="toggle-inactive-thumb" className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${criteria.includeInactive?"translate-x-[18px]":"translate-x-[3px]"}`}/>
        </button>
        <span className="text-[13px] font-medium text-slate-700">{t("inactive")}</span>
      </label>
    </div>
  );

  const unlocated = selected?.unknownRegionCount !== undefined && selected.unknownRegionCount > 0 ? <p id="op01-unknown-region" className="text-[11px] text-slate-500 mt-3">{t("regionUnspecified",{count:fmt.number(selected.unknownRegionCount)})}</p> : null;
  const failed = [results, regional, population].find((result) => result.isError);
  return overviewFrame(t("title"), t("subtitle"), <>
    <MobileFilterDrawer scope="overview" desktopPanelClass="" count={criteria.region.length + criteria.group.length + criteria.type.length + Number(!criteria.includeInactive)}
      search={mobile ? catalogLink : null} rowClassName="mobile-overview-actions" panelProps={{ className: "overview-filter-panel" }}
      onOpen={() => { snapshot.current = criteria; }} onApply={() => { snapshot.current = null; }}
      onCancel={() => { if (snapshot.current) set(snapshot.current); snapshot.current = null; }}
      onReset={() => set(EMPTY)}>{() => filters}</MobileFilterDrawer>
    {failed ? <ErrorState title={common("error")} onRetry={() => void failed.refetch()} /> :
      !selected || !regional.data || !population.data ? <p role="status">{common("loading")}</p> : (
        <>
          <OverviewKpis data={selected} all={population.data.total} coverage={criteria.region.map(regionName).join(", ") || t("nationwide")} query={drilldown(query)} />
          <div className="grid grid-cols-1 xl:grid-cols-[30fr_55fr_35fr] gap-4 items-stretch">
            {!mobile && (
              <section className="imbc-card p-5 flex flex-col">
                <div className="flex items-center justify-between gap-2 mb-3"><ChartHeading title={t("regionsTitle")} hint={t("regionsHint")} /></div>
                <RegionsList rows={regions} selected={criteria.region} toggle={toggleRegion} />
                {/* Regions overlap; only the server can count profiles with no published region. */}
                {unlocated}
              </section>
            )}
            <section className={`imbc-card p-5 flex flex-col justify-between relative${mobile ? " mobile-region-card" : ""}`}>
              <div className="flex items-start justify-between gap-2 mb-1">
                <ChartHeading title={t(mobile?"regionsTitle":"map")} hint={t(mobile?"regionsHint":"mapHint")} />
                {!mobile && <span id="map-selection-pill" className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 text-[11px] font-medium whitespace-nowrap">
                  <Icon name="cursor-click" className="text-[13px]" />{t("multiselect")}
                </span>}
              </div>
              {mobile?<div className="mobile-region-graphic" role="img" aria-label={t("map")}><MapStage rows={regions} total={population.data.total} selected={criteria.region} toggle={toggleRegion} mobile/></div>
                :<MapStage rows={regions} total={population.data.total} selected={criteria.region} toggle={toggleRegion} mobile={false}/>}
              <MapLegend mobile={mobile} />
              {mobile&&<><p className="mobile-region-hint">{t("mobileRanking.hint")}</p><RegionsList rows={regions} selected={criteria.region} toggle={toggleRegion} collapsed={!expandedRegions}/>
                {regions.length>5&&<button type="button" className="button button--secondary mobile-region-disclosure" aria-controls="region-bars-list" aria-expanded={expandedRegions} onClick={()=>setExpandedRegions(!expandedRegions)}><span>{t(expandedRegions?"mobileRanking.collapse":"mobileRanking.expand",{count:fmt.number(regions.length)})}</span><Icon name="caret-down"/></button>}{unlocated}</>}
            </section>
            <CommodityGroups rows={selected.production.groups} total={selected.production.products} chosen={criteria.group} toggle={toggleGroup} />
          </div>
          <CommodityTypes all={allTypes} rows={selected.production.types} chosen={criteria.type}
            toggle={toggleType} open={typesOpen} setOpen={setTypesOpen} measured={directory.data?typeCounts.data?.production.types:undefined} error={directory.isError?<ErrorState title={common("error")} onRetry={()=>void directory.refetch()}/>:typeCounts.isError?<ErrorState title={common("error")} onRetry={()=>void typeCounts.refetch()}/>:null} apply={(types,catalogue)=>{ if(catalogue) void navigate("/catalog"+drilldown(queryFor({...criteria,type:types}))); else patch({type:types}); }} />
          {selected.agar && <AgarOverview data={selected.agar} publishedRegister={role==="director"||role==="expert"||role==="administrator"} publishedOnly={role==="observer"} />}
          {role === "director" ? <DirectorSummary authority={authority} /> : null}
          {role === "operator" ? <OperationalSummary /> : null}
          <RegistrySummary data={selected} query={drilldown(query)} />
        </>
      )}
  </>, mobile ? undefined : catalogLink, mobile, lead, sme("section"));
}

/** v1.4 requires these counters even though the approved main KPI panel omits them. */
function RegistrySummary({ data, query }: { data: CatalogOverview; query: string }) {
  const t = useTranslations("portal.overview");
  const dashboard = useTranslations("dashboard");
  const format = useFormat();
  const metrics = [
    { label: dashboard("unifiedRegister"), value: data.unifiedRegister, filter: ["unifiedRegister", "true"] as const },
    { label: dashboard("tier1"), value: data.tier.tier_1, filter: ["tier", "tier_1"] as const },
    { label: dashboard("tier2"), value: data.tier.tier_2, filter: ["tier", "tier_2"] as const },
    { label: dashboard("active"), value: data.updateStatus.active, filter: ["updateStatus", "active"] as const },
    { label: dashboard("outdated"), value: data.updateStatus.outdated, filter: ["updateStatus", "outdated"] as const },
    { label: dashboard("unresponsive"), value: data.updateStatus.unresponsive, filter: ["updateStatus", "unresponsive"] as const },
  ];
  return (
    <Collapsible className="imbc-card p-4">
      <CollapsibleTrigger className="registry-summary-trigger">
        <span>{t("registrySummary")}</span><Icon name="caret-down"/>
      </CollapsibleTrigger>
      {/* keepMounted: the tiles stay in the document while folded, as they did inside <details>. */}
      <CollapsibleContent keepMounted>
      <div className="registry-summary-grid mt-3">
        {metrics.map(({ label, value, filter }) => {
          const params = new URLSearchParams(query); params.set(filter[0], filter[1]);
          return <Link className="border border-border rounded-lg p-3" key={label} to={`/catalog?${params}`}>
            <span className="block text-xs text-slate-600">{label}</span><strong>{format.number(value)}</strong>
          </Link>;
        })}
      </div>
      <p className="text-xs text-slate-500 mt-3">{dashboard("generatedAt", { time: format.dateTime(data.generatedAt) })}</p>
      </CollapsibleContent>
    </Collapsible>
  );
}

function ChartHeading({ title, hint, children }: { title: string; hint: string; children?:ReactNode }) {
  return <div><h2 className="font-heading text-[15.5px] font-bold text-slate-900">{title}</h2>
    <p className="text-xs text-slate-500 mt-0.5">{hint}</p>{children}</div>;
}

function OverviewKpis({ data, all, coverage, query }: { data: CatalogOverview; all: number; coverage: string; query: string }) {
  const t = useTranslations("portal.overview");
  const fmt = useFormat();
  const pct = all ? t("percent", { value: fmt.decimal((100 * data.total / all).toFixed(1)) }) : "—";
  const addFilter = (key: string, value: string, more: Record<string, string> = {}) => {
    const params = new URLSearchParams(query);
    params.set(key, value);
    for (const [k, v] of Object.entries(more)) params.set(k, v);
    return `/catalog?${params}`;
  };
  const tiles = [
    { id: "region-name", label: t("coverage"), value: coverage, caption: t("coverageShare", { share: pct }), icon: "map-pin" },
    { id: "manufacturers", label: t("manufacturers"), value: <Link to={"/catalog"+query} aria-label={t("manufacturers")}>{fmt.number(data.total)}</Link>, caption: t("currentSelection"), icon: "buildings" },
    { id: "listings", label: t("products"), value: fmt.number(data.production.products), caption: t("verified"), icon: "stack" },
    { id: "types", label: t("types"), value: fmt.number(data.production.types.length), caption: t("groupCount", { total: fmt.number(COMMODITY_GROUPS.length) }), icon: "squares-four" },
    { id: "audited", label: t("audited"), value: <Link id="op01-audited-card" aria-label={t("showAudited")} to={addFilter("surveyed","true")}>{fmt.number(data.siteSurveyed)}</Link>, caption: <span className="mt-1 flex flex-wrap gap-1">
      {/* P2-03: the link is the 44 px touch area on a phone, the pill inside keeps the design's size. */}
      {data.tier3Manufacturers !== undefined && <Link id="kpi-tier3-badge" className="kpi-tier3-link inline-flex items-center"
        to={addFilter("productTier3", "true", { tier: "tier_3" })}><span className="inline-flex items-center px-2 py-0.5 rounded-full bg-blue-50 text-primary border border-blue-200/80 text-[11px] font-medium tabular-nums">{t("tier3", { total: fmt.number(data.tier3Manufacturers) })}</span></Link>}
    </span>, icon: "shield-check" },
    { id: "catalogue-share", label: t("share"), value: pct, caption: t("shareOf", { total: fmt.number(all) }), icon: "chart-pie" },
  ];
  return (
    <div id="op01-kpi-grid" className="overview-kpi-grid">
      {tiles.map(({ id, label, value, caption, icon }) => <div key={id} className="kpi-card flex flex-col justify-between min-h-[116px] hover:border-slate-300 transition-colors">
        <div className="flex items-center justify-between gap-2">
          <span className="overview-kpi-label">{label}</span>
          <span className={`w-8 h-8 rounded-[8px] ${id==="listings"?"bg-violet-50 text-violet-600":id==="types"?"bg-sky-50 text-sky-600":id==="audited"?"bg-emerald-50 text-emerald-600":"bg-blue-50 text-primary"} flex items-center justify-center shrink-0`}><Icon name={icon} className="text-[17px]" /></span>
        </div>
        <div className="mt-2"><div id={`kpi-${id}`} data-cabinet-result={id==="manufacturers"?"dashboard-total":undefined} className={id === "region-name"
          ? "font-heading text-[22px] font-bold text-primary tracking-tight leading-snug"
          : "kpi-number text-[32px] font-bold text-slate-900 tabular-nums leading-none tracking-tight"}>{value}</div>
          <div className="text-xs text-slate-500 mt-1.5">{caption}</div>
        </div>
      </div>)}
    </div>
  );
}

function CommodityGroups({ rows, total, chosen, toggle: select }: {
  rows: CatalogOverview["production"]["groups"]; total: number; chosen: CommodityGroup[];
  toggle: (value: CommodityGroup) => void;
}) {
  const t = useTranslations("portal.overview");
  const fmt = useFormat();
  const counts = new Map(rows.map(({ group, count }) => [group, count]));
  const small=useSmallScreen();
  const circumference = 2 * Math.PI * 66;
  const segments = COMMODITY_GROUPS.map((group, index) => ({
    group,
    count: counts.get(group) ?? 0,
    offset: COMMODITY_GROUPS.slice(0, index).reduce((n, g) => n + (counts.get(g) ?? 0), 0),
  }));
  return (
    <section className="imbc-card p-5 flex flex-col justify-between">
      <ChartHeading title={t("groupsTitle")} hint={t("groupsHint")}>{small && <p className="mobile-group-hint">{t("mobileGroupHint")}</p>}</ChartHeading>
      <div className="flex items-center justify-center my-2.5 relative">
        <svg width="166" height="166" viewBox="0 0 180 180" className="overflow-visible" aria-hidden="true">
          <g id="donut-slices-layer" transform="rotate(-90 90 90)">
            <circle cx="90" cy="90" r="66" fill="none" stroke="var(--muted)" strokeWidth="19" />
            {segments.filter(({ count }) => count > 0).map(({ group, count, offset }) => {
              const len = count / total * circumference;
              const visible = Math.max(0, len - 3.2);
              return <circle key={group} data-group-click={group} className="donut-slice" cx="90" cy="90" r="66" fill="none"
                stroke={GROUP_COLOR[group]} strokeWidth={chosen.includes(group) ? 23 : 19} strokeDasharray={`${visible} ${circumference - visible}`}
                strokeDashoffset={-offset / total * circumference} onClick={() => select(group)} />;
            })}
          </g>
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none px-4 text-center">
          <span id="donut-center-value" className="kpi-number text-[26px] font-bold text-slate-900 tabular-nums leading-none">{fmt.number(total)}</span>
          <span id="donut-center-label" className="text-[11px] text-slate-500 mt-1">{t("positions")}</span>
        </div>
      </div>
      <div id="donut-group-rows" className="space-y-1.5">
        {segments.map(({ group, count }) => {
          const active = chosen.includes(group), caption = t(`groups.${group}`);
          const share = total ? Math.round(1000 * count / total) / 10 : 0;
          return (
            <button type="button" key={group} aria-pressed={active} data-overview-group={group} onClick={() => select(group)}
              data-group-click={group} className={`group-row-btn w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[8px] border text-left transition-all cursor-pointer ${active ? "bg-primary-soft border-primary-border shadow-xs" : "bg-white border-slate-200/75 hover:bg-slate-50 hover:border-slate-300"}${chosen.length && !active ? " opacity-55 hover:opacity-100" : ""}`}>
              <span className="flex items-center gap-2.5 min-w-0">
                <span aria-hidden="true" className={`w-4 h-4 rounded-[4px] border flex items-center justify-center shrink-0 transition-colors ${active ? "bg-primary border-primary text-white" : "bg-white border-slate-300"}`}>
                  {active && <Icon name="check" className="text-[10px]" />}
                </span>
                <span aria-hidden="true" className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: GROUP_COLOR[group] }} />
                <span className="min-w-0"><span className={`block text-xs font-semibold leading-tight ${active ? "text-primary" : "text-slate-900"}`}>{t("groupName", { group })}</span>
                  <span className="block text-[11px] text-slate-500 truncate" title={caption}>{caption}</span></span>
              </span>
              <span className="text-right tabular-nums shrink-0"><strong className="block text-xs font-bold text-slate-900">{fmt.number(count)}</strong>
                <span className="block text-[10.5px] text-slate-400">{t("percent", { value: fmt.decimal(share.toFixed(1)) })}</span></span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function CommodityTypes({ all, rows, chosen, toggle: select, open, setOpen, measured, error, apply }: { open:boolean; setOpen:(open:boolean)=>void; measured:ProductType[]|undefined; error:ReactNode; all: ProductType[]; rows: ProductType[]; chosen: string[]; toggle: (value: string) => void; apply: (types:string[],catalogue:boolean) => void }) {
  const t = useTranslations("portal.overview");
  const fmt = useFormat();
  const tally = new Map(measured?.map(row=>[row.code,row.count]));
  const max = Math.max(1, ...rows.map(({ count }) => count));
  const top = [...rows.slice(0, 8), ...all.filter(({ code }) => chosen.includes(code) && !rows.slice(0, 8).some((row) => row.code === code)).map((type) => ({ ...type, count: rows.find(({ code }) => code === type.code)?.count ?? 0 }))];
  return (
    <section className="imbc-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <ChartHeading title={t("topTypes")} hint={t("topTypesHint")} />
        <button type="button" data-fa="commodity-types-open" data-fv="" id="op01-all-types-btn" className="inline-flex items-center gap-1.5 h-8 px-3 rounded-[7px] bg-slate-50 hover:bg-slate-100 border border-border text-xs font-medium text-primary transition-colors cursor-pointer whitespace-nowrap" onClick={()=>setOpen(true)}><span>{t("allTypes",{total:fmt.number(all.length)})}</span><Icon name="arrow-right" className="text-[14px]"/></button>
        {open&&<CommodityTypesPanel rows={all.map(row=>({...row,count:tally.get(row.code)??0}))} pending={!measured} error={error} selected={chosen} close={()=>setOpen(false)} apply={apply}/>}
      </div>
      {top.length ? <div id="commodity-types-grid" className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-2.5">
        {top.map(({ code, label, group, count }) => (
          <button key={code} data-type-bar={code} type="button" aria-pressed={chosen.includes(code)} onClick={() => select(code)}
            className={`type-bar-row w-full text-left px-2.5 py-2 rounded-[8px] border transition-all cursor-pointer ${chosen.includes(code) ? "bg-primary-soft border-primary-border" : "bg-white border-transparent hover:bg-slate-50"}`}>
            <span className="flex items-center justify-between gap-2 text-[13px] mb-1.5">
              <span className="flex items-center gap-2 min-w-0">
                <span aria-hidden="true" className={`w-4 h-4 rounded-[4px] border flex items-center justify-center shrink-0 ${chosen.includes(code) ? "bg-primary border-primary text-white" : "bg-white border-slate-300"}`}>{chosen.includes(code) && <Icon name="check" className="text-[10px]"/>}</span>
                <span className={`font-medium truncate ${chosen.includes(code) ? "text-primary" : "text-slate-800"}`} title={label}>{label}</span>
                {group && <span className="hidden sm:inline-flex items-center px-1.5 py-0.2 rounded text-[10px] font-medium bg-slate-100 text-slate-500">{t("groupName",{group})}</span>}
              </span><span className="font-semibold text-slate-900 tabular-nums shrink-0">{fmt.number(count)}</span>
            </span>
            <span className="block rounded-full h-2 bg-slate-100 overflow-hidden">
              <span className="block h-full rounded-full" style={{ width: `${count / max * 100}%`, backgroundColor: group ? GROUP_COLOR[group] : "var(--primary)" }} />
            </span>
          </button>
        ))}
      </div> : <p className="section-subtitle">{t("emptyTypes")}</p>}
    </section>
  );
}
