import { MAX_FILE_BYTES } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";

import { ApiError } from "@/lib/api";

import { Icon } from "./icon";
import { transientDelay, transientRetry, ViewerError } from "./page-viewer";

const PdfDocument = lazy(() => import("./pdf-document"));

/** Типы, которые просмотрщик показывает сам; остальные — только скачивание, где оно разрешено. */
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"];
// eslint-disable-next-line react-refresh/only-export-components
export const isViewable = (mediaType: string | null | undefined) =>
  mediaType === "application/pdf" || IMAGE_TYPES.includes(mediaType ?? "");

type Content = { kind: "pdf"; bytes: Uint8Array } | { kind: "image"; src: string };

/** Снимок — `data:` URL: CSP портала разрешает `img-src 'self' data:`, а `blob:` — нет (A-04, W-03). */
// eslint-disable-next-line react-refresh/only-export-components
export function imageSource(blob: Blob, mediaType: string, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    const cancel = () => reader.abort();
    reader.onload = () => {
      signal.removeEventListener("abort", cancel);
      resolve(String(reader.result));
    };
    reader.onerror = reader.onabort = () => {
      signal.removeEventListener("abort", cancel);
      reject(new Error("image_read_failed"));
    };
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    reader.readAsDataURL(blob.type === mediaType ? blob : new Blob([blob], { type: mediaType }));
  });
}

/**
 * Общий просмотрщик вложения (SYS-04, A-04, A-30): читает байты через переданную функцию (BFF, без presigned URL),
 * PDF рисует pdf.js в `canvas`, снимок — `<img>` из `data:` URL. Загрузка, ошибка с причиной и «Повторить», готовность
 * различимы; повтор читает тот же файл. Скачивание и закрытие — в подвале окна у вызывающего (там, где оно разрешено).
 */
export function FileViewer({
  queryKey,
  read,
  mediaType,
  name,
  unsupported,
}: {
  /** Ключ конкретной версии файла: повторное открытие того же окна не читает файл заново. */
  queryKey: readonly unknown[];
  read: (signal: AbortSignal) => Promise<Blob | Uint8Array>;
  mediaType: string;
  name: string;
  /** Текст для типа без предпросмотра; по умолчанию — общий. */
  unsupported?: ReactNode;
}) {
  const t = useTranslations("portal.viewer");
  const viewable = isViewable(mediaType);
  const content = useQuery({
    queryKey: ["file-viewer", ...queryKey],
    enabled: viewable,
    queryFn: async ({ signal }): Promise<Content> => {
      // Load the renderer and PDF parser while the authenticated download is in flight.
      if (mediaType === "application/pdf") void Promise.all([import("./pdf-document"),import("pdfjs-dist")]).catch(()=>{});
      const raw = await read(signal);
      const blob = raw instanceof Blob ? raw : new Blob([raw.slice()], { type: mediaType });
      if (!blob.size) throw new Error("empty_file");
      if (mediaType === "application/pdf") return { kind: "pdf", bytes: new Uint8Array(await blob.arrayBuffer()) };
      return { kind: "image", src: await imageSource(blob, mediaType, signal) };
    },
    // Каждое чтение файла пишется в аудит: окно не перечитывает файл при фокусе и переподключении.
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: transientRetry,
    retryDelay: transientDelay,
  });
  const [broken, setBroken] = useState<string | null>(null);
  if (!viewable)
    return (
      <div className="file-viewer" data-viewer-kind="unsupported">
        <p className="viewer-status" role="status">
          {unsupported ?? t("unsupported")}
        </p>
      </div>
    );
  const retry = () => {
    setBroken(null);
    void content.refetch();
  };
  const data = content.data;
  return (
    <div className="file-viewer" data-document-type={mediaType} data-viewer-kind={data?.kind ?? "loading"}>
      {content.isError || (data?.kind === "image" && broken === data.src) ? (
        <div className="viewer-sheet forecast-pdf-canvas">
          <ViewerError error={content.error} onRetry={retry} retrying={content.isFetching} />
        </div>
      ) : !data ? (
        <div className="viewer-sheet forecast-pdf-canvas">
          <p className="viewer-status" role="status">
            {t("loading")}
          </p>
        </div>
      ) : data.kind === "pdf" ? (
        <Suspense
          fallback={
            <div className="viewer-sheet forecast-pdf-canvas">
              <p className="viewer-status" role="status">
                {t("loading")}
              </p>
            </div>
          }
        >
          <PdfDocument data={data.bytes} label={name} />
        </Suspense>
      ) : (
        <div className="viewer-sheet viewer-sheet--image forecast-pdf-canvas" tabIndex={0} role="region" aria-label={name}>
          <img
            src={data.src}
            alt={name}
            className="viewer-image viewer-image--fit"
            onError={() => setBroken(data.src)}
          />
        </div>
      )}
    </div>
  );
}

/** Адрес байтов версии файла через BFF: `content` — чтение с аудитом «скачано», `preview` — миниатюра снимка (R17). */
// eslint-disable-next-line react-refresh/only-export-components
export const fileVersionUrl = (fileId: string, version: number, kind: "content" | "preview" = "content") =>
  `/api/v1/files/${encodeURIComponent(fileId)}/${kind}?version=${version}`;

/** Байты версии через BFF: без кэша и переадресаций, предел размера, сверка с `byteSize`; отказ — `ApiError`. */
// eslint-disable-next-line react-refresh/only-export-components
export async function readFileBytes(url: string, byteSize: number | null, signal: AbortSignal, fresh = () => true) {
  const current = () => !signal.aborted && fresh();
  if (!current()) throw new Error("Stopped");
  const response = await fetch(url, { credentials: "same-origin", redirect: "error", cache: "no-store", signal });
  if (!current()) throw new Error("Stopped");
  if (!response.ok || !response.body) {
    const problem = (await response.json().catch(() => null)) as { code?: string } | null;
    throw new ApiError(response.status, problem?.code ?? "file_unavailable", "");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (!current()) throw new Error("Stopped");
      if (done) break;
      size += value.byteLength;
      if (size > MAX_FILE_BYTES) throw new Error("File too large");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!size || (byteSize !== null && size !== byteSize)) throw new Error("Invalid file");
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

/**
 * Миниатюры читаются по одной: сервер допускает два одновременных чтения файлов на пользователя (503 сверх), и
 * второе место остаётся окну просмотра.
 */
let thumbnailQueue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const run = thumbnailQueue.then(task, task);
  thumbnailQueue = run.catch(() => undefined);
  return run;
}

/**
 * Миниатюра снимка в рамке `.profile-gallery-art` (A-30): точка предпросмотра без записи «скачано» (R17), чтение —
 * когда плитка видна, по одной. Загрузка — заготовка, ошибка — значок и подпись (снимок открывается щелчком, в окне —
 * «Повторить»). Картинка декоративная: имя и действие — у кнопки плитки.
 */
export function FileThumbnail({
  fileId,
  version,
  mediaType,
  byteSize,
}: {
  fileId: string;
  version: number;
  mediaType: string;
  byteSize: number | null;
}) {
  const t = useTranslations("portal.viewer");
  const frame = useRef<HTMLSpanElement>(null);
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const element = frame.current;
    if (seen || !element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setSeen(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [seen]);
  const thumbnail = useQuery({
    queryKey: ["file-thumbnail", fileId, version],
    enabled: seen,
    queryFn: ({ signal }) =>
      oneAtATime(async () => {
        const bytes = await readFileBytes(fileVersionUrl(fileId, version, "preview"), byteSize, signal);
        return imageSource(new Blob([bytes.slice()], { type: mediaType }), mediaType, signal);
      }),
    // Снимок версии неизменен: в рамках вкладки миниатюра не перечитывается.
    staleTime: Infinity,
    gcTime: 10 * 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: transientRetry,
    retryDelay: transientDelay,
  });
  const [broken, setBroken] = useState<string | null>(null);
  if (thumbnail.data && broken !== thumbnail.data)
    return (
      <img
        className="profile-gallery-art"
        data-gallery-thumbnail="ready"
        src={thumbnail.data}
        alt=""
        draggable={false}
        onError={() => setBroken(thumbnail.data)}
      />
    );
  const failed = thumbnail.isError || !!broken;
  return (
    <span ref={frame} className="profile-gallery-art" data-gallery-thumbnail={failed ? "error" : "loading"}>
      {failed ? (
        <>
          <Icon name="warning-circle" />
          <small>{t("thumbnailFailed")}</small>
        </>
      ) : (
        <span className="skeleton" aria-hidden="true" />
      )}
    </span>
  );
}

/** Имя файла один раз: основа сокращается многоточием, расширение не отрывается; полное имя — в `title` и тексте. */
export function FileName({ name, className }: { name: string; className?: string }) {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 && name.length - dot <= 8 ? name.slice(0, dot) : name,
    extension = stem === name ? "" : name.slice(dot);
  return (
    <span className={className ? "file-name " + className : "file-name"} title={name} translate="no">
      <span className="file-name-stem">{stem}</span>
      {extension ? <span className="file-name-extension">{extension}</span> : null}
    </span>
  );
}
