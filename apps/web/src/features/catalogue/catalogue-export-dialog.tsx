import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useLayoutEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { type DownloadResult, useCatalogDownload } from "@/features/catalog-downloads/actions";
import { type CatalogExportPreview, previewCatalogExport } from "@/features/catalog-downloads/preview";
import type { CatalogAuthority } from "@/features/catalog-downloads/session-proof";
import { ApiError } from "@/lib/api";
import type { Me } from "@/lib/session";
import { Button } from "@/portal/ui/button";
import { Panel } from "@/portal/ui/panel";
import { toast } from "@/portal/ui/toast-store";
import { usePortalFormat } from "@/portal/ui/use-portal-format";

type FileFormat = "csv" | "xlsx";
/** Подписи форматов — как `data.formats` прототипа: сначала XLSX. */
const FORMATS: readonly { value: FileFormat; label: string }[] = [
  { value: "xlsx", label: "XLSX" },
  { value: "csv", label: "CSV" },
];

/**
 * Окно «Выгрузить производителей» (`F.actions['catalogue-export']`, operator.js:2213-2219): счётчики предпросмотра,
 * выбор формата и «Сформировать файл». Само скачивание — `useCatalogDownload` (сеанс, заголовок контекста,
 * отмена при смене условий), окно только просит его начать.
 */
function CatalogueExportPanel({ preview, onSubmit, onClose }: {
  preview: CatalogExportPreview;
  onSubmit: (format: FileFormat) => Promise<DownloadResult>;
  onClose: () => void;
}) {
  const t = useTranslations("portal.catalogue.exportDialog");
  const ui = useTranslations("portal.ui");
  const { number } = usePortalFormat();
  const [format, setFormat] = useState<FileFormat>("xlsx");
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setFailed(false);
    const result = await onSubmit(format);
    // Окно могло закрыться само (смена фильтров, учётной записи): тогда это состояние уже не показывается.
    if (result === "failed") {
      setFailed(true);
      setSubmitting(false);
    } else onClose();
  }

  return (
    <Panel
      open
      title={t("title")}
      kind="catalogue-export"
      icon="download-simple"
      // Выбор формата — не правка данных: вопроса о потере изменений нет. Пока файл формируется, закрыть окно нельзя:
      // иначе файл сохранился бы после «Отмены».
      dirty={false}
      onClose={() => {
        if (!submitting) onClose();
      }}
      footer={
        <>
          <Button label={ui("cancel")} data-fa="panel-close" disabled={submitting} />
          <button
            type="submit"
            form="final-catalogue-export"
            id="catalogue-export-save"
            className="inline-flex items-center gap-2 h-9 px-4 rounded-[8px] bg-primary hover:bg-primary-dark text-white text-[13px] font-medium shadow-xs disabled:opacity-60"
            disabled={submitting}
          >
            {submitting ? t("submitting") : t("submit")}
          </button>
        </>
      }
    >
      <div className="space-y-5">
        <div className="rounded-[10px] border border-border bg-slate-50/70 p-4 flex items-center justify-between text-[13px]">
          <span>
            {t("companies")} <strong className="tabular-nums">{number(preview.profileCount)}</strong>
          </span>
          <span>
            {t("rows")} <strong className="tabular-nums">{number(preview.rowCount)}</strong>
          </span>
        </div>
        <form id="final-catalogue-export" onSubmit={(event) => void submit(event)} aria-busy={submitting || undefined}>
          <span id="export-format-label" className="block text-[13px] font-medium text-slate-800 mb-2">
            {t("format")}
          </span>
          <div role="radiogroup" aria-labelledby="export-format-label" className="subscription-radio-group">
            {FORMATS.map((item) => (
              <label key={item.value} className="subscription-radio">
                <input
                  type="radio"
                  name="format"
                  value={item.label}
                  checked={format === item.value}
                  onChange={() => setFormat(item.value)}
                  disabled={submitting}
                />
                <span>{item.label}</span>
              </label>
            ))}
          </div>
          <p id="catalogue-export-error" className="text-xs text-red-700 mt-3 empty:hidden" role="alert">
            {failed ? t("failed") : ""}
          </p>
        </form>
        <p className="text-xs text-slate-500">{t("hint")}</p>
      </div>
    </Panel>
  );
}

/**
 * Кнопка «Выгрузить» в шапке каталога (OPR-14). Видна, пока у роли есть выгрузка каталога (`visible` хука: те же
 * условия, что были у прежнего меню); права проверяет сервер (GEN-08). Нажатие читает предпросмотр с заголовком
 * контекста каталога; окно закрывается само, как только меняется ключ выгрузки (фильтры, учётная запись, маршрут)
 * или результаты на экране перестают соответствовать адресу (`ready`), и не показывает чужих счётчиков.
 */
export function CatalogueExportButton({ session, authority, target, ready }: {
  session: Me;
  authority: CatalogAuthority;
  target: string;
  ready: boolean;
}) {
  const t = useTranslations("portal.catalogue");
  const download = useTranslations("catalogDownload");
  const client = useQueryClient();
  const exporter = useCatalogDownload(session, "catalog", target, ready);
  const [dialog, setDialog] = useState<{ target: string; preview: CatalogExportPreview } | null>(null);
  const [checking, setChecking] = useState(false);
  const [lookup, setLookup] = useState<{ target: string; failure: "notAvailable" | "failed" } | null>(null);
  const looking = useRef<AbortController | null>(null);

  // Предпросмотр в пути теряет силу вместе с условиями, по которым он запрошен.
  useLayoutEffect(
    () => () => {
      looking.current?.abort();
      looking.current = null;
    },
    [target, exporter.disabled],
  );

  // Окно живёт, пока выгрузка доступна именно для этого адреса; вернувшаяся готовность его не воскрешает.
  const open = dialog !== null && dialog.target === target && !exporter.disabled;
  if (dialog && !open) setDialog(null);

  if (!exporter.visible) return null;
  const denied = exporter.failure === "notAvailable" || (lookup?.target === target && lookup.failure === "notAvailable");
  const message = denied ? "notAvailable" : lookup?.target === target ? lookup.failure : null;

  async function openDialog() {
    if (exporter.disabled || exporter.busy || checking || denied) return;
    const controller = new AbortController();
    looking.current = controller;
    setChecking(true);
    setLookup(null);
    try {
      const preview = await previewCatalogExport(client, authority, target, controller.signal);
      if (controller.signal.aborted) return;
      if (preview.rowCount === 0) toast(t("exportDialog.empty"), { type: "info" });
      else setDialog({ target, preview });
    } catch (error) {
      // Условия сменились или сеанс не подтверждён (409 catalog_context_changed): страница уже закрыла доступ.
      if (controller.signal.aborted || (error instanceof ApiError && error.code === "catalog_context_changed")) return;
      setLookup({
        target,
        failure: error instanceof ApiError && [401, 403, 404, 409].includes(error.status) ? "notAvailable" : "failed",
      });
    } finally {
      if (looking.current === controller) looking.current = null;
      setChecking(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        primary
        icon="download-simple"
        label={t("export")}
        data-fa="catalogue-export"
        data-mobile-desktop-only=""
        disabled={exporter.disabled || exporter.busy || checking || denied}
        onClick={() => void openDialog()}
      />
      {message && (
        <p role="alert" className="text-sm text-destructive">
          {download(message)}
        </p>
      )}
      {open && dialog && (
        <CatalogueExportPanel
          preview={dialog.preview}
          onSubmit={(format) => exporter.start(format)}
          onClose={() => setDialog((value) => (value === dialog ? null : value))}
        />
      )}
    </div>
  );
}
