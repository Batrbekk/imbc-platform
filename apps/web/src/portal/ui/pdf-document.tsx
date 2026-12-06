import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?worker&url";

import { useFormat } from "@/i18n/format";

import { ViewerError, ViewerPageBar, ViewerZoom } from "./page-viewer";

const levels = ["fit", "large", "detail"] as const;
const factor = { fit: 1, large: 1.5, detail: 2 } as const;

/**
 * PDF вложения в общем просмотрщике (SYS-04, A-04): pdf.js рисует страницу в `canvas` из уже прочитанных байтов.
 * Без iframe и `blob:`: Content-Security-Policy портала (`img-src 'self' data:`, `default-src 'self'`) и `sandbox`
 * не дают встроенному PDF-просмотрщику Chromium и Safari открыть файл (значок ошибки и пустая рамка на стенде).
 * Отдельный чанк: pdf.js грузится только при открытии PDF.
 */
export default function PdfDocument({ data, label }: { data: Uint8Array; label: string }) {
  const t = useTranslations("portal.viewer"),
    format = useFormat(),
    canvas = useRef<HTMLCanvasElement>(null),
    sheet = useRef<HTMLDivElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null),
    [page, setPage] = useState(1),
    [level, setLevel] = useState(0),
    [failure, setFailure] = useState<unknown>(null),
    [attempt, setAttempt] = useState(0),
    [rendered, setRendered] = useState("");
  useEffect(() => {
    let current = true,
      loading: ReturnType<typeof import("pdfjs-dist").getDocument> | undefined;
    void import("pdfjs-dist")
      .then(async (lib) => {
        if (!current) return;
        lib.GlobalWorkerOptions.workerSrc = workerUrl;
        loading = lib.getDocument({
          data: data.slice(),
          useSystemFonts: true,
          disableFontFace: true,
          useWasm: false,
          maxImageSize: 16777216,
          enableXfa: false,
          isOffscreenCanvasSupported: false,
        });
        const document = await loading.promise;
        if (current) setPdf(document);
      })
      .catch((error: unknown) => {
        if (current) setFailure(error ?? new Error("pdf"));
      });
    return () => {
      current = false;
      if (loading) void loading.destroy().catch(() => {});
    };
  }, [data, attempt]);
  const zoom = levels[level]!;
  useEffect(() => {
    if (!pdf) return;
    let current = true,
      task: RenderTask | undefined;
    void pdf
      .getPage(page)
      .then(async (pg) => {
        const element = canvas.current;
        if (!current || !element) return;
        // Ширина «по ширине» — ширина области листа; растр с учётом плотности пикселей экрана.
        const base = pg.getViewport({ scale: 1 }),
          room = Math.max(280, (sheet.current?.clientWidth ?? 720) - 2),
          css = (room / base.width) * factor[zoom],
          ratio = Math.min(2, window.devicePixelRatio || 1),
          viewport = pg.getViewport({ scale: css * ratio });
        element.width = Math.ceil(viewport.width);
        element.height = Math.ceil(viewport.height);
        element.style.width = Math.floor(base.width * css) + "px";
        task = pg.render({ canvas: element, viewport });
        await task.promise;
        if (current) setRendered(page + ":" + zoom);
      })
      .catch((error: unknown) => {
        if (current && !(error instanceof Error && error.name === "RenderingCancelledException"))
          setFailure(error ?? new Error("pdf"));
      });
    return () => {
      current = false;
      task?.cancel();
    };
  }, [pdf, page, zoom]);
  const ready = rendered === page + ":" + zoom;
  return (
    <div className="page-viewer" data-viewer-kind="pdf">
      <div className="mfr-doc-toolbar">
        <ViewerZoom level={level} onLevel={setLevel} levels={levels} disabled={!pdf || !!failure} />
      </div>
      <div ref={sheet} tabIndex={0} role="region" aria-label={t("sheet")} className="viewer-sheet forecast-pdf-canvas">
        {failure ? (
          <ViewerError
            error={failure}
            onRetry={() => {
              setFailure(null);
              setPdf(null);
              setRendered("");
              setAttempt((n) => n + 1);
            }}
          />
        ) : !ready ? (
          <p className="viewer-status" role="status" data-pdf-status="">
            {t(pdf ? "loadingPage" : "loading")}
          </p>
        ) : null}
        <canvas
          ref={canvas}
          role="img"
          aria-label={t("pageAlt", { name: label, page: format.number(page) })}
          data-rendered-page={ready ? page : undefined}
          hidden={!!failure}
          className="viewer-canvas"
        />
      </div>
      {pdf && !failure ? <ViewerPageBar page={page} pages={pdf.numPages} onPage={setPage} /> : null}
    </div>
  );
}
