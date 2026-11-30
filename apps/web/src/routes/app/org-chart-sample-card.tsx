import {
  ALLOWED_FILE_TYPES,
  MAX_FILE_BYTES,
  type OrgChartSampleFile,
  orgChartSampleStateSchema,
  orgChartSampleUploadSchema,
} from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { type ChangeEvent, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { type AppFormat, useFormat } from "@/i18n/format";
import { api } from "@/lib/api";
import { buttonClass } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";

import { useAdminAction } from "./admin-actions";
import { ORG_CHART_SAMPLE_KEY, useReferenceProblemMessage } from "./references-actions";

/** Те же пять типов, что принимает сервер (DATA-06): MIME-типы и расширения, чтобы окно выбора файла их предлагало. */
const ACCEPT = [
  ...Object.keys(ALLOWED_FILE_TYPES),
  ...Object.values(ALLOWED_FILE_TYPES).map((extension) => `.${extension}`),
  ".jpeg",
].join(",");

/** Адрес текущего образца не зависит от файла: ссылка не устаревает при замене образца (MAN-19). */
const CURRENT_CONTENT_URL = "/api/v1/org-chart-sample/current/content";

const oneDecimal = (value: number) => Math.round(value * 10) / 10;

/** Current sample only. Completed upload activates it; failed upload keeps the previous current. */
export function OrgChartSampleCard({ canManage }: { canManage: boolean }) {
  const t = useTranslations("references");
  const common = useTranslations("common");
  const format = useFormat();
  const problem = useReferenceProblemMessage();
  const picker = useRef<HTMLInputElement>(null);
  // Отказ до отправки (файл больше предела): сервер сказал бы то же, но без лишнего ожидания.
  const [tooLarge, setTooLarge] = useState(false);

  const state = useQuery({
    queryKey: ORG_CHART_SAMPLE_KEY,
    queryFn: async () => orgChartSampleStateSchema.parse(await api("/v1/org-chart-sample")),
  });

  const upload = useAdminAction({
    request: (file: File) => {
      const body = new FormData();
      body.append("file", file);
      return api("/v1/org-chart-sample", { method: "POST", body }).then((value) =>
        orgChartSampleUploadSchema.parse(value),
      );
    },
    done: () => t("sample.uploaded"),
    invalidate: [ORG_CHART_SAMPLE_KEY],
  });

  const choose = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Тот же файл можно выбрать снова: значение поля сбрасывается.
    event.target.value = "";
    if (!file) return;
    upload.reset();
    if (file.size > MAX_FILE_BYTES) {
      setTooLarge(true);
      return;
    }
    setTooLarge(false);
    upload.run(file);
  };

  const failure = tooLarge ? t("errors.file_too_large") : upload.isError ? problem(upload.error) : null;
  const current = state.data?.current ?? null;
  return (
    // 01.12.2026: карточка портала (`imbc-card admin-section`, кнопки F.btn), как «Статус интеграций» рядом, а не Card shadcn.
    <section className="imbc-card admin-section flex flex-col gap-4" data-org-chart-sample="">
      <header>
        <h2 className="section-title">{t("sample.title")}</h2>
        <p className="section-subtitle">{t("sample.hint")}</p>
      </header>
      <div className="flex flex-col gap-4">
        {state.isError ? (
          <Alert variant="destructive">
            <AlertDescription>{t("sample.loadError")}</AlertDescription>
            <div className="mt-2">
              <button type="button" className={buttonClass({ small: true })} onClick={() => void state.refetch()}>
                {common("retry")}
              </button>
            </div>
          </Alert>
        ) : state.isPending ? (
          <Skeleton className="h-16" />
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            {current ? (
              <CurrentSample file={current} format={format} />
            ) : (
              <p className="admin-secondary">{t("sample.none")}</p>
            )}
            <div className="flex flex-wrap gap-2">
              {current?.contentAvailable && (
                // Обычная ссылка на API: браузер скачивает файл, а не React Router. `cn` сводит конфликт
                // `border-transparent` и `border-border` у outline: без него у ссылки нет рамки, как у кнопки рядом.
                <a className={buttonClass()} href={CURRENT_CONTENT_URL}>
                  <Icon name="download-simple" />
                  {t("sample.download")}
                </a>
              )}
              {canManage && (
                <>
                  <button
                    type="button"
                    className={buttonClass({ primary: !current })}
                    // Кнопка остаётся в порядке Tab, пока файл уходит: фокус не теряется (aria-disabled вместо disabled).
                    aria-disabled={upload.isPending || undefined}
                    onClick={() => {
                      if (!upload.isPending) picker.current?.click();
                    }}
                  >
                    {upload.isPending ? <Spinner aria-hidden="true" /> : <Icon name="upload-simple" />}
                    {upload.isPending ? t("sample.uploading") : current ? t("sample.replace") : t("sample.upload")}
                  </button>
                  <input
                    ref={picker}
                    type="file"
                    accept={ACCEPT}
                    className="hidden"
                    tabIndex={-1}
                    aria-hidden="true"
                    onChange={choose}
                  />
                </>
              )}
            </div>
          </div>
        )}

        {failure && (
          <Alert variant="destructive">
            <AlertDescription>{failure}</AlertDescription>
          </Alert>
        )}
      </div>
    </section>
  );
}

/** Размер файла по-человечески: байты, КБ или МБ с одним знаком после запятой. */
function useFileSize(format: AppFormat) {
  const t = useTranslations("references.sample");
  return (bytes: number) => {
    if (bytes < 1024) return t("bytes", { size: format.number(bytes) });
    if (bytes < 1024 * 1024) return t("kb", { size: format.number(oneDecimal(bytes / 1024)) });
    return t("mb", { size: format.number(oneDecimal(bytes / (1024 * 1024))) });
  };
}

/** Текущий образец: имя, размер и дата загрузки. */
function CurrentSample({ file, format }: { file: OrgChartSampleFile; format: AppFormat }) {
  const t = useTranslations("references.sample");
  const size = useFileSize(format);
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-xs text-muted-foreground">{t("current")}</span>
      <span className="font-medium wrap-anywhere">{file.originalName}</span>
      {!file.contentAvailable && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("unavailable")}
        </p>
      )}
      <span className="text-sm text-muted-foreground">
        {t("fileMeta", { size: size(file.byteSize), date: format.dateTime(file.uploadedAt) })}
      </span>
    </div>
  );
}
