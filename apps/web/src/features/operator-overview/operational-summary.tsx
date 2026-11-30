// OP-01: нижний ряд обзора Оператора «Запросы / Подписки / Новости» — перенос `F.renderOperationalSummary`
// (`js/roles/operator.js:2738`). Данные — те же API, что у разделов: запросы (`/v1/inquiries`), подписки и история
// выгрузок (`/v1/catalog/subscriptions/*`), лента новостей (`/v1/news`). Права решает сервер (GEN-08): блок, который
// сервер не отдал, показывает пустое состояние, а не ошибку страницы.
import {
  catalogDownloadContext,
  portalInquiryListSchema,
  portalNewsList,
  type PortalInquiryRow,
  type PortalNewsEntry,
  type PortalSubscriptionView,
} from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { useLocale, useTranslations } from "use-intl";

import { ownerScope } from "@/features/export-subscriptions/api";
import { defaults as exportDefaults, readWorkspace } from "@/features/portal-exports/api";
import { useFormat } from "@/i18n/format";
import { api } from "@/lib/api";
import { allowed } from "@/features/portal-inquiries/client";
import { type Me, useMe } from "@/lib/session";
import { Badge } from "@/portal/ui/badge";
import { Icon } from "@/portal/ui/icon";

const ROW =
  "operational-summary-row w-full text-left rounded-[8px] border border-border px-3 py-2.5 hover:bg-slate-50 hover:border-slate-300 transition-colors cursor-pointer min-w-0 block";

function Head({ id, title, subtitle, cta, to }: { id: string; title: string; subtitle: string; cta: string; to: string }) {
  return (
    <div className="operational-mini-header">
      <div className="flex items-center justify-between gap-3">
        <h2 id={id} className="section-title">
          {title}
        </h2>
        <Link to={to} className="section-nav-btn">
          <span>{cta}</span>
          <Icon name="arrow-right" />
        </Link>
      </div>
      <p className="section-subtitle">{subtitle}</p>
    </div>
  );
}

function Stat({ value, label }: { value: number | null; label: string }) {
  const format = useFormat();
  return (
    <div className="min-w-0">
      <div className="font-heading text-[24px] font-bold leading-tight tabular-nums text-slate-900">
        {value === null ? "—" : format.number(value)}
      </div>
      <div className="text-[11px] leading-snug text-slate-500 mt-1">{label}</div>
    </div>
  );
}

const Quiet = ({ children }: { children: ReactNode }) => <p className="text-xs leading-relaxed text-slate-500">{children}</p>;

export function OperationalSummary() {
  const me = useMe().data;
  return me && me.user.role === "operator" && allowed(me) ? <Summary me={me} /> : null;
}

function Summary({ me }: { me: Me }) {
  const t = useTranslations("portal.overview.operational");
  const identity = catalogDownloadContext(me.user);
  return (
    <div id="op01-operational-summary" className="operational-summary-area" role="region" aria-label={t("region")}>
      <div className="operational-summary-grid grid grid-cols-1 lg:grid-cols-3 gap-4 items-stretch">
        <Requests me={me} identity={identity} />
        <Subscriptions me={me} identity={identity} />
        <News identity={identity} />
      </div>
    </div>
  );
}

function Requests({ me, identity }: { me: Me; identity: string }) {
  const t = useTranslations("portal.overview.operational");
  const inquiries = useTranslations("portalInquiries");
  const format = useFormat();
  const navigate = useNavigate();
  const context = catalogDownloadContext(me.user);
  const q = useQuery({
    queryKey: ["op01-inquiries", identity],
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) =>
      portalInquiryListSchema.parse(
        await api("/v1/inquiries?" + new URLSearchParams({ direction: "all", sort: "date", order: "desc", offset: "0", limit: "2" }), {
          signal,
          headers: { "x-imbc-inquiry-context": context },
        }),
      ),
  });
  const data = q.data;
  const waiting = data?.kpis.waiting ?? null,
    replied = data?.kpis.replied ?? null,
    total = data?.kpis.all ?? null;
  const shown = (waiting ?? 0) + (replied ?? 0);
  const segments = [
    { label: inquiries("open"), count: waiting ?? 0, color: "bg-primary" },
    { label: inquiries("received_reply"), count: replied ?? 0, color: "bg-lps-onTrack" },
  ];
  const name = (row: PortalInquiryRow) =>
    row.counterpartyName ?? row.profile?.organizationName ?? (row.counterparty === "imbc" ? "IMBC" : t("noManufacturer"));
  return (
    <section className="operational-mini-section flex flex-col gap-3 min-w-0" aria-labelledby="operational-requests-title">
      <Head id="operational-requests-title" title={t("requests")} subtitle={t("requestsHint")} cta={t("allRequests")} to="/operator/requests" />
      <div className="operational-summary-card imbc-card p-5 flex flex-col flex-1 gap-4 min-w-0" data-operational-card="requests">
        <div className="operational-summary-stats grid grid-cols-3 gap-3">
          <Stat value={waiting} label={inquiries("open")} />
          <Stat value={replied} label={inquiries("received_reply")} />
          <Stat value={total} label={inquiries("totalKpi")} />
        </div>
        <div
          className="operational-summary-bar flex h-1.5 rounded-full overflow-hidden bg-slate-100"
          role="img"
          aria-label={segments.map((s) => `${s.label}: ${format.number(s.count)}`).join(", ")}
        >
          {shown
            ? segments
                .filter((s) => s.count)
                .map((s) => (
                  <span key={s.label} className={s.color} style={{ width: `${(s.count / shown) * 100}%` }}
                    title={`${s.label}: ${format.number(s.count)}`} />
                ))
            : null}
        </div>
        <div className="space-y-2">
          {data?.items.length ? (
            data.items.slice(0, 2).map((row) => (
              <button key={row.id} type="button" className={ROW} data-fa="operational-request" data-fv={row.id}
                onClick={() => void navigate(`/operator/requests?inquiry=${row.id}`)}>
                <span className="flex items-start justify-between gap-3">
                  <span className="font-medium text-[13px] text-primary truncate">{name(row)}</span>
                  <span className="text-[11px] text-slate-500 tabular-nums whitespace-nowrap">{format.dateNumeric(row.createdAt)}</span>
                </span>
                <span className="flex items-center flex-wrap gap-1.5 mt-2">
                  {row.anonymous ? <Badge label={inquiries("private")} tone="info" /> : null}
                  <Badge label={inquiries(row.status)} tone={row.status === "received_reply" ? "success" : row.status === "open" ? "warning" : "neutral"} />
                </span>
              </button>
            ))
          ) : q.isPending ? (
            <p role="status" className="text-xs text-slate-500">{inquiries("loading")}</p>
          ) : (
            <Quiet>{t("requestsEmpty")}</Quiet>
          )}
        </div>
      </div>
    </section>
  );
}

function Subscriptions({ me, identity }: { me: Me; identity: string }) {
  const t = useTranslations("portal.overview.operational");
  const periods = useTranslations("exportSubscriptions.periods");
  const lang = useLocale();
  const navigate = useNavigate();
  const scope = ownerScope(me);
  const active = useQuery({
    queryKey: ["op01-subscriptions", identity, lang],
    enabled: !!scope,
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) =>
      readWorkspace(scope!, "subscriptions", { ...exportDefaults("subscriptions"), state: ["active"], limit: 2 }, signal, lang, true),
  });
  const history = useQuery({
    queryKey: ["op01-exports", identity, lang],
    enabled: !!scope,
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) => readWorkspace(scope!, "history", { ...exportDefaults("history"), limit: 1 }, signal, lang, true),
  });
  const items = (active.data?.items ?? []) as PortalSubscriptionView[];
  return (
    <section className="operational-mini-section flex flex-col gap-3 min-w-0" aria-labelledby="operational-subscriptions-title">
      <Head id="operational-subscriptions-title" title={t("subscriptions")} subtitle={t("subscriptionsHint")} cta={t("allSubscriptions")}
        to="/catalog/subscriptions" />
      <div className="operational-summary-card imbc-card p-5 flex flex-col flex-1 gap-4 min-w-0" data-operational-card="subscriptions">
        <div className="operational-summary-stats grid grid-cols-2 gap-3">
          <Stat value={active.data ? active.data.total : scope ? null : 0} label={t("activeSubscriptions")} />
          <Stat value={history.data ? history.data.total : scope ? null : 0} label={t("exports90")} />
        </div>
        <div className="space-y-2">
          {items.length ? (
            items.slice(0, 2).map((row) => (
              <button key={row.id} type="button" className={ROW} data-fa="operational-subscriptions" data-fv="subscriptions"
                onClick={() => void navigate("/catalog/subscriptions")}>
                <span className="block font-medium text-[13px] text-primary truncate">{row.name}</span>
                <span className="flex items-center justify-between gap-2 mt-1.5">
                  <span className="text-xs text-slate-500">{periods(row.period)}</span>
                  <Badge label={row.format.toUpperCase()} />
                </span>
              </button>
            ))
          ) : active.isPending && scope ? (
            <p role="status" className="text-xs text-slate-500">{t("loading")}</p>
          ) : (
            <Quiet>{t("subscriptionsEmpty")}</Quiet>
          )}
        </div>
      </div>
    </section>
  );
}

function News({ identity }: { identity: string }) {
  const t = useTranslations("portal.overview.operational");
  const format = useFormat();
  const lang = useLocale();
  const navigate = useNavigate();
  const q = useQuery({
    queryKey: ["op01-news", identity, lang],
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) =>
      portalNewsList.parse(await api("/v1/news?" + new URLSearchParams({ language: lang, offset: "0", limit: "3" }), { signal, passive: true })),
  });
  const open = (n: PortalNewsEntry) =>
    void navigate(n.company ? `/companies/${n.company.id}${n.target && n.target !== "about" ? `?tab=${n.target}` : ""}` : "/news");
  return (
    <section className="operational-mini-section flex flex-col gap-3 min-w-0" aria-labelledby="operational-news-title">
      <Head id="operational-news-title" title={t("news")} subtitle={t("newsHint")} cta={t("allNews")} to="/news" />
      <div className="operational-summary-card imbc-card p-5 flex flex-col flex-1 gap-4 min-w-0" data-operational-card="news">
        <div className="space-y-2">
          {q.data?.items.length ? (
            q.data.items.slice(0, 3).map((n) => (
              <button key={n.id} type="button" className={ROW} data-fa="operational-news" data-fv={n.id} onClick={() => open(n)}>
                <span className="flex items-start gap-2">
                  <span className={`w-1.5 h-1.5 rounded-full mt-1.5 shrink-0 ${n.category === "products" ? "bg-primary" : n.category === "audits" ? "bg-lps-onTrack" : "bg-slate-400"}`} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-start justify-between gap-2">
                      <span className="font-medium text-[13px] text-primary truncate">{n.company?.name ?? "IMBC"}</span>
                      <span className="text-[11px] text-slate-500 tabular-nums whitespace-nowrap">{format.dateNumeric(n.publishedAt)}</span>
                    </span>
                    <span className="block text-xs text-slate-500 truncate mt-1" title={n.title}>{n.title}</span>
                  </span>
                </span>
              </button>
            ))
          ) : q.isPending ? (
            <p role="status" className="text-xs text-slate-500">{t("loading")}</p>
          ) : (
            <Quiet>{t("newsEmpty")}</Quiet>
          )}
        </div>
      </div>
    </section>
  );
}
