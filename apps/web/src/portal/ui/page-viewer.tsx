import { TECHNICAL_REQUIREMENTS_ZOOMS, type TechnicalRequirementsZoom } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";

import { useFormat } from "@/i18n/format";
import { ApiError } from "@/lib/api";

import { Button, GhostButton } from "./button";
import { Icon } from "./icon";

/**
 * Общий просмотрщик документов (SYS-04): одна разметка для страниц STR/KTRE и прогноза, PDF и снимков вложений.
 * Окно — колонка: панель инструментов, одна область прокрутки листа и панель страниц, которая стоит над
 * закреплённым подвалом окна и не уезжает при прокрутке (A-39). Временный отказ сервера показывает причину и
 * «Повторить» в том же окне; уже показанная страница остаётся видимой до успешной подмены (A-32).
 */

export type ViewerFailure = "busy" | "network" | "notFound" | "failed";

/** Причина отказа для текста: 429/502/503/504 — временная занятость, сбой fetch — сеть, 404/410 — файла нет. */
// eslint-disable-next-line react-refresh/only-export-components
export function viewerFailure(error: unknown): ViewerFailure {
  if (error instanceof ApiError) {
    if ([429, 502, 503, 504].includes(error.status)) return "busy";
    if (error.status === 404 || error.status === 410) return "notFound";
    return "failed";
  }
  if (error instanceof TypeError) return "network";
  return "failed";
}

/** Повтор без участия пользователя — только временная занятость или сеть, не больше двух раз. */
// eslint-disable-next-line react-refresh/only-export-components
export function transientRetry(count: number, error: unknown) {
  const reason = viewerFailure(error);
  return count < 2 && (reason === "busy" || reason === "network");
}
// eslint-disable-next-line react-refresh/only-export-components
export const transientDelay = (attempt: number) => Math.min(4000, 800 * 2 ** attempt);

/** Сообщение об отказе внутри просмотрщика: причина и «Повторить» (если повтор имеет смысл). */
export function ViewerError({
  error,
  message,
  onRetry,
  retrying,
}: {
  error: unknown;
  /** Своя формулировка вызывающего (например, потеря доступа); иначе — по причине. */
  message?: ReactNode;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  const t = useTranslations("portal.viewer");
  const reason = viewerFailure(error);
  const code = error instanceof ApiError ? String(error.status) : "";
  return (
    <div className="viewer-error" role="alert" data-viewer-error={reason}>
      <Icon name="warning-circle" />
      <p>{message ?? (reason === "busy" ? t("busy", { code }) : t(reason))}</p>
      {onRetry ? (
        <Button small icon="arrow-clockwise" label={t("retry")} disabled={retrying} data-viewer-retry="" onClick={onRetry} />
      ) : null}
    </div>
  );
}

/** Панель страниц: «‹ Страница N из M ›»; стоит под листом и над подвалом окна (A-39). */
export function ViewerPageBar({
  page,
  pages,
  onPage,
  disabled,
}: {
  page: number;
  pages: number | undefined;
  onPage: (page: number) => void;
  disabled?: boolean;
}) {
  const t = useTranslations("portal.viewer"),
    format = useFormat();
  return (
    <div className="viewer-pages mfr-doc-meta" data-viewer-pages="">
      <GhostButton
        icon="caret-left"
        label={t("previous")}
        data-viewer-step="-1"
        disabled={disabled || page <= 1}
        onClick={() => onPage(page - 1)}
      />
      <span className="tabular-nums" aria-live="polite" data-pdf-page="">
        {pages
          ? t("pageOf", { page: format.number(page), pages: format.number(pages) })
          : t("pageIndex", { page: format.number(page) })}
      </span>
      <GhostButton
        icon="caret-right"
        label={t("next")}
        data-viewer-step="1"
        disabled={disabled || !pages || page >= pages}
        onClick={() => onPage(page + 1)}
      />
    </div>
  );
}

const zooms = TECHNICAL_REQUIREMENTS_ZOOMS;

/** «−», «По ширине», «+» прототипа (PD:209). */
export function ViewerZoom({
  level,
  onLevel,
  levels,
  disabled,
}: {
  level: number;
  onLevel: (level: number) => void;
  levels: readonly string[];
  disabled?: boolean;
}) {
  const t = useTranslations("portal.viewer");
  const name = levels[level];
  return (
    <div className="mfr-doc-zoom" data-viewer-zoom="">
      <GhostButton icon="minus" label={t("zoomOut")} data-fv="out" disabled={disabled || level === 0} onClick={() => onLevel(level - 1)} />
      <Button small label={t("fit")} data-fv="fit" disabled={disabled || level === 0} onClick={() => onLevel(0)} />
      <GhostButton
        icon="plus"
        label={t("zoomIn")}
        data-fv="in"
        disabled={disabled || level === levels.length - 1}
        onClick={() => onLevel(level + 1)}
      />
      {name === "fit" || name === "large" || name === "detail" ? (
        <span className="sr-only" aria-live="polite">
          {t(`zoom.${name}`)}
        </span>
      ) : null}
    </div>
  );
}

/** Документ «только просмотр»: без печати по Ctrl/⌘+P и без контекстного меню у листа. */
// eslint-disable-next-line react-refresh/only-export-components
export function useViewOnly(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const block = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "p") event.preventDefault();
    };
    window.addEventListener("keydown", block);
    return () => window.removeEventListener("keydown", block);
  }, [enabled]);
}

type PageImage = { src: string; pages: number };

/**
 * Страницы документа, которые сервер отдаёт растром (STR/KTRE, PDF прогноза по направлениям): файл в браузер не
 * попадает, скачивания и печати нет (pattern-registry «Документы»).
 */
export function ProtectedPageViewer({
  queryKey,
  read,
  fileLabel,
  alt,
  fatal,
  fatalMessage,
  onFatal,
  refetchInterval,
}: {
  /** Ключ документа; страница и масштаб добавляются в конец. */
  queryKey: readonly unknown[];
  read: (page: number, zoom: TechnicalRequirementsZoom, signal: AbortSignal) => Promise<PageImage>;
  /** Имя документа слева в панели инструментов. */
  fileLabel?: ReactNode;
  alt: (page: number) => string;
  /** Отказ, после которого повтор не нужен (сеанс, права, NDA): лист скрывается, «Повторить» нет. */
  fatal?: (error: unknown) => boolean;
  fatalMessage?: (error: unknown) => ReactNode;
  onFatal?: (error: unknown) => void;
  refetchInterval?: number;
}) {
  const t = useTranslations("portal.viewer");
  const [page, setPage] = useState(1);
  const [level, setLevel] = useState(0);
  const zoom = zooms[level]!;
  useViewOnly(true);
  const image = useQuery({
    queryKey: [...queryKey, page, zoom],
    queryFn: ({ signal }) => read(page, zoom, signal),
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
    refetchInterval,
    refetchIntervalInBackground: false,
    retry: (count, error) => !fatal?.(error) && transientRetry(count, error),
    retryDelay: transientDelay,
  });
  const error = image.error;
  const lost = image.isError && !!fatal?.(error);
  useLayoutEffect(() => {
    if (lost) onFatal?.(error);
  }, [lost, error, onFatal]);
  // Лист прежних страницы и масштаба не показывается под новой подписью; тот же лист после временного отказа или
  // фонового обновления остаётся до успешной подмены (A-32). Потеря доступа скрывает его сразу.
  const view = lost ? undefined : image.data;
  // Число страниц документа не меняется при листании: панель страниц не «мигает», пока грузится следующая.
  const [known, setKnown] = useState<number>();
  if (view?.pages && view.pages !== known) setKnown(view.pages);
  const pages = lost ? undefined : (view?.pages ?? known);
  return (
    <div className="page-viewer" data-viewer-kind="pages">
      <div className="mfr-doc-toolbar">
        {fileLabel ? (
          <div className="mfr-doc-file">
            <Icon name="file-pdf" />
            <span translate="no">{fileLabel}</span>
          </div>
        ) : null}
        <ViewerZoom level={level} onLevel={setLevel} levels={zooms} disabled={lost} />
      </div>
      <div
        tabIndex={0}
        role="region"
        aria-label={t("sheet")}
        className="viewer-sheet forecast-pdf-canvas mfr-doc-canvas"
        aria-busy={image.isFetching || undefined}
        onContextMenu={(event) => event.preventDefault()}
      >
        {image.isError ? (
          <ViewerError
            error={error}
            message={lost ? fatalMessage?.(error) : viewerFailure(error) === "failed" ? t("pageFailed") : undefined}
            onRetry={lost ? undefined : () => void image.refetch()}
            retrying={image.isFetching}
          />
        ) : null}
        {!image.isError && !view ? (
          <p className="viewer-status" role="status" data-pdf-status="">
            {t("loadingPage")}
          </p>
        ) : null}
        {view ? (
          <img
            src={view.src}
            draggable={false}
            alt={alt(page)}
            data-viewer-page={page}
            data-viewer-zoom={zoom}
            className={zoom === "fit" ? "viewer-image viewer-image--fit" : "viewer-image"}
            onContextMenu={(event) => event.preventDefault()}
          />
        ) : null}
      </div>
      <ViewerPageBar page={page} pages={pages} onPage={setPage} disabled={lost} />
    </div>
  );
}
