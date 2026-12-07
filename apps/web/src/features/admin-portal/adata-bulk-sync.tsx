// Решение владельца 06.12.2026 (IMBC-07, EXT-02): кнопка «Запустить синхронизацию» Adata в строке Adata карточки
// «Статус интеграций» (`integrations(true)` и `desktopButton('sync', …)` прототипа, `js/roles/admin.js`). Перед
// запуском — окно подтверждения прототипа (`confirm()`, шторка `alert` вида `admin-confirmation`): сколько компаний
// будет проверено, остаток квоты после запуска и предупреждение о квоте заказчика. Число и права пересчитывает сервер
// (GEN-08): если оно изменилось — 409, окно показывает новое число. Как и все кнопки прототипа `desktopButton`, на
// телефоне кнопки нет.
import { adminAdataBulkSyncResultSchema, type AdminAdataBulkSyncPreview } from "@imbc/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { Button } from "@/portal/ui/button";
import { Panel } from "@/portal/ui/panel";
import { Property } from "@/portal/ui/property";
import { toast } from "@/portal/ui/toast-store";

import { ADATA_BULK_SYNC_PATH as PATH, bulkBlock, type useAdataBulkPreview } from "./adata-bulk-sync-preview";

export function AdataBulkSync({
  preview,
  hintId,
}: {
  preview: ReturnType<typeof useAdataBulkPreview>;
  hintId: string;
}) {
  const t = useTranslations("adminIntegrations.bulk"),
    f = useFormat(),
    client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState("");
  const [changed, setChanged] = useState(false);
  const [shown, setShown] = useState<AdminAdataBulkSyncPreview>();
  const [readFailed, setReadFailed] = useState(false);
  const generation = useRef(0), submitting = useRef(false);
  const refresh = async () => {
    const id = ++generation.current;
    setShown(undefined);
    setReadFailed(false);
    const next = await preview.refetch();
    if (id !== generation.current) return;
    if (next.isError || !next.data) setReadFailed(true);
    else setShown(next.data);
  };
  const run = useMutation({
    mutationFn: async (input: { expectedCount: number; confirmation: string; key: string }) =>
      adminAdataBulkSyncResultSchema.parse(
        await api(PATH, {
          method: "POST",
          json: { expectedCount: input.expectedCount, confirmation: input.confirmation },
          headers: { "Idempotency-Key": input.key },
        }),
      ),
    onSuccess: (result) => {
      setOpen(false);
      toast(t("started", { total: f.number(result.queued) }));
      void client.invalidateQueries({ queryKey: ["admin", "integrations"] });
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === "adata_bulk_count_changed") {
        // The server counted another number: show it; the next confirmation is a new request.
        setChanged(true);
        setKey(crypto.randomUUID());
        void refresh();
      }
    },
    onSettled: () => { submitting.current = false; },
  });
  const data = open ? shown : preview.data;
  const blocked = bulkBlock(data);
  const start = () => {
    run.reset();
    setChanged(false);
    setKey(crypto.randomUUID());
    setOpen(true);
    // The window shows the server's current number, not the one read with the card.
    void refresh();
  };
  const close = () => {
    if (!submitting.current) { generation.current++; setOpen(false); }
  };
  const failure = run.isError && !(run.error instanceof ApiError && run.error.code === "adata_bulk_count_changed");
  return (
    <>
      <div className="admin-toolbar">
        <Button
          small
          icon="arrows-clockwise"
          label={t("run")}
          data-fa="admin-sync"
          data-fv="adata"
          disabled={!preview.data || !!bulkBlock(preview.data)}
          aria-describedby={blocked ? hintId : undefined}
          onClick={start}
        />
      </div>
      <Panel
        open={open}
        alert
        icon="shield-check"
        kind="admin-confirmation"
        title={t("run")}
        dirty={false}
        onClose={close}
        footer={
          <>
            <Button label={t("cancel")} disabled={run.isPending} onClick={close} />
            <Button
              danger
              label={t("confirm")}
              disabled={run.isPending || !data || !!blocked}
              onClick={() => {
                if (!data || blocked || submitting.current) return;
                submitting.current = true;
                run.mutate({ expectedCount: data.willQueue, confirmation: data.confirmation, key });
              }}
            />
          </>
        }
      >
        <div className="space-y-4" data-adata-bulk-sync="" data-will-queue={data?.willQueue}>
          <div className="space-y-2">
            <strong>Adata</strong>
            <p className="section-subtitle">{t("warning")}</p>
          </div>
          {readFailed && <p className="admin-error" role="alert">{t("previewFailed")}</p>}
          {data && (
            <>
              {data.eligible !== data.willQueue && <Property label={t("eligible")}>{f.number(data.eligible)}</Property>}
              <Property label={t("remainingBefore")}>{t("ofLimit",{left:f.number(data.remaining),limit:f.number(data.limit)})}</Property>
              <Property label={t("companies")}>
                <span data-bulk-companies="">{f.number(data.willQueue)}</span>
              </Property>
              <Property label={t("remainingAfter")}>
                <span data-bulk-remaining="">
                  {t("ofLimit", { left: f.number(data.remaining - data.willQueue), limit: f.number(data.limit) })}
                </span>
              </Property>
              {data.eligible > data.willQueue && data.willQueue > 0 && (
                <p className="admin-secondary">{t("capped", { rest: f.number(data.eligible - data.willQueue) })}</p>
              )}
              {blocked && <p className="admin-secondary">{t(`hint.${blocked}`)}</p>}
            </>
          )}
          {changed && (
            <p className="admin-error" role="alert">
              {t("changed")}
            </p>
          )}
          {failure && (
            <p className="admin-error" role="alert">
              {t("failed")}
            </p>
          )}
        </div>
      </Panel>
    </>
  );
}
