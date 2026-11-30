// Решение владельца 30.11.2026 (delta v1.4, IMBC-07, EXT-02): администратор запускает синхронизацию Adata и
// e-Ondiris одной компании из меню строки каталога (`companyMenuItems` прототипа). Права проверяет сервер (GEN-08):
// запуск ставит задание worker в пределах квоты Adata, повторный запуск, пока задание идёт, сервер отклоняет.
// Шторка показывает итог и ошибку; ответа Adata в ней нет.
import { adminCompanySyncSchema, type AdminCompanySync } from "@imbc/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "use-intl";

import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { Badge, type BadgeTone } from "@/portal/ui/badge";
import { Button } from "@/portal/ui/button";
import { ErrorState } from "@/portal/ui/error-state";
import { Panel } from "@/portal/ui/panel";
import { Property } from "@/portal/ui/property";

export type CompanySyncTarget = { profileId: string; name: string };

const ADATA_TONE: Record<AdminCompanySync["adata"]["state"], BadgeTone> = {
  none: "neutral",
  queued: "info",
  polling: "info",
  received: "success",
  unavailable: "danger",
  not_configured: "warning",
  quota_exhausted: "warning",
};
const E_ONDIRIS_TONE: Record<AdminCompanySync["eOndiris"]["state"], BadgeTone> = {
  no_source: "neutral",
  pending: "info",
  applied: "success",
  deferred: "warning",
  ambiguous: "warning",
  no_profile: "neutral",
};
const KNOWN_ERRORS = ["sync_in_progress", "adata_quota_exhausted", "bin_invalid", "adata_scope_conflict", "forbidden", "not_found"] as const;
const POLL_MS = 5000;
const FAILED: ReadonlySet<string> = new Set(["unavailable", "not_configured", "quota_exhausted"]);

const companySyncKey = (profileId: string) => ["admin-company-sync", profileId] as const;

export function CompanySyncPanel({ target, onClose }: { target: CompanySyncTarget; onClose: () => void }) {
  const t = useTranslations("adminCompanySync"),
    common = useTranslations("common"),
    ui = useTranslations("portal.ui"),
    f = useFormat(),
    client = useQueryClient();
  const path = `/v1/admin/portal/manufacturers/${target.profileId}/sync`;
  const status = useQuery({
    queryKey: companySyncKey(target.profileId),
    queryFn: async ({ signal }) => adminCompanySyncSchema.parse(await api(path, { signal })),
    gcTime: 0,
    retry: false,
    // While the worker holds the job, the result is read again until it lands.
    refetchInterval: (query) => (query.state.data?.running ? POLL_MS : false),
  });
  const run = useMutation({
    mutationFn: async () => adminCompanySyncSchema.parse(await api(path, { method: "POST" })),
    onSuccess: (data) => client.setQueryData(companySyncKey(target.profileId), data),
    onError: () => void status.refetch(),
  });
  const data = status.data;
  const failure = run.error,
    errorCode = failure instanceof ApiError ? KNOWN_ERRORS.find((c) => c === failure.code) : undefined;
  const busy = run.isPending || !!data?.running;
  const when = (value: string | null) => (value ? f.dateTime(value) : "—");
  return (
    <Panel
      open
      kind="company-sync"
      icon="arrows-clockwise"
      title={t("title")}
      dirty={false}
      onClose={() => {
        if (!run.isPending) onClose();
      }}
      footer={
        <>
          <Button label={ui("close")} disabled={run.isPending} onClick={onClose} />
          <Button
            primary
            icon="arrows-clockwise"
            label={busy ? t("running") : t("start")}
            disabled={busy || !data}
            onClick={() => run.mutate()}
          />
        </>
      }
    >
      <div className="space-y-4" data-company-sync={target.profileId} data-running={data?.running ? "" : undefined}>
        <div>
          <strong className="wrap-anywhere" translate="no">
            {target.name}
          </strong>
          <p className="admin-secondary">{t("intro")}</p>
        </div>
        {status.isError && !data ? (
          <ErrorState onRetry={() => void status.refetch()} />
        ) : !data ? (
          <p role="status">{common("loading")}</p>
        ) : (
          <>
            <Property label="Adata">
              <span className="admin-inline">
                <Badge tone={ADATA_TONE[data.adata.state]} label={t(`adata.${data.adata.state}`)} />
              </span>
              <span className="admin-secondary block">
                {data.adata.completedAt
                  ? t("completedAt", { at: when(data.adata.completedAt) })
                  : data.adata.requestedAt
                    ? t("requestedAt", { at: when(data.adata.requestedAt) })
                    : t("never")}
              </span>
              {FAILED.has(data.adata.state) && (
                <span className="admin-error block" data-sync-failure={data.adata.failure ?? data.adata.state}>
                  {t(`failureHint.${data.adata.state as "unavailable" | "not_configured" | "quota_exhausted"}`)}
                </span>
              )}
            </Property>
            <Property label="e-Ondiris">
              <span className="admin-inline">
                <Badge tone={E_ONDIRIS_TONE[data.eOndiris.state]} label={t(`eOndiris.${data.eOndiris.state}`)} />
              </span>
              <span className="admin-secondary block">
                {data.eOndiris.observedAt ? t("observedAt", { at: when(data.eOndiris.observedAt) }) : t("eOndirisNoCopy")}
              </span>
            </Property>
            <Property label={t("lastRequested")}>{when(data.lastRequestedAt)}</Property>
            {data.running && (
              <p role="status" className="admin-secondary">
                {t("inProgress")}
              </p>
            )}
          </>
        )}
        {run.isError && (
          <p className="admin-error" role="alert">
            {t(`errors.${errorCode ?? "failed"}`)}
          </p>
        )}
        {run.isSuccess && !run.isPending && (
          <p role="status" className="admin-secondary">
            {t("queued")}
          </p>
        )}
      </div>
    </Panel>
  );
}
