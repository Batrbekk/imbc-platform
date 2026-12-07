// «Система и API → Справочники и интеграции»: карточка «Статус интеграций» прототипа (`integrations(true)` в
// `js/roles/admin.js`). Решение владельца 30.11.2026 (delta v1.4): ручной запуск по одной компании — в меню строки
// каталога, Adata по всем компаниям раз в квартал проверяет прогон worker. Решение владельца 06.12.2026: в строке
// Adata — кнопка прототипа «Запустить синхронизацию» по всем компаниям с окном подтверждения (`adata-bulk-sync.tsx`).
// Карточка показывает последний и следующий прогон и квоту Adata текущего периода.
import { adminIntegrationsSchema } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { useTranslations } from "use-intl";

import { useFormat } from "@/i18n/format";
import { api } from "@/lib/api";
import { useLiveRefresh, WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
import { Badge } from "@/portal/ui/badge";
import { ErrorState } from "@/portal/ui/error-state";
import { useSmallScreen } from "@/portal/ui/use-small-screen";

import { AdataBulkSync } from "./adata-bulk-sync";
import { bulkBlock, useAdataBulkPreview } from "./adata-bulk-sync-preview";

export function AdminIntegrations() {
  const t = useTranslations("adminIntegrations"),
    p = useTranslations("adminPortal"),
    common = useTranslations("common"),
    f = useFormat(),
    small = useSmallScreen(),
    hintId = useId();
  const q = useQuery({
    queryKey: ["admin", "integrations"],
    queryFn: async ({ signal }) => adminIntegrationsSchema.parse(await api("/v1/admin/portal/integrations", { signal })),
    gcTime: 0,
    retry: false,
  });
  const preview = useAdataBulkPreview();
  useLiveRefresh(true, WORKFLOW_REFRESH_MS, async () => {
    await Promise.all([
      q.refetch({ cancelRefetch: false, throwOnError: true }),
      preview.refetch({ cancelRefetch: false }),
    ]);
  });
  const d = q.data;
  const run = d?.quarterly.lastRun;
  const blocked = bulkBlock(preview.data);
  return (
    <section className="imbc-card admin-section" data-admin-integrations="" data-quarterly={d ? (d.quarterly.enabled ? "on" : "off") : undefined}>
      <header className="admin-card-title">
        <h2 className="section-title">{p("integrations")}</h2>
      </header>
      {q.isError && !d ? (
        <ErrorState onRetry={() => void q.refetch()} />
      ) : !d ? (
        <p role="status">{common("loading")}</p>
      ) : (
        <>
          {d.integrations.map((r) => (
            <div key={r.provider} className="admin-line">
              <div className="min-w-0">
                <div className="admin-inline">
                  <strong>{r.provider === "adata" ? "Adata" : "e-Ondiris"}</strong>
                  <Badge
                    tone={r.state === "accepted" ? "success" : r.state === "unavailable" ? "danger" : r.state === "working" ? "info" : "neutral"}
                    label={p("state." + r.state)}
                  />
                </div>
                <p className="admin-secondary">
                  {p("updated")}, {r.observedAt ? f.dateTime(r.observedAt) : "—"}
                </p>
                {r.provider === "adata" && (
                  <p className="admin-secondary" data-adata-allowance="">
                    {t("allowance", {
                      used: f.number(d.allowance.used),
                      limit: f.number(d.allowance.limit),
                      since: f.date(d.allowance.periodStart),
                    })}
                  </p>
                )}
                {r.provider === "adata" && !small && preview.isError && !preview.data && (
                  <div className="admin-secondary"><ErrorState onRetry={() => void preview.refetch()} /></div>
                )}
                {r.provider === "adata" && !small && blocked && (
                  <p className="admin-secondary" id={hintId} data-adata-bulk-hint={blocked}>
                    {t(`bulk.hint.${blocked}`)}
                  </p>
                )}
                {r.provider === "e_ondiris" && <p className="admin-secondary">{t("eOndirisDaily")}</p>}
              </div>
              {r.provider === "adata" && !small && <AdataBulkSync preview={preview} hintId={hintId} />}
            </div>
          ))}
          <div className="admin-line" data-quarterly-run="">
            <div className="min-w-0">
              <div className="admin-inline">
                <strong>{t("quarterly")}</strong>
                <Badge tone={d.quarterly.enabled ? "success" : "neutral"} label={t(d.quarterly.enabled ? "enabled" : "disabled")} />
              </div>
              <p className="admin-secondary" data-last-run="">
                {run
                  ? run.completedAt
                    ? t("lastRunDone", { started: f.dateTime(run.startedAt), done: f.dateTime(run.completedAt), queued: f.number(run.dispatched) })
                    : t("lastRunOpen", { started: f.dateTime(run.startedAt), queued: f.number(run.dispatched), remaining: f.number(run.remaining) })
                  : t("noRun")}
              </p>
              <p className="admin-secondary" data-next-run="">
                {d.quarterly.enabled ? t("nextRun", { at: f.dateTime(d.quarterly.nextRunAt) }) : t("nextRunOff")}
              </p>
              <p className="admin-secondary">{t("manualHint")}</p>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
