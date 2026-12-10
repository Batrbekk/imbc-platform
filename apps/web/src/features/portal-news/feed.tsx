import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocale, useTranslations } from "use-intl";
import { Link, useNavigate, useSearchParams } from "react-router";
import {
  PORTAL_NEWS_FACETS_MEDIA,
  portalNewsEntry,
  portalNewsList,
  type PortalNewsEntry,
  type Role,
} from "@imbc/contracts";
import { api } from "@/lib/api";
import { useMe, type Me } from "@/lib/session";
import { SettingsPanel } from "@/features/portal-notices/view";
import { DigestButton, DigestSummary } from "./digest";
import { useFormat } from "@/i18n/format";
import { Badge } from "@/portal/ui/badge";
import { CompanyLogo } from "@/portal/ui/logo";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { SearchInput } from "@/portal/ui/search-input";
import { MobileFilterDrawer } from "@/portal/ui/mobile-filter-drawer";
import { InlineReset } from "@/portal/ui/filter-chips";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { Filter } from "@/portal/ui/filter";
import { PeriodFilter } from "@/portal/ui/period-filter";
import { EmptyFiltered, EmptyState } from "@/portal/ui/empty-state";
import { SkeletonCards } from "@/portal/ui/skeleton";
import { ErrorState } from "@/portal/ui/error-state";
import { Pagination } from "@/portal/ui/pagination";
import { Panel } from "@/portal/ui/panel";
import { Icon } from "@/portal/ui/icon";
import { Button } from "@/portal/ui/button";
const cardClass =
  "bg-white border border-border hover:border-slate-300 hover:shadow-cardHover rounded-card p-4 shadow-xs transition-all flex flex-col justify-between gap-3.5";
export function NewsCard({ item: n, open }: { item: PortalNewsEntry; open: (id: string) => void }) {
  const t = useTranslations("portalNews"),
    format = useFormat();
  return (
    <article className={cardClass}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Badge
          label={t("triggers." + n.trigger)}
          tone={n.category === "products" ? "info" : n.category === "audits" ? "success" : "neutral"}
        />
        <time dateTime={n.publishedAt} className="text-xs text-slate-500 tabular-nums whitespace-nowrap">
          {format.dateNumeric(n.publishedAt)}, {format.time(n.publishedAt)}
        </time>
      </div>
      <div className="flex items-center gap-2.5 min-w-0">
        <CompanyLogo name={n.company?.name ?? "IMBC"} />
        <button
          type="button"
          data-fa="news-profile"
          data-fv={n.id}
          className="font-medium text-primary hover:underline text-[14px] text-left break-words"
          onClick={() => open(n.id)}
        >
          {n.company?.name ?? "IMBC"}
        </button>
      </div>
      <div className="flex-1">
        <h2 className="font-heading text-[16px] font-bold text-slate-900 leading-snug">{n.title}</h2>
        <p className="text-[13px] text-slate-600 mt-2 leading-relaxed">{n.body}</p>
      </div>
      <div className="pt-3 border-t border-slate-100">
        <button
          type="button"
          data-fa="news-profile"
          data-fv={n.id}
          onClick={() => open(n.id)}
          className="inline-flex items-center gap-2 h-9 px-4 rounded-[8px] bg-white hover:bg-slate-100 border border-border text-[13px] font-medium text-slate-700 transition-colors cursor-pointer"
        >
          <span>{t(n.trigger==="project"?"open":n.company ? (n.target === "products" ? "openProducts" : "openProfile") : "open")}</span>
          <Icon name="arrow-right" />
        </button>
      </div>
    </article>
  );
}
export function NewsPage() {
  const me = useMe({ revalidateSensitiveView: true }),
    t = useTranslations("portalNews");
  if (me.isError) return <p role="status">{t("denied")}</p>;
  if (!me.data) return <SkeletonCards />;
  const a = me.data.user;
  if (!["operator", "director", "observer"].includes(a.role)) return <p role="alert">{t("denied")}</p>;
  return <Feed key={a.id + ":" + a.organizationId + ":" + a.role} role={a.role} actor={a.id} me={me.data} />;
}
function Feed({ role, actor, me }: { role: Role; actor: string; me: Me }) {
  const t = useTranslations("portalNews"),
    lang = useLocale(),
    format = useFormat(),
    [params, setParams] = useSearchParams(),
    nav = useNavigate(),
    small = useSmallScreen(),
    [active, setActive] = useState<string | null>(null);
  const [sheet, setSheet] = useState<URLSearchParams | null>(null);
  const [digestOpen, setDigestOpen] = useState(false);
  const filterParams = sheet ?? params;
  const q = params.get("q") ?? "",
    encoded = params.toString(),
    fresh = useRef(encoded);
  const [entry, changeEntry] = useState({ from: q, text: q });
  const draft = entry.from === q ? entry.text : q;
  const setDraft = (text: string) => changeEntry({ from: q, text });
  useEffect(() => {
    fresh.current = encoded;
  }, [encoded]);
  useEffect(() => {
    if (draft === q) return;
    const h = setTimeout(() => {
      const p = new URLSearchParams(fresh.current);
      if (draft) p.set("q", draft);
      else p.delete("q");
      p.delete("offset");
      setParams(p, { replace: true });
    }, 250);
    return () => clearTimeout(h);
  }, [draft, q, setParams]);
  const limit = Number(params.get("limit")) || 20,
    offset = Number(params.get("offset")) || 0,
    category = filterParams.getAll("category"),
    trigger = filterParams.getAll("trigger"),
    company = filterParams.getAll("company");
  function update(changes: Record<string, string | string[]>) {
    const p = new URLSearchParams(fresh.current);
    p.delete("offset");
    for (const [k, vs] of Object.entries(changes)) {
      p.delete(k);
      for (const v of Array.isArray(vs) ? vs : [vs]) if (v) p.append(k, v);
    }
    fresh.current = p.toString();
    setParams(p);
  }
  function filterPatch(updates: Record<string, string | string[]>) {
    if (!sheet) {
      update(updates);
      return;
    }
    const next = new URLSearchParams(sheet);
    for (const [key, v] of Object.entries(updates)) {
      next.delete(key);
      for (const x of Array.isArray(v) ? v : [v]) if (x) next.append(key, x);
    }
    setSheet(next);
  }
  const filterCount = category.length + trigger.length + company.length + Number(!!(filterParams.get("from") || filterParams.get("to")));
  const search = new URLSearchParams(params);
  search.set("language", lang);
  const data = useQuery({
    queryKey: ["portal-news", "feed", actor, role, lang, encoded],
    queryFn: async ({ signal }) => portalNewsList.parse(await api("/v1/news?" + search.toString(), { signal, headers: { accept: PORTAL_NEWS_FACETS_MEDIA + ", application/json;q=0.9" } })),
    refetchInterval: 30000,
    retry: false,
  });
  const article = useQuery({
    queryKey: ["portal-news", "article", actor, role, lang, active],
    queryFn: async ({ signal }) =>
      portalNewsEntry.parse(await api("/v1/news/" + active + "?language=" + lang + (role==="operator"?"&projectLink=1":""), { signal })),
    enabled: !!active,
    refetchInterval: active ? 30000 : false,
    retry: false,
    staleTime: 0,
  });
  useEffect(() => {
    const n = article.data;
    if (
      role === "operator" &&
      active &&
      n?.id === active &&
      n.company && n.trigger!=="project" &&
      article.isFetchedAfterMount &&
      !article.isFetching &&
      !article.isError
    ) {
      nav("/companies/" + n.company.id + "?tab=" + (n.target ?? "about"));
    }
  }, [active, role, article.data, article.isFetchedAfterMount, article.isFetching, article.isError, nav]);
  const value = data.data,
    reset = () => {
      setDraft("");
      setParams({});
    };
  return (
    <section className="space-y-5" data-screen={role === "operator" ? "OP-07" : role + "-news"}>
      {/* OP-07: «Дайджест новостей» — только на платформе, без писем (предварительно, решение владельца 30.11.2026). */}
      <PortalPageTitle
        title={t("title")}
        subtitle={t("subtitle")}
        actions={role === "operator" ? <DigestButton actor={actor} onOpen={() => setDigestOpen(true)} /> : undefined}
      />
      {role === "operator" ? <DigestSummary actor={actor} onShow={(period) => update(period)} /> : null}
      {/* B-10: search, event type, company and period for every news reader — the observer and the director too. */}
      <MobileFilterDrawer
        scope="news"
        detailPages
        count={filterCount}
        desktopPanelClass="filter-panel space-y-2.5"
        search={<SearchInput value={draft} onChange={setDraft} placeholder={t("search")} />}
        onOpen={() => setSheet(new URLSearchParams(params))}
        onCancel={() => setSheet(null)}
        onApply={() => {
          if (sheet) update(Object.fromEntries(["category", "trigger", "company", "from", "to"].map((k) => [k, sheet.getAll(k)])));
          setSheet(null);
        }}
        onReset={() => setSheet(new URLSearchParams())}
      >
        {(searchBox) => (
          <div className="news-filter-toolbar">
            {searchBox}
            {/* Прототип: варианты «Тип события» — те же типы, что на карточках ленты (подпись `triggers`). */}
            <Filter
              id="news-category"
              label={t("category")}
              options={(value?.triggers ?? []).map((v) => ({
                value: v,
                label: t("triggers." + v),
              }))}
              value={trigger}
              onChange={(v) => filterPatch({ trigger: v.map(String), category: [] })}
            />
            <Filter
              id="news-company"
              label={t("company")}
              options={(value?.companies ?? []).map((c) => ({ value: c.id, label: c.name }))}
              value={company}
              onChange={(v) => filterPatch({ company: v.map(String) })}
            />
            <PeriodFilter
              scope="news"
              value={{ from: filterParams.get("from") ?? "", to: filterParams.get("to") ?? "" }}
              onChange={(v) => filterPatch(v)}
            />
            <span className="news-count text-xs text-slate-500 tabular-nums">
              {value && !data.isError ? t("count", { n: format.number(value.total) }) : ""}
            </span>
            <InlineReset
              scope="news"
              active={!!(filterCount || q)}
              onReset={() => (sheet ? setSheet(new URLSearchParams()) : reset())}
            />
          </div>
        )}
      </MobileFilterDrawer>
      {data.isError ? (
        <ErrorState title={t("error")} onRetry={() => void data.refetch()} />
      ) : !value ? (
        <SkeletonCards />
      ) : (
        <>
          {value.items.length ? (
            <div
              data-cabinet-result="news-feed"
              className={role === "operator" ? "grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5" : "admin-feed"}
            >
              {value.items.map((n) =>
                role === "operator" ? (
                  <NewsCard key={n.id} item={n} open={setActive} />
                ) : (
                  <article key={n.id} className="imbc-card admin-news-item">
                    <div className="admin-inline">
                      <Badge label={t("triggers." + n.trigger)} tone="info" />
                      <time dateTime={n.publishedAt}>{format.dateNumeric(n.publishedAt)}</time>
                    </div>
                    <h2>{n.title}</h2>
                    <p>{n.body}</p>
                    <footer className="editorial-heading">
                      <span>{n.company?.name ?? "IMBC"}</span>
                      <Button label={t("open")} small icon="arrow-right" onClick={() => setActive(n.id)} />
                    </footer>
                  </article>
                ),
              )}
            </div>
          ) : role === "operator" || filterCount || q ? (
            <div className="imbc-card" data-cabinet-result="news-feed">
              {/* B-35, C-32 (SYS-05): on a computer the one reset is in the toolbar (`InlineReset`); a phone keeps it here. */}
              <EmptyFiltered scope="news" title={t("empty")} subtitle={t("emptyHint")} onReset={small ? reset : undefined} />
            </div>
          ) : (
            // `newsFeed` прототипа: пустая лента наблюдателя и ГД без условий — без «Сбросить»; с условиями (B-10) — как у оператора.
            <div className="admin-feed" data-cabinet-result="news-feed">
              <EmptyState icon="newspaper" title={t("emptyFeed")} />
            </div>
          )}
          {/* У наблюдателя и ГД прототип выводит ленту без пагинации; она появляется, только если записей больше страницы. */}
          {/* SYS-05: no records — only the empty state; the card of a hidden pagination would leave an empty strip. */}
          {value.total > 0 && (role === "operator" || value.total > limit || offset > 0) && (
            <div className="imbc-card overflow-hidden">
              <Pagination
                scope="news"
                total={value.total}
                page={Math.floor(offset / limit) + 1}
                pageSize={limit}
                onPage={(n) => update({ offset: String((n - 1) * limit) })}
                onPageSize={(n) => update({ limit: String(n) })}
              />
            </div>
          )}
        </>
      )}
      {digestOpen ? <SettingsPanel me={me} focusDigest onClose={() => setDigestOpen(false)} /> : null}
      <Panel
        open={active !== null}
        onClose={() => setActive(null)}
        title={article.data && !article.isError ? article.data.title : t("title")}
        kind="news-preview"
        icon="newspaper"
        dirty={false}
      >
        {article.isError ? (
          <ErrorState title={t("error")} onRetry={() => void article.refetch()} />
        ) : !article.data || (article.isFetching && !article.isFetchedAfterMount) ? (
          <SkeletonCards cards={1} />
        ) : (
          <div className="space-y-4 editorial-preview">
            <Badge label={t("triggers." + article.data.trigger)} tone="info" />
            <div className="admin-secondary">
              {article.data.company?.name ?? "IMBC"}, {format.dateNumeric(article.data.publishedAt)}
            </div>
            <p>{article.data.body}</p>
            {role==="operator" && article.data.projectId && <Link className="section-nav-btn" to={"/lps/operator#project="+article.data.projectId}>{t("openProject")}<Icon name="arrow-right"/></Link>}
          </div>
        )}
      </Panel>
    </section>
  );
}
