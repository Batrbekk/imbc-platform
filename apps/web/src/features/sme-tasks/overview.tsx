import type { SmeTaskItem } from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
import type { Me } from "@/lib/session";
import { Button } from "@/portal/ui/button";
import { PortalPageTitle as PortalTitle } from "@/portal/ui/page-title";
import { EmptyState } from "@/portal/ui/empty-state";
import { ErrorState } from "@/portal/ui/error-state";
import { Icon } from "@/portal/ui/icon";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
import { OverviewWorkspace } from "@/features/operator-overview/operator-overview";
import { busyRetryDelay, retryBusyRead, useSmeClient } from "./client";
import { Primary, StateMark, TypeMark } from "./presentation";
export function SmeOverview({ me }: { me: Me }) {
  const client = useSmeClient(me),
    cache = useQueryClient(),
    nav = useNavigate(),
    small = useSmallScreen(),
    t = useTranslations("smeTasks"),
    common = useTranslations("common"),
    fmt = useFormat(),
    [busy, setBusy] = useState(false),
    [failure, failed] = useState(false);
  const q = useQuery({
      queryKey: [...client.key, "overview"],
      queryFn: ({ signal }) => client.overview(signal),
      gcTime: 0,
      refetchInterval: WORKFLOW_REFRESH_MS,
      retry: retryBusyRead,
      retryDelay: busyRetryDelay,
    }),
    d = q.isError ? undefined : q.data;
  async function claim(r: SmeTaskItem) {
    if (busy) return;
    setBusy(true);
    failed(false);
    try {
      await client.change(r, "claim");
    } catch {
      failed(true);
    } finally {
      await cache.invalidateQueries({ queryKey: client.key });
      setBusy(false);
    }
  }
  const kpis = d
    ? ([
        [t("unowned"), d.free, "tray", "/reviews?tab=free"],
        [t("working"), d.mine, "list-checks", "/reviews?tab=mine"],
        [t("lead.ddRequests"), d.pendingDiligence, "shield-check", "/imbc/due-diligence/tasks?status=pending"],
        [t("lead.unanswered"), d.unanswered, "envelope-simple", "/imbc/requests?direction=incoming&status=open"],
      ] as const)
    : [];
  const lead = (
    <>
      <PortalTitle title={t("lead.overview")} subtitle={t("lead.role")} />
      {q.isError ? (
        <ErrorState title={common("error")} onRetry={() => void q.refetch()} />
      ) : !d ? (
        <p role="status">{common("loading")}</p>
      ) : (
        <>
          <div className="sme-kpis">
            {kpis.map(([label, n, icon, to]) => (
              <button
                type="button"
                key={to}
                className="kpi-card sme-kpi"
                data-sme-selection={to}
                data-count={n}
                onClick={() => void nav(to)}
              >
                <span className="sme-kpi-head">
                  <span>{label}</span>
                  <span className="sme-kpi-icon">
                    <Icon name={icon} />
                  </span>
                </span>
                <strong className="kpi-value tabular-nums">{fmt.number(n)}</strong>
              </button>
            ))}
          </div>
          {failure ? <p role="alert">{t("saveError")}</p> : null}
          <div className="sme-columns">
            <section className="imbc-card sme-block">
              <header>
                <h2 className="section-title">{t("next")}</h2>
              </header>
              {d.upcoming.length ? (
                <ul className="sme-list task-upcoming">
                  {d.upcoming.map((r) => (
                    <li key={r.kind + r.id}>
                      <div className="sme-cell">
                        <strong>{r.company}</strong>
                        <div className="task-tags">
                          <TypeMark row={r} />
                          <StateMark row={r} />
                        </div>
                      </div>
                      <Primary
                        row={r}
                        own={client.id}
                        small={small}
                        compact
                        manager={false}
                        disabled={busy}
                        claim={() => void claim(r)}
                        details={() => void nav("/reviews?task=" + r.id + "&source=" + r.kind)}
                      />
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState variant="inline" title={t("empty")} />
              )}
            </section>
            <section className="imbc-card sme-block">
              <header>
                <h2 className="section-title">{t("lead.recent")}</h2>
              </header>
              {d.recent.length ? (
                <ul className="sme-list">
                  {d.recent.map((r) => (
                    <li key={r.id}>
                      <div className="sme-cell">
                        <strong>{r.company ?? r.subject}</strong>
                        {r.company ? <small>{r.subject}</small> : null}
                      </div>
                      <Button
                        small
                        label={t(small ? "lead.view" : r.kind === "due_diligence" ? "lead.run" : "lead.answer")}
                        onClick={() =>
                          void nav(
                            r.kind === "due_diligence"
                              ? "/imbc/due-diligence/tasks?task=" + r.id
                              : "/imbc/requests?inquiry=" + r.threadId,
                          )
                        }
                      />
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState variant="inline" title={t("lead.noItems")} />
              )}
            </section>
          </div>
        </>
      )}
    </>
  );
  return <OverviewWorkspace authority={client.authority} role="expert" lead={lead} />;
}
