import { can, CATALOG_OVERVIEW_ROSTER_HEADER, catalogDownloadContext, catalogOverviewSchema, COMMODITY_GROUPS, type CatalogOverview, type CommodityGroup, type CatalogGroupValue, type ImbcAssessmentBand } from "@imbc/contracts";
import { type QueryClient, queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useLocale, useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { CommodityTypesPanel } from "./commodity-types-panel";
import { type CatalogAuthority, currentAuthority, readCatalog, useCatalogSessionInvalidated, useSessionSettled } from "@/features/catalog-downloads/session-proof";
import { useFormat } from "@/i18n/format";
import { ALL_UPDATE_STATUSES, catalogueInactiveShown } from "@/features/catalogue/catalogue-filters";
import { useRegionNames } from "@/features/catalogue/catalogue-labels";
import { catalogParsers, serializeCatalog } from "@/lib/catalog-params";
import { isRefreshing, keepPreviousWithin } from "@/lib/keep-previous";
import { meKey, useMe } from "@/lib/session";
import { ErrorState } from "@/portal/ui/error-state";
import { Filter } from "@/portal/ui/filter";
import { Icon } from "@/portal/ui/icon";
import { MobileFilterDrawer } from "@/portal/ui/mobile-filter-drawer";
import { Refreshing } from "@/portal/ui/refreshing";
import { useSmallScreen } from "@/portal/ui/use-small-screen";

import { useOverviewCounters } from "./use-overview-counters";
import { OperationalSummary } from "./operational-summary";
import { DirectorSummary } from "./director-summary";
import { AgarOverview } from "./agar-overview";
import { AssessmentBands } from "./assessment-bands";
import { MapLegend, MapStage, type RegionCount, RegionsList } from "./overview-map";
import { REGIONS } from "./region-codes";

type Criteria = {
  region: string[];
  group: CatalogGroupValue[];
  type: string[];
  /** «Оценка IMBC» (B12 от 03.12.2026): диапазоны; выбирать их могут только роли с `imbc_assessment.filter`. */
  assessment: ImbcAssessmentBand[];
  includeInactive: boolean;
};
const EMPTY: Criteria = { region: [], group: [], type: [], assessment: [], includeInactive: false };
/**
 * P2-09 (owner's decision 05.12.2026, as the prototype's `state.showInactive = false`): «Показать неактивные» lives in the
 * address, in the catalogue's format (OPR-05, `catalogue-filters.ts`): off by default and without a parameter — only active
 * and outdated companies (`updateStatus=active,outdated` goes to the API); on writes all three statuses and the API gets
 * no restriction. A reload or a new sign-in to the same address keeps it; an older `updateStatus=active,outdated` is off.
 * Owner's remarks 03.12.2026: region, group and type live there too, in the catalogue's keys, so Back, a copied link and a
 * return from another tab show the same overview.
 */
const OVERVIEW_KEYS = ["region", "group", "type", "assessment", "updateStatus"] as const;
/** The catalogue's parsers (`catalog-params.ts`): an unknown group or a malformed list is dropped, as in the catalogue. */
const fromAddress = (params: URLSearchParams): Criteria => ({
  region: catalogParsers.region.parseServerSide(params.get("region") ?? undefined),
  group: catalogParsers.group.parseServerSide(params.get("group") ?? undefined),
  type: catalogParsers.type.parseServerSide(params.get("type") ?? undefined),
  assessment: catalogParsers.assessment.parseServerSide(params.get("assessment") ?? undefined),
  includeInactive: catalogueInactiveShown(catalogParsers.updateStatus.parseServerSide(params.get("updateStatus") ?? undefined)),
});
/** Other keys of the address stay; the four overview keys are rewritten in the catalogue's format. */
const withCriteria = (params: URLSearchParams, value: Criteria) => {
  const next = new URLSearchParams(params);
  for (const key of OVERVIEW_KEYS) next.delete(key);
  for (const [key, item] of new URLSearchParams(addressFor(value))) next.set(key, item);
  return next;
};
/**
 * The last overview address of each account in this tab (memory only, not storage): the «Обзор» link has no query, so a
 * return from another tab restores the selection. Kept per query client (sign-out clears it with the cache); a sign-in or
 * sign-out is also a full page load and starts empty.
 */
const lastAddress = new WeakMap<QueryClient, Map<string, string>>();
const remembered = (client: QueryClient) => {
  let accounts = lastAddress.get(client);
  if (!accounts) lastAddress.set(client, accounts = new Map());
  return accounts;
};
/** The API request: off — active and outdated only, on — every status (no parameter, one cache entry with the base). */
const queryFor = (s: Criteria) => serializeCatalog({
  region: s.region, group: s.group, type: s.type, assessment: s.assessment, updateStatus: s.includeInactive ? [] : ["active", "outdated"],
});
/** The address and the catalogue links: off is the default (no parameter), on — all three statuses (P2-09). */
const addressFor = (s: Criteria) => serializeCatalog({
  region: s.region, group: s.group, type: s.type, assessment: s.assessment, updateStatus: s.includeInactive ? ALL_UPDATE_STATUSES : [],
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

/** First load: the overview's own cards in the portal skeleton (`F.skeletonCards`), not «Загрузка…». */
function OverviewSkeleton() {
  const t = useTranslations("portal.ui");
  const line = <span className="skeleton skeleton-line" />;
  return (
    <div className="space-y-4" role="status" aria-label={t("loading")} aria-busy="true" data-overview-skeleton="">
      <div className="overview-kpi-grid" aria-hidden="true">
        {Array.from({ length: 6 }, (_, index) => <div key={index} className="kpi-card skeleton-card min-h-[116px]">{line}{line}{line}</div>)}
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-[30fr_55fr_35fr] gap-4" aria-hidden="true">
        {Array.from({ length: 3 }, (_, index) => <div key={index} className="imbc-card skeleton-card min-h-[360px]">{line}{line}{line}{line}{line}</div>)}
      </div>
    </div>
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
  // A refused or expired session closes the view. A routine recheck of the same account (each return to the tab)
  // keeps the shown overview: its reads wait for the recheck instead of replacing the page with «Загрузка…».
  if (!session || invalidated) return overviewFrame(t("title"), t("subtitle"), <OverviewSkeleton />);
  const role = session.user.role;
  if ((role !== "operator" && role !== "observer" && role !== "director") || session.user.organizationType !== (role === "director" ? "imbc" : role) || !can(role, "dashboard.read") ||
    !session.gates.mfa || !session.gates.responsibility || session.gates.initialNdaRequired) {
    return overviewFrame(t("title"), t("subtitle"), <p role="alert">{common("error")}</p>);
  }
  const identity = catalogDownloadContext(session.user);
  const proof = client.getQueryState(meKey)?.dataUpdateCount ?? 0;
  return <OverviewWorkspace key={identity} role={role} authority={{ identity, proof }} />;
}

/**
 * The published projection changes on publications only: a return within five minutes reads the cache, later it rereads
 * in the background. Each overview read is a full projection check on the server (stand 04.12.2026: 0,2–1,4 s), so the
 * cache also keeps rereads from competing with the reads the user is waiting for.
 */
const OVERVIEW_FRESH_MS = 5 * 60_000;
/** Selections already seen survive a visit to another tab. */
const OVERVIEW_KEEP_MS = 15 * 60_000;

/**
 * One overview read. The key holds the account (`identity`), not the Me revision: a recheck of the same account does
 * not discard the cache. Each read still proves the current session (`readCatalog`): the count is taken when it starts.
 */
function overviewOptions(client: QueryClient, identity: string, role: OverviewRole, query: string, locale: string) {
  const params = new URLSearchParams(query);
  params.set("lang", locale);
  return queryOptions({
    queryKey: ["catalog", identity, "overview", role, query, locale],
    queryFn: async ({ signal }) => {
      // The AGAR summary does not depend on the filters: it comes with the nationwide answer only (OPR-31…34).
      const value = catalogOverviewSchema.parse(await readCatalog(client, currentAuthority(client, identity), `/v1/${role==="expert"?"sme/catalog-overview":"dashboard/overview"}?${params}`, signal,
        query ? { headers: { [CATALOG_OVERVIEW_ROSTER_HEADER]: "omit" } } : undefined));
      if (role !== "observer") return value;
      const { tier3Manufacturers: privateTierCount, ...visible } = value;
      void privateTierCount;
      return visible as CatalogOverview;
    },
    staleTime: OVERVIEW_FRESH_MS,
    gcTime: OVERVIEW_KEEP_MS,
  });
}

function useOverview(identity: string, role: OverviewRole, query: string, ready: boolean) {
  const client = useQueryClient();
  const locale = useLocale();
  // Owner's remarks 03.12.2026: a new selection keeps the shown numbers until its answer (same account only).
  return useQuery({ ...overviewOptions(client, identity, role, query, locale), enabled: ready, placeholderData: keepPreviousWithin(["catalog", identity, "overview", role]) });
}

export function OverviewWorkspace({ authority, role, lead }: { authority: CatalogAuthority; role: OverviewRole; lead?:ReactNode }) {
  const sme=useTranslations("smeTasks");
  const navigate = useNavigate();
  const t = useTranslations("portal.overview");
  const common = useTranslations("common");
  const fmt = useFormat();
  const locale = useLocale();
  const client = useQueryClient();
  const mobile = useSmallScreen();
  const ready = useSessionSettled(client);
  const { identity } = authority;
  // Названия регионов — из справочника `region`, как в каталоге (одно место, kk/ru/en).
  const regionNames = useRegionNames(authority, ready);
  const [params, setParams] = useSearchParams();
  // Optimistic selection (owner's remarks 03.12.2026): a click is drawn in the same frame, before the router has written
  // the address and long before any answer. The draft applies only while the address is still the one it was made from.
  const [draft, setDraft] = useState<{ from: string; value: Criteria } | null>(null);
  const addressed = draft && draft.from === params.toString() ? draft.value : fromAddress(params);
  // B12: the band cross-filter reveals who has which assessment — IMBC roles only (one place: `imbc_assessment.filter`).
  // Another role ignores a band in a copied address instead of asking the server for a refused selection.
  const canBand = can(role, "imbc_assessment.filter") !== null;
  const criteria = canBand ? addressed : { ...addressed, assessment: [] };
  const update = (change: (current: Criteria) => Criteria) => {
    const next = change(criteria);
    setDraft({ from: params.toString(), value: next });
    setParams(withCriteria(params, next), { replace: true, preventScrollReset: true });
  };
  const set = (next: Criteria) => update(() => next);
  // The «Обзор» link carries no query: restore this account's last selection once, on arrival.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    const saved = remembered(client).get(identity);
    if (saved && !OVERVIEW_KEYS.some((key) => params.has(key)))
      setParams((current) => withCriteria(current, fromAddress(new URLSearchParams(saved))), { replace: true, preventScrollReset: true });
  }, [client, identity, params, setParams]);
  const query = queryFor(criteria);
  const address = addressFor(criteria);
  useEffect(() => { if (restored.current) remembered(client).set(identity, address); }, [client, identity, address]);
  const [expandedRegions,setExpandedRegions]=useState(false);
  const [typesOpen, setTypesOpen] = useState(false);
  const snapshot = useRef<Criteria | null>(null);
  // Five fixed slots; equal queries share one cache entry and one request.
  const base = useOverview(identity, role, "", ready);
  const results = useOverview(identity, role, query, ready);
  // Each region bar compares the same group/type/activity criteria, independently of map selection.
  const regional = useOverview(identity, role, queryFor({ ...criteria, region: [] }), ready);
  // The share denominator follows the activity toggle, keeping all regions and products.
  const population = useOverview(identity, role, queryFor({ ...EMPTY, includeInactive: criteria.includeInactive }), ready);
  // Types of the current region and activity, without the group and type conditions: the top types highlight the chosen
  // group or types among them (Power BI cross-highlight, screen-23), and the all-types panel counts every type.
  const context = useOverview(identity, role, queryFor({ ...criteria, group: [], type: [] }), ready);
  // The assessment bands of the same selection without the band condition: a chosen band keeps the others' counts.
  // Without a chosen band this is the main query (one cache entry, no extra request).
  const banded = useOverview(identity, role, queryFor({ ...criteria, assessment: [] }), ready);
  const selected = results.data;
  const all = base.data;
  const patch = (diff: Partial<Criteria>) => update((value) => ({ ...value, ...diff }));
  const typeGroup = new Map(all?.production.types.map((row) => [row.code, row.group]));
  // Item 5 of 03.12.2026: a type outside the chosen groups would match nothing; choosing a group drops such types.
  const withGroups = (value: Criteria, group: CatalogGroupValue[]): Criteria => ({
    ...value, group, type: group.length ? value.type.filter((code) => { const owner = typeGroup.get(code); return owner!==undefined && group.includes(owner??"none"); }) : value.type,
  });
  const toggleRegion = (code: string) => update((value) => ({ ...value, region: toggle(value.region, code) }));
  const toggleGroup = (group: CatalogGroupValue) => update((value) => withGroups(value, toggle(value.group, group)));
  const toggleType = (type: string) => update((value) => ({ ...value, type: toggle(value.type, type) }));
  const toggleBand = (band: ImbcAssessmentBand) => update((value) => ({ ...value, assessment: toggle(value.assessment, band) }));
  // A pointer resting on a choice (or focus) prefetches its selection, so a click usually finds the answer in the cache.
  // At most one prefetch at a time and only the main answer: on the stand every overview read is a full projection
  // check, and parallel reads slowed the one the user waits for (04.12.2026).
  const intent = useRef<number | undefined>(undefined);
  const prefetching = useRef(false);
  useEffect(() => () => window.clearTimeout(intent.current), []);
  const prefetch = (next: (current: Criteria) => Criteria) => {
    window.clearTimeout(intent.current);
    if (!ready) return;
    intent.current = window.setTimeout(() => {
      const q = queryFor(next(criteria));
      if (prefetching.current || !q) return;
      prefetching.current = true;
      void client.prefetchQuery(overviewOptions(client, identity, role, q, locale)).finally(() => { prefetching.current = false; });
    }, 250);
  };
  const preview = {
    region: (code: string) => prefetch((value) => ({ ...value, region: toggle(value.region, code) })),
    group: (group: CommodityGroup) => prefetch((value) => withGroups(value, toggle(value.group, group))),
    type: (code: string) => prefetch((value) => ({ ...value, type: toggle(value.type, code) })),
    band: (band: ImbcAssessmentBand) => prefetch((value) => ({ ...value, assessment: toggle(value.assessment, band) })),
  };
  const drilldown = (filter: string) => {
    const params = new URLSearchParams(filter); if (role === "director" || role === "expert" || role === "administrator") params.set("register", "published");
    if(role==="operator" && !params.has("updateStatus")) params.set("updateStatus","active,outdated");
    return params.size ? "?" + params.toString() : "";
  };
  const href = (role === "administrator" ? "/admin/catalog" : "/catalog") + drilldown(address);
  const catalogLink = <Link className={`section-nav-btn${mobile ? " mobile-overview-catalogue" : ""}`} id="op01-catalogue-btn" to={href} data-selection-active={!!address}>
    <span>{address && selected ? t("filtered", { total: fmt.number(selected.total) }) : t("catalogue")}</span>
    <Icon name="arrow-right" className="text-[15px]" />
  </Link>;

  // P2-09: the base (all statuses) and the default selection (active only) are separate requests; a retry rereads every failed one.
  const retryFailed = () => { for (const result of [base, results, regional, population, context, banded]) if (result.isError) void result.refetch(); };
  if (!all && base.isError) return overviewFrame(t("title"), t("subtitle"), <ErrorState title={common("error")} onRetry={retryFailed} />,undefined,mobile,lead,sme("section"));
  if (!all) return overviewFrame(t("title"), t("subtitle"), <OverviewSkeleton />,undefined,mobile,lead,sme("section"));

  // SYS-07: пока справочник не ответил — «Загрузка…», кода без записи справочника — «—»; код данными не показывается.
  const regionName = (code: string) => regionNames.name(code) ?? (regionNames.ready ? "—" : common("loading"));
  const regionCounts = new Map(regional.data?.byRegion.map(({ region, count }) => [region, count]));
  const observed = new Set([...all.byRegion.map(({region})=>region),...criteria.region]);
  // Keep all mapped regions selectable at zero. Prefer the dictionary's observed alias when supplied.
  const geographicCodes = Object.values(REGIONS).flatMap(aliases=>aliases.filter(code=>observed.has(code)).length?aliases.filter(code=>observed.has(code)):aliases.slice(0,1));
  const regions: RegionCount[] = [...new Set([...geographicCodes,...observed])]
    .map((code) => ({ code, label: regionName(code), count: regionCounts.get(code) ?? 0 }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  // Item 7 of 03.12.2026: choices are the types the visible catalogue offers (prototype `COMMODITY_TYPES` from the
  // companies' products); the API leaves retired dictionary values out. A type from the address stays removable.
  const typesByCode = new Map(all.production.types.map((row) => [row.code, row]));
  for (const code of criteria.type) if (!typesByCode.has(code)) typesByCode.set(code, { code, label: code, group: null, count: 0 });
  const allTypes = [...typesByCode.values()];
  // Item 5: with a group chosen, the type filter offers that group's types (and keeps a chosen type to remove it).
  const groupCounts = context.data && new Map(context.data.production.groups.map(({ group, count }) => [group, count]));
  const typeCounts = context.data && new Map(context.data.production.types.map(({ code, count }) => [code, count]));
  const countsContext=context.data?.production;
  const remainderCount=countsContext ? Math.max(0,countsContext.products-countsContext.groups.reduce((n,row)=>n+row.count,0)) : undefined;
  const groupOptions=[
    ...COMMODITY_GROUPS.map(value=>({value,label:t("groupName",{group:value}),hint:t(`groups.${value}`),color:GROUP_COLOR[value],count:groupCounts?.get(value)??(groupCounts?0:undefined)})),
    ...((role==="operator" && !!remainderCount)||criteria.group.includes("none") ? [{value:"none",label:t("ungrouped"),count:remainderCount}] : []),
  ];
  const typeChoices = criteria.group.length ? allTypes.filter(({code,group}) => criteria.group.includes(group??"none") || criteria.type.includes(code)) : allTypes;
  const filters = (
    <div className="overview-filter-row">
      <div className="overview-filter-controls">
        {/* OPR-01, prototype `renderOp01*Options`: each choice shows its count of the visible projection read for this role,
            with the other facets applied and its own facet left open (regions: `regional`; groups and types: `context`). */}
        <Filter id="op01-region" label={t("region")} searchPlaceholder={t("findRegion")} selectAll
          options={regions.map(({ code, label, count }) => ({ value: code, label, count: regional.data ? count : undefined }))}
          value={criteria.region} onChange={(values) => patch({ region: values.map(String) })} />
        <Filter id="op01-group" label={t("group")} searchable={false} selectAll
          options={groupOptions}
          value={criteria.group} onChange={(values) => update((value) => withGroups(value, values.map(String).filter((v):v is CatalogGroupValue=>v==="none"||isGroup(v))))} />
        <Filter id="op01-type" label={t("type")} searchPlaceholder={t("findTypeOption")} selectAll
          options={typeChoices.map(({ code, label }) => ({ value: code, label, count: typeCounts?.get(code) ?? (typeCounts ? 0 : undefined) }))}
          value={criteria.type} onChange={(values) => patch({ type: values.map(String) })} />
        {!!address && !mobile && <button id="op01-reset-btn" type="button" className="filter-reset filter-reset-static" onClick={() => set(EMPTY)}>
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
  const refreshing = [results, regional, population, context, banded].some(isRefreshing);
  // Owner's remarks 03.12.2026 (item 6): a chosen group highlights its types; a chosen type highlights its group.
  const highlightGroups = criteria.group.length ? criteria.group.filter(isGroup)
    : [...new Set(criteria.type.map((code) => typeGroup.get(code)).filter((group): group is CommodityGroup => !!group))];
  return overviewFrame(t("title"), t("subtitle"), <>
    <MobileFilterDrawer scope="overview" desktopPanelClass="" count={criteria.region.length + criteria.group.length + criteria.type.length + criteria.assessment.length + Number(criteria.includeInactive)}
      search={mobile ? catalogLink : null} rowClassName="mobile-overview-actions" panelProps={{ className: "overview-filter-panel" }}
      onOpen={() => { snapshot.current = criteria; }} onApply={() => { snapshot.current = null; }}
      onCancel={() => { if (snapshot.current) set(snapshot.current); snapshot.current = null; }}
      onReset={() => set(EMPTY)}>{() => filters}</MobileFilterDrawer>
    {failed ? <ErrorState title={common("error")} onRetry={retryFailed} /> :
      !selected || !regional.data || !population.data ? <OverviewSkeleton /> : (
        <Refreshing busy={refreshing} className="space-y-5" data-overview-content="">
          <OverviewKpis operator={role === "operator"} data={selected} all={population.data.total} coverage={criteria.region.map(regionName)} query={drilldown(address)} />
          <div className="grid grid-cols-1 xl:grid-cols-[30fr_55fr_35fr] gap-4 items-stretch">
            {!mobile && (
              <section className="imbc-card p-5 flex flex-col">
                <div className="flex items-center justify-between gap-2 mb-3"><ChartHeading title={t("regionsTitle")} hint={t("regionsHint")} /></div>
                <RegionsList rows={regions} selected={criteria.region} toggle={toggleRegion} preview={preview.region} />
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
                :<MapStage rows={regions} total={population.data.total} selected={criteria.region} toggle={toggleRegion} preview={preview.region} mobile={false}/>}
              <MapLegend mobile={mobile} />
              {mobile&&<><p className="mobile-region-hint">{t("mobileRanking.hint")}</p><RegionsList rows={regions} selected={criteria.region} toggle={toggleRegion} collapsed={!expandedRegions}/>
                {regions.length>5&&<button type="button" className="button button--secondary mobile-region-disclosure" aria-controls="region-bars-list" aria-expanded={expandedRegions} onClick={()=>setExpandedRegions(!expandedRegions)}><span>{t(expandedRegions?"mobileRanking.collapse":"mobileRanking.expand",{count:fmt.number(regions.length)})}</span><Icon name="caret-down"/></button>}{unlocated}</>}
            </section>
            <CommodityGroups operator={role==="operator"} remainderSelected={criteria.group.includes("none")} toggleRemainder={()=>toggleGroup("none")} rows={selected.production.groups} total={selected.production.products} chosen={criteria.group.filter(isGroup)} implied={highlightGroups} toggle={toggleGroup} preview={preview.group} />
          </div>
          <CommodityTypes all={allTypes} rows={(highlightGroups.length || criteria.type.length) && context.data ? context.data.production.types : selected.production.types}
            chosen={criteria.type} groups={criteria.group} toggle={toggleType} preview={preview.type} open={typesOpen} setOpen={setTypesOpen}
            measured={context.isPlaceholderData ? undefined : context.data?.production.types}
            error={context.isError?<ErrorState title={common("error")} onRetry={()=>void context.refetch()}/>:null} apply={(types,catalogue)=>{ if(catalogue) void navigate("/catalog"+drilldown(addressFor({...criteria,type:types}))); else patch({type:types}); }} />
          {(banded.data ?? selected).assessment && <AssessmentBands data={(banded.data ?? selected).assessment!} total={(banded.data ?? selected).total}
            chosen={criteria.assessment} toggle={canBand ? toggleBand : undefined} preview={preview.band}
            error={banded.isError ? <ErrorState title={common("error")} onRetry={() => void banded.refetch()} /> : null} />}
          {all.agar && <AgarOverview data={all.agar} highlightScope={role==="operator"} publishedRegister={role==="director"||role==="expert"||role==="administrator"} publishedOnly={role==="observer"} />}
          {role === "director" ? <DirectorSummary authority={authority} ready={ready} /> : null}
          {role === "operator" ? <OperationalSummary /> : null}
          {/* Блок «Показатели реестра» убран: решение владельца 06.12.2026, флоу = прототип (отступление от OPR-32;
            * эндпоинт счётчиков на сервере остаётся). */}
        </Refreshing>
      )}
  </>, mobile ? undefined : catalogLink, mobile, lead, sme("section"));
}

function ChartHeading({ title, hint, children }: { title: string; hint: string; children?:ReactNode }) {
  return <div><h2 className="font-heading text-[15.5px] font-bold text-slate-900">{title}</h2>
    <p className="text-xs text-slate-500 mt-0.5">{hint}</p>{children}</div>;
}

/**
 * Owner's remarks 03.12.2026, item 1: the coverage tile keeps the size of the other KPIs. One region — its name, cut with
 * an ellipsis; several — «3 региона». The full list opens from the value (a button: mouse, Enter or Space; Escape closes).
 */
function CoverageValue({ regions }: { regions: string[] }) {
  const t = useTranslations("portal.overview");
  const fmt = useFormat();
  if (!regions.length) return <span className="overview-coverage-text">{t("nationwide")}</span>;
  const label = regions.length === 1 ? regions[0]! : t("coverageRegions", { count: regions.length, total: fmt.number(regions.length) });
  return (
    <Popover>
      <PopoverTrigger className="overview-coverage-trigger" aria-label={t("coverageOpen", { names: regions.join(", ") })}>
        <span className="overview-coverage-text">{label}</span>
        <Icon name="caret-down" className="text-[14px] shrink-0" />
      </PopoverTrigger>
      <PopoverContent align="start" className="overview-coverage-popover">
        <PopoverTitle className="text-xs font-semibold text-slate-900">{t("coverageListTitle")}</PopoverTitle>
        <ul className="overview-coverage-list">{regions.map((name) => <li key={name}>{name}</li>)}</ul>
      </PopoverContent>
    </Popover>
  );
}

function OverviewKpis({ operator, data, all, coverage, query }: { operator: boolean; data: CatalogOverview; all: number; coverage: string[]; query: string }) {
  const t = useTranslations("portal.overview");
  const fmt = useFormat();
  const pct = all ? t("percent", { value: fmt.decimal((100 * data.total / all).toFixed(1)) }) : "—";
  const grid = useOverviewCounters(operator, [data.total, data.production.products, data.production.types.length, data.siteSurveyed, all].join(":"), useLocale());
  const counter = (end: number, label = fmt.number(end), percent = false) => !operator || end <= 0 ? label : (
    <span className="overview-counter">
      <span>{label}</span>
      <span aria-hidden="true" data-count-to={end} data-count-percent={percent || undefined} />
    </span>
  );
  const addFilter = (key: string, value: string, more: Record<string, string> = {}) => {
    const params = new URLSearchParams(query);
    params.set(key, value);
    for (const [k, v] of Object.entries(more)) params.set(k, v);
    return `/catalog?${params}`;
  };
  const tiles = [
    { id: "region-name", label: t("coverage"), value: <CoverageValue regions={coverage} />, caption: t("coverageShare", { share: pct }), icon: "map-pin" },
    { id: "manufacturers", label: t("manufacturers"), value: <Link to={"/catalog"+query} aria-label={t("manufacturers")}>{counter(data.total)}</Link>, caption: t("currentSelection"), icon: "buildings" },
    { id: "listings", label: t("products"), value: counter(data.production.products), caption: t("verified"), icon: "stack" },
    { id: "types", label: t("types"), value: counter(data.production.types.length), caption: t("groupCount", { total: fmt.number(COMMODITY_GROUPS.length) }), icon: "squares-four" },
    // A-25 (OP-05, OBS-S06b): the same predicate as the catalogue filter «Обследование: Пройдено» — a current signed report;
    // the «Оценка IMBC» widget names its own, wider source.
    { id: "audited", label: t("audited"), value: <Link id="op01-audited-card" aria-label={t("showAudited")} to={addFilter("surveyed","true")}>{counter(data.siteSurveyed)}</Link>, caption: <span className="mt-1 flex flex-wrap items-center gap-1">
      {/* P2-03: the link is the 44 px touch area on a phone, the pill inside keeps the design's size. */}
      {data.tier3Manufacturers !== undefined && <Link id="kpi-tier3-badge" className="kpi-tier3-link inline-flex items-center"
        to={addFilter("productTier3", "true", { tier: "tier_3" })}><span className="inline-flex items-center px-2 py-0.5 rounded-full bg-blue-50 text-primary border border-blue-200/80 text-[11px] font-medium tabular-nums">{t("tier3", { total: fmt.number(data.tier3Manufacturers) })}</span></Link>}
    </span>, icon: "shield-check" },
    { id: "catalogue-share", label: t("share"), value: all ? counter(Math.round(1000 * data.total / all), pct, true) : pct, caption: t("shareOf", { total: fmt.number(all) }), icon: "chart-pie" },
  ];
  return (
    <div ref={grid} id="op01-kpi-grid" className="overview-kpi-grid">
      {tiles.map(({ id, label, value, caption, icon }) => <div key={id} data-kpi-drilldown={operator && (id === "manufacturers" || id === "audited") ? "" : undefined} className="kpi-card flex flex-col justify-between min-h-[116px] hover:border-slate-300 transition-colors">
        <div className="flex items-center justify-between gap-2">
          <span className="overview-kpi-label">{label}</span>
          <span className={`w-8 h-8 rounded-[8px] ${id==="listings"?"bg-violet-50 text-violet-600":id==="types"?"bg-sky-50 text-sky-600":id==="audited"?"bg-emerald-50 text-emerald-600":"bg-blue-50 text-primary"} flex items-center justify-center shrink-0`}><Icon name={icon} className="text-[17px]" /></span>
        </div>
        <div className="mt-2"><div id={`kpi-${id}`} data-cabinet-result={id==="manufacturers"?"dashboard-total":undefined} className={id === "region-name"
          ? "overview-coverage font-heading text-[22px] font-bold text-primary tracking-tight leading-snug"
          : "kpi-number text-[32px] font-bold text-slate-900 tabular-nums leading-none tracking-tight"}>{value}</div>
          <div className="text-xs text-slate-500 mt-1.5">{caption}</div>
        </div>
      </div>)}
    </div>
  );
}

function CommodityGroups({ operator, remainderSelected, toggleRemainder, rows, total, chosen, implied, toggle: select, preview }: {
  operator:boolean; remainderSelected:boolean; toggleRemainder:()=>void;
  rows: CatalogOverview["production"]["groups"]; total: number; chosen: CommodityGroup[];
  /** Groups of the chosen types when no group is chosen (item 6: a type highlights its group). */
  implied: CommodityGroup[];
  toggle: (value: CommodityGroup) => void; preview: (value: CommodityGroup) => void;
}) {
  const t = useTranslations("portal.overview");
  const fmt = useFormat();
  const counts = new Map(rows.map(({ group, count }) => [group, count]));
  const small=useSmallScreen();
  const [hover,setHover]=useState<string|null>(null);
  const Remainder = operator ? "button" : "div";
  const circumference = 2 * Math.PI * 66;
  const segments = COMMODITY_GROUPS.map((group, index) => ({
    group,
    count: counts.get(group) ?? 0,
    offset: COMMODITY_GROUPS.slice(0, index).reduce((n, g) => n + (counts.get(g) ?? 0), 0),
  }));
  // A-37 (OP-04, ADM-R04, OBS-S06a): listings without a commodity type or with a type outside A–E count in the total;
  // they are shown as their own labelled remainder, so the legend adds up to the number in the centre.
  const grouped = segments.reduce((n, { count }) => n + count, 0);
  const ungrouped = Math.max(0, total - grouped);
  const ungroupedShare = total ? Math.round(1000 * ungrouped / total) / 10 : 0;
  return (
    <section className="imbc-card p-5 flex flex-col justify-between">
      <ChartHeading title={t("groupsTitle")} hint={t("groupsHint")}>{small && <p className="mobile-group-hint">{t("mobileGroupHint")}</p>}</ChartHeading>
      <div className="flex items-center justify-center my-2.5 relative" onPointerLeave={()=>setHover(null)}>
        <svg width="166" height="166" viewBox="0 0 180 180" className="overflow-visible" aria-hidden="true">
          <g id="donut-slices-layer" transform="rotate(-90 90 90)">
            <circle cx="90" cy="90" r="66" fill="none" stroke="var(--muted)" strokeWidth="19" />
            {segments.filter(({ count }) => count > 0).map(({ group, count, offset }) => {
              const len = count / total * circumference;
              const visible = Math.max(0, len - 3.2);
              return <circle key={group} data-group-click={group} className="donut-slice" cx="90" cy="90" r="66" fill="none"
                stroke={GROUP_COLOR[group]} strokeWidth={implied.includes(group) ? 23 : 19} strokeDasharray={`${visible} ${circumference - visible}`}
                strokeDashoffset={-offset / total * circumference} onClick={() => select(group)} onPointerEnter={() => {if(operator)setHover(t("groupName",{group})+" · "+t(`groups.${group}`));preview(group);}} />;
            })}
            {ungrouped > 0 && <circle onClick={operator?toggleRemainder:undefined} onPointerEnter={operator?()=>setHover(t("ungrouped")):undefined} className={operator?"donut-slice":undefined} data-group-remainder="" cx="90" cy="90" r="66" fill="none" stroke="#94A3B8" strokeWidth="19"
              strokeDasharray={`${Math.max(0, ungrouped / total * circumference - 3.2)} ${circumference}`} strokeDashoffset={-grouped / total * circumference} />}
          </g>
        </svg>
        {operator && hover && <span role="tooltip" className="absolute bottom-full z-10 max-w-full rounded-md bg-slate-900 px-2 py-1 text-center text-xs text-white pointer-events-none">{hover}</span>}
        <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none px-4 text-center">
          <span id="donut-center-value" className="kpi-number text-[26px] font-bold text-slate-900 tabular-nums leading-none">{fmt.number(total)}</span>
          <span id="donut-center-label" className="text-[11px] text-slate-500 mt-1">{t("positions")}</span>
        </div>
      </div>
      <div id="donut-group-rows" className="space-y-1.5">
        {segments.map(({ group, count }) => {
          const active = chosen.includes(group), lit = implied.includes(group), caption = t(`groups.${group}`);
          const share = total ? Math.round(1000 * count / total) / 10 : 0;
          return (
            <button type="button" key={group} aria-pressed={active} data-overview-group={group} data-highlighted={lit || undefined} onClick={() => select(group)}
              onPointerEnter={() => preview(group)} onFocus={() => preview(group)}
              data-group-click={group} className={`group-row-btn w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[8px] border text-left transition-all cursor-pointer ${active ? "bg-primary-soft border-primary-border shadow-xs" : lit ? "bg-white border-primary-border" : "bg-white border-slate-200/75 hover:bg-slate-50 hover:border-slate-300"}${implied.length && !lit ? " opacity-55 hover:opacity-100" : ""}`}>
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
        {(ungrouped > 0 || (operator && remainderSelected)) && (
          <Remainder {...(operator?{type:"button" as const,onClick:toggleRemainder,"aria-pressed":remainderSelected}:{})} data-overview-group-remainder="" className="aria-pressed:bg-primary-soft aria-pressed:border-primary-border w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[8px] border border-dashed border-slate-200 bg-white text-left">
            <span className="flex items-center gap-2.5 min-w-0">
              {operator ? <span aria-hidden="true" className={`w-4 h-4 rounded-[4px] border flex items-center justify-center shrink-0 ${remainderSelected?"bg-primary border-primary text-white":"bg-white border-slate-300"}`}>{remainderSelected&&<Icon name="check" className="text-[10px]"/>}</span> : <span aria-hidden="true" className="w-4 h-4 shrink-0" />}
              <span aria-hidden="true" className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: "#94A3B8" }} />
              <span className="min-w-0"><span className="block text-xs font-semibold leading-tight text-slate-900">{t("ungrouped")}</span>
                <span className="block text-[11px] text-slate-500">{t("ungroupedHint")}</span></span>
            </span>
            <span className="text-right tabular-nums shrink-0"><strong className="block text-xs font-bold text-slate-900">{fmt.number(ungrouped)}</strong>
              <span className="block text-[10.5px] text-slate-400">{t("percent", { value: fmt.decimal(ungroupedShare.toFixed(1)) })}</span></span>
          </Remainder>
        )}
      </div>
    </section>
  );
}

/**
 * Top commodity types. Owner's remarks 03.12.2026, item 6 (Power BI cross-highlight, screen-23; prototype
 * `renderCommodityTypesGrid`): with a group chosen, the types of that group come first in full colour and the others are
 * dimmed; with types chosen, those are marked and the rest dimmed. `rows` are counted without the group and type
 * conditions, so a dimmed type keeps its real count for comparison.
 */
function CommodityTypes({ all, rows, chosen, groups, toggle: select, preview, open, setOpen, measured, error, apply }: { open:boolean; setOpen:(open:boolean)=>void; measured:ProductType[]|undefined; error:ReactNode; all: ProductType[]; rows: ProductType[]; chosen: string[]; groups: CatalogGroupValue[]; toggle: (value: string) => void; preview: (value: string) => void; apply: (types:string[],catalogue:boolean) => void }) {
  const t = useTranslations("portal.overview");
  const fmt = useFormat();
  const tally = new Map(measured?.map(row=>[row.code,row.count]));
  const inGroup = (group: CommodityGroup | null) => !groups.length || groups.includes(group??"none");
  const ranked = groups.length ? [...rows.filter(({ group }) => inGroup(group)), ...rows.filter(({ group }) => !inGroup(group))] : rows;
  const max = Math.max(1, ...ranked.map(({ count }) => count));
  const first = ranked.slice(0, 8);
  const top = [...first, ...all.filter(({ code }) => chosen.includes(code) && !first.some((row) => row.code === code)).map((type) => ({ ...type, count: rows.find(({ code }) => code === type.code)?.count ?? 0 }))];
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
            onPointerEnter={() => preview(code)} onFocus={() => preview(code)}
            data-dimmed={(chosen.length ? !chosen.includes(code) : !inGroup(group)) || undefined}
            className={`type-bar-row w-full text-left px-2.5 py-2 rounded-[8px] border transition-all cursor-pointer ${chosen.includes(code) ? "bg-primary-soft border-primary-border" : "bg-white border-transparent hover:bg-slate-50"}${(chosen.length ? !chosen.includes(code) : !inGroup(group)) ? " opacity-45 hover:opacity-95" : ""}`}>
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
