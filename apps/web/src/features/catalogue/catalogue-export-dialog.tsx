import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { type DownloadResult, useCatalogDownload } from "@/features/catalog-downloads/actions";
import { type CatalogExportPreview, previewCatalogExport } from "@/features/catalog-downloads/preview";
import { type CatalogAuthority, useCatalogSessionInvalidated } from "@/features/catalog-downloads/session-proof";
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
function CatalogueExportPanel({ preview, canSubmit, onSubmit, onClose }: {
  /** Счётчики, прочитанные для текущего сеанса; `null` — идёт повторное подтверждение, значения не показываются. */
  preview: CatalogExportPreview | null;
  canSubmit: boolean;
  onSubmit: (format: FileFormat) => Promise<DownloadResult>;
  onClose: () => void;
}) {
  const t = useTranslations("portal.catalogue.exportDialog");
  const ui = useTranslations("portal.ui");
  const { number } = usePortalFormat();
  const [format, setFormat] = useState<FileFormat>("xlsx");
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);
  // Две отправки в одном такте видят одно и то же состояние: защита — в ссылке.
  const sending = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current || !canSubmit) return;
    sending.current = true;
    setSubmitting(true);
    setFailed(false);
    const result = await onSubmit(format);
    sending.current = false;
    // Окно могло закрыться само (смена фильтров, учётной записи, отказ сеанса): тогда это состояние уже не показывается.
    // «Устарело» при открытом окне — формирование прервало повторное подтверждение сеанса: файла нет, сказать об этом.
    if (result === "failed" || result === "stale") {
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
            disabled={submitting || !canSubmit}
          >
            {submitting ? t("submitting") : t("submit")}
          </button>
        </>
      }
    >
      <div className="space-y-5">
        <div
          className="rounded-[10px] border border-border bg-slate-50/70 p-4 flex items-center justify-between text-[13px]"
          aria-busy={preview ? undefined : true}
        >
          <span>
            {t("companies")} <strong className="tabular-nums">{preview ? number(preview.profileCount) : ""}</strong>
          </span>
          <span>
            {t("rows")} <strong className="tabular-nums">{preview ? number(preview.rowCount) : ""}</strong>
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
 * Кнопка «Выгрузить» в шапке каталога (OPR-14) и её окно. Живёт в `CatalogueWorkspace` (ключ — владелец) НАД
 * проверкой `confirmed`: повторное подтверждение сеанса того же владельца (возврат фокуса в окно браузера) окно не
 * закрывает. Пока сеанс не подтверждён или результаты не готовы, окно открыто, «Сформировать файл» недоступна, счётчики
 * не показаны; когда оба условия вернулись, предпросмотр читается заново с новым заголовком контекста, и кнопка
 * включается только после его ответа. Закрывается окно: сменой адреса, перемонтированием (другая учётная запись или
 * организация), отказом (401/403/404/409), пользователем, после сохранения файла. Счётчики показываются только для
 * сеанса-владельца, а файл просит сам хук скачивания по его нынешним ключу и доказательству. Видимость кнопки — `visible`
 * хука (те же условия, что у прежнего меню); права проверяет сервер (GEN-08).
 */
export function CatalogueExportButton({ session, authority, confirmed, target, ready }: {
  session: Me;
  authority: CatalogAuthority;
  /** Сеанс подтверждён: можно читать каталог и показывать кнопку. */
  confirmed: boolean;
  target: string;
  ready: boolean;
}) {
  const t = useTranslations("portal.catalogue");
  const download = useTranslations("catalogDownload");
  const client = useQueryClient();
  const exporter = useCatalogDownload(session, "catalog", target, ready);
  // `shown` — окно показано (после первого непустого предпросмотра); `preview` помнит, под каким доказательством прочитан.
  const [dialog, setDialog] = useState<{
    target: string;
    shown: boolean;
    preview: { proof: number; data: CatalogExportPreview } | null;
  } | null>(null);
  const [lookup, setLookup] = useState<{ target: string; failure: "notAvailable" | "failed" } | null>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const wasShown = useRef(false);
  const { identity, proof } = authority;

  // Отказ сеанса (`refuse` помечает Me устаревшим, 401/409 поиска или предпросмотра) закрывает окно, и оно само не
  // возвращается: после восстановления сеанса нужен новый щелчок. Обычное повторное подтверждение Me не помечает.
  const invalidated = useCatalogSessionInvalidated(client);
  // Окно не переживает смену адреса и отказ в доступе.
  if (dialog && (dialog.target !== target || exporter.failure === "notAvailable" || invalidated)) setDialog(null);
  // Счётчики, прочитанные до того, как результаты перестали быть готовыми, заново не показываются: нужен новый предпросмотр.
  else if (dialog?.preview && !ready) setDialog({ ...dialog, preview: null });

  // Счётчики действуют, только пока сеанс подтверждён, результаты готовы и прочитаны под нынешним доказательством.
  const fresh = confirmed && ready && dialog?.preview?.proof === proof ? dialog.preview.data : null;
  const needsPreview = dialog !== null && confirmed && ready && !exporter.disabled && !fresh;
  useEffect(() => {
    if (!needsPreview) return;
    const controller = new AbortController();
    previewCatalogExport(client, { identity, proof }, target, controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        if (data.rowCount === 0) {
          setDialog(null);
          toast(t("exportDialog.empty"), { type: "info" });
        } else setDialog((value) => (value && value.target === target ? { ...value, shown: true, preview: { proof, data } } : value));
      },
      (error: unknown) => {
        // Условия или сеанс сменились (отмена) либо сеанс не подтверждён (409 catalog_context_changed): страница уже
        // закрыла доступ, сообщение не нужно.
        if (controller.signal.aborted) return;
        setDialog(null);
        if (error instanceof ApiError && error.code === "catalog_context_changed") return;
        setLookup({
          target,
          failure: error instanceof ApiError && [401, 403, 404, 409].includes(error.status) ? "notAvailable" : "failed",
        });
      },
    );
    return () => controller.abort();
  }, [needsPreview, client, identity, proof, target, t]);

  // Кнопка могла быть убрана на время подтверждения сеанса: после закрытия окна фокус возвращается на неё.
  const shown = dialog?.shown ?? false;
  useEffect(() => {
    if (wasShown.current && !shown) {
      const trigger = wrapper.current?.querySelector("button");
      const active = document.activeElement;
      if (trigger && !trigger.disabled && (!active || active === document.body || !active.isConnected)) trigger.focus({ preventScroll: true });
    }
    wasShown.current = shown;
  }, [shown]);

  if (!exporter.visible) return null;
  const denied = exporter.failure === "notAvailable" || (lookup?.target === target && lookup.failure === "notAvailable");
  const message = denied ? "notAvailable" : lookup?.target === target ? lookup.failure : null;
  const checking = dialog !== null && !dialog.shown;

  return (
    <>
      {confirmed && (
        // Обёртка нужна строке отказа; на телефоне прячется целиком, чтобы в шапке не оставалось пустого элемента.
        // Строка отказа — под кнопкой поверх отступа шапки: кнопка «Выгрузить» не уезжает вверх от соседних кнопок.
        <div ref={wrapper} className="relative flex flex-col items-end" data-mobile-desktop-only={session.user.role==="operator"?undefined:""}>
          <Button
            primary
            icon="download-simple"
            label={t("export")}
            data-fa="catalogue-export"
            data-mobile-desktop-only={session.user.role==="operator"?undefined:""}
            disabled={exporter.disabled || exporter.busy || denied}
            aria-disabled={checking || undefined}
            onClick={() => {
              if (exporter.disabled || exporter.busy || denied || dialog) return;
              setLookup(null);
              setDialog({ target, shown: false, preview: null });
            }}
          />
          {message && (
            <p role="alert" className="absolute right-0 top-full mt-1 w-max max-w-[320px] text-right text-xs text-red-700">
              {download(message)}
            </p>
          )}
        </div>
      )}
      {dialog?.shown && (
        <CatalogueExportPanel
          preview={fresh}
          canSubmit={Boolean(fresh) && confirmed && !exporter.disabled && !exporter.busy}
          onSubmit={(format) => exporter.start(format)}
          onClose={() => setDialog((value) => (value && value.target === dialog.target ? null : value))}
        />
      )}
    </>
  );
}
