import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/i18n/format";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?worker&url";

export default function PdfFilePreview({ data, label }: { data: Uint8Array; label: string }) {
  const t = useTranslations("profileAttachments"),
    format = useFormat(),
    canvas = useRef<HTMLCanvasElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null),
    [page, setPage] = useState(1),
    [failed, setFailed] = useState(false),
    [rendered, setRendered] = useState(0);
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
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
      if (loading) void loading.destroy().catch(() => {});
    };
  }, [data]);
  useEffect(() => {
    if (!pdf) return;
    let current = true,
      task: RenderTask | undefined;
    void pdf
      .getPage(page)
      .then(async (pg) => {
        const element = canvas.current;
        if (!current || !element) return;
        const base = pg.getViewport({ scale: 1 }),
          scale = Math.min(1.5, 1100 / base.width, 1500 / base.height),
          viewport = pg.getViewport({ scale });
        element.width = Math.ceil(viewport.width);
        element.height = Math.ceil(viewport.height);
        task = pg.render({ canvas: element, viewport });
        await task.promise;
        if (current) setRendered(page);
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
      task?.cancel();
    };
  }, [pdf, page]);
  if (failed) return <p role="status">{t("previewUnavailable")}</p>;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {pdf && (
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={page <= 1}
              onClick={() => setPage((n) => n - 1)}
            >
              {t("previousPage")}
            </Button>
            <span aria-live="polite">
              {t("pdfPage", { page: format.number(page), total: format.number(pdf.numPages) })}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={page >= pdf.numPages}
              onClick={() => setPage((n) => n + 1)}
            >
              {t("nextPage")}
            </Button>
          </>
        )}
      </div>
      {rendered !== page && <p role="status">{t("previewLoading")}</p>}
      <canvas
        ref={canvas}
        role="img"
        aria-label={label}
        data-rendered-page={rendered || undefined}
        className="h-auto max-w-full"
      />
    </>
  );
}
