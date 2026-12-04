import { directorSummarySchema } from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { useTranslations } from "use-intl";
import { type CatalogAuthority, readCatalog } from "@/features/catalog-downloads/session-proof";
import { useFormat } from "@/i18n/format";
import { keepPreviousWithin } from "@/lib/keep-previous";
import { ApiError } from "@/lib/api";
import { buttonClass } from "@/portal/ui/button";
import { ErrorState } from "@/portal/ui/error-state";
import { Icon } from "@/portal/ui/icon";
import { Property } from "@/portal/ui/property";
import { SkeletonCards } from "@/portal/ui/skeleton";

export function DirectorSummary({ authority, ready = true }: { authority: CatalogAuthority; ready?: boolean }) {
  const t = useTranslations("directorOverview"),
    common = useTranslations("common"),
    fmt = useFormat(),
    client = useQueryClient();
  const q = useQuery({
    queryKey: ["director-overview", authority.identity, authority.proof],
    gcTime: 0,
    // The overview stays on screen while Me is rechecked; this read waits for the recheck, then rereads under the new
    // proof and keeps the previous figures of the same account meanwhile (owner's remarks 03.12.2026).
    enabled: ready,
    placeholderData: keepPreviousWithin(["director-overview", authority.identity]),
    queryFn: async ({ signal }) =>
      directorSummarySchema.parse(await readCatalog(client, authority, "/v1/dashboard/director-summary", signal)),
  });
  if (q.error instanceof ApiError && [401, 403, 404].includes(q.error.status)) return null;
  const data = q.isError ? undefined : q.data;
  const number = (x: number | null) => (x === null ? "—" : fmt.number(x));
  const stat = (
    key: string,
    title: string,
    value: number | null,
    icon: string,
    fields: [string, number | null][],
    to?: string,
  ) => (
    <article className="imbc-card p-4 space-y-3 min-w-0" data-executive-metric={key}>
      <div className="flex items-start justify-between gap-2">
        <h3 className="font-heading font-semibold text-slate-900">
          {/* P1-02 (owner's decision 05.12.2026, designer's wave 2): the director has no inquiry register or correspondence;
              the tile keeps the counts and opens the audit of the inquiry events. */}
          {to ? (
            <Link to={to} className="hover:underline" data-executive-link={key}>
              {t(title)}
            </Link>
          ) : (
            t(title)
          )}
        </h3>
        <span className="text-primary shrink-0" aria-hidden="true">
          <Icon name={icon} />
        </span>
      </div>
      <div
        className="kpi-value"
        data-cabinet-result={key === "verification" ? "director-verification-total" : undefined}
      >
        {number(value)}
      </div>
      <div className="grid grid-cols-2 gap-3 pt-3 border-t border-border">
        {fields.map(([k, n]) => (
          <Property key={k} label={t(k)}>
            {number(n)}
          </Property>
        ))}
      </div>
    </article>
  );
  return (
    <div id="op01-director-summary">
      <section className="space-y-3" aria-labelledby="director-executive-title" data-executive-overview="">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="section-title" id="director-executive-title">
              {t("heading")}
            </h2>
            <p className="section-subtitle">{t("subtitle")}</p>
          </div>
          <Link to="/admin/audit" className={buttonClass()}>
            {t("audit")}
            <Icon name="arrow-right" />
          </Link>
        </div>
        {q.isError ? (
          <ErrorState title={common("error")} onRetry={() => void q.refetch()} />
        ) : !data ? (
          <SkeletonCards cards={3} />
        ) : (
          <div className="operational-summary-grid">
            {stat("verification", "companies", data.verification.total, "seal-check", [
              ["verified", data.verification.verified],
              ["unverified", data.verification.unverified],
            ])}
            {stat(
              "inquiries",
              "inquiries",
              data.inquiries.total,
              "envelope-simple",
              [
                ["waiting", data.inquiries.waiting],
                ["replied", data.inquiries.replied],
              ],
              "/admin/audit?categories=inquiries",
            )}
            {stat(
              "surveys",
              "surveyHistory",
              data.surveys.current === null || data.surveys.previous === null
                ? null
                : data.surveys.current + data.surveys.previous,
              "chart-line-up",
              [
                ["thisWeek", data.surveys.current],
                ["priorWeek", data.surveys.previous],
              ],
            )}
          </div>
        )}
      </section>
    </div>
  );
}
