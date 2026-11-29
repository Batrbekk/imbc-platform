import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "use-intl";
import { portalForecastReadSchema, type PortalForecastDesk, type TechnicalRequirementsZoom } from "@imbc/contracts";
import { Panel } from "@/portal/ui/panel";
import { useFormat } from "@/i18n/format";
import { Button, GhostButton } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";
import { api } from "@/lib/api";
import { readProtectedPage } from "@/features/technical-requirements/page-image";
export type ForecastScope = { expectedAccountId: string; expectedOrganizationId: string };
export const fh = (s: ForecastScope) => ({
  "x-imbc-forecast-account": s.expectedAccountId,
  "x-imbc-forecast-organization": s.expectedOrganizationId,
});
export const polling = { retry: false, gcTime: 0, refetchInterval: 30000, refetchIntervalInBackground: false } as const;
function Bitmap({ src, label, scale, page }: { src: string; label: string; scale: number; page: number }) {
  const t = useTranslations("portalForecastEditions"),
    ref = useRef<HTMLCanvasElement>(null),
    [status, mark] = useState<"loading" | "ready" | "error">("loading");
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let alive = true;
    const im = new Image();
    mark("loading");
    im.onload = () => {
      if (!alive) return;
      try {
        const ctx = canvas.getContext("2d");
        if (!ctx || !im.naturalWidth || !im.naturalHeight) throw Error();
        canvas.width = im.naturalWidth;
        canvas.height = im.naturalHeight;
        ctx.drawImage(im, 0, 0);
        mark("ready");
      } catch {
        mark("error");
      }
    };
    im.onerror = () => {
      if (alive) mark("error");
    };
    im.src = src;
    return () => {
      alive = false;
      im.onload = im.onerror = null;
      canvas.width = 0;
      canvas.height = 0;
    };
  }, [src]);
  return (
    <>
      {status !== "ready" && (
        <div data-pdf-status role={status === "error" ? "alert" : "status"}>
          {t(status === "error" ? "error" : "load")}
        </div>
      )}
      <canvas
        ref={ref}
        data-pdf-page={page}
        role="img"
        aria-label={label}
        hidden={status !== "ready"}
        style={{ width: scale + "%", height: "auto" }}
      />
    </>
  );
}
export function PdfPanel({
  scope,
  target,
  item,
  admin,
  close,
}: {
  scope: ForecastScope;
  target: string;
  item: { commodityId: string; label: string };
  admin: boolean;
  close: () => void;
}) {
  const t = useTranslations("portalForecastEditions"),
    ui = useTranslations("portal.ui"),
    fmt = useFormat(),
    [page, set] = useState(1),
    [scale, setScale] = useState(100);
  const zoom: TechnicalRequirementsZoom = scale <= 100 ? "fit" : scale <= 150 ? "large" : "detail";
  const path = admin
    ? `/api/v1/admin/forecast/editions/${target}/commodities/${item.commodityId}/page`
    : `/api/v1/forecast/commodity-documents/${target}/${item.commodityId}/page`;
  const q = useQuery({
    queryKey: ["portal-forecast-page", scope, target, item.commodityId, admin, page, zoom],
    queryFn: ({ signal }) => readProtectedPage(path, scope, page, zoom, signal, fh(scope)),
    ...polling,
    refetchInterval: 15000,
  });
  const data = q.isError ? undefined : q.data,
    caption = data ? t("page", { n: fmt.number(page), total: fmt.number(data.pages) }) : "—";
  useEffect(() => {
    const block = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p") e.preventDefault();
    };
    window.addEventListener("keydown", block);
    return () => window.removeEventListener("keydown", block);
  }, []);
  return (
    <Panel
      open
      title={item.label}
      eyebrow={t("forecast") + " / PDF"}
      icon="file-pdf"
      kind="forecast-pdf"
      dirty={false}
      onClose={close}
      footer={
        <>
          <p className="mfr-doc-readonly">
            <Icon name="eye" />
            {t("readOnly")}
          </p>
          <Button label={ui("close")} data-fa="close-panel" />
        </>
      }
    >
      <div className="mfr-doc-toolbar forecast-pdf-toolbar">
        <div className="mfr-doc-zoom">
          <GhostButton
            data-fa="forecast-pdf-step"
            data-fv="-1"
            icon="caret-left"
            label={t("prev")}
            disabled={!data || page === 1}
            onClick={() => set(page - 1)}
          />
          <span data-pdf-page aria-live="polite">
            {caption}
          </span>
          <GhostButton
            data-fa="forecast-pdf-step"
            data-fv="1"
            icon="caret-right"
            label={t("more")}
            disabled={!data || page >= data.pages}
            onClick={() => set(page + 1)}
          />
        </div>
        <div className="mfr-doc-zoom">
          <GhostButton
            data-fa="forecast-pdf-zoom"
            data-fv="-25"
            icon="minus"
            label={t("zoomOut")}
            disabled={!data || scale <= 75}
            onClick={() => setScale(scale - 25)}
          />
          <span data-pdf-scale>{fmt.percent(scale / 100)}</span>
          <GhostButton
            data-fa="forecast-pdf-zoom"
            data-fv="25"
            icon="plus"
            label={t("zoomIn")}
            disabled={!data || scale >= 175}
            onClick={() => setScale(scale + 25)}
          />
          <Button
            small
            data-fa="forecast-pdf-zoom"
            data-fv="fit"
            label={t("fit")}
            disabled={!data}
            onClick={() => setScale(100)}
          />
        </div>
      </div>
      <div className="forecast-pdf-canvas" onContextMenu={(e) => e.preventDefault()}>
        {q.isError ? (
          <div role="alert">{t("error")}</div>
        ) : data ? (
          <Bitmap
            key={target + item.commodityId + page + zoom}
            src={data.src}
            page={page}
            label={item.label + " — " + caption}
            scale={scale}
          />
        ) : (
          <div data-pdf-status role="status">
            {t("load")}
          </div>
        )}
      </div>
    </Panel>
  );
}
export function PdfRows({
  items,
  open,
  upload,
  busy,
}: {
  items: PortalForecastDesk["items"];
  open: (x: PortalForecastDesk["items"][number]) => void;
  upload?: (id: string, f: File) => void;
  busy?: boolean;
}) {
  const t = useTranslations("portalForecastEditions");
  return (
    <div className="pub-pdf-list">
      {items.length ? (
        items.map((row) => (
          <div key={row.commodityId} className="pub-pdf-line">
            <span className="pub-pdf-icon">
              <Icon name="file-pdf" />
            </span>
            <div>
              <strong>{row.label}</strong>
              {row.available && row.document ? (
                <button className="pub-file-link" type="button" onClick={() => open(row)}>
                  {row.document.name}
                </button>
              ) : (
                <small>{t("missing")}</small>
              )}
            </div>
            {upload && (
              <label className="button button--secondary pub-file-label">
                <Icon name="upload-simple" />
                {t(row.available ? "replacePdf" : "addPdf")}
                <input
                  type="file"
                  accept=".pdf,application/pdf"
                  aria-label={t(row.available ? "replacePdf" : "addPdf") + " " + row.label}
                  disabled={busy}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) upload(row.commodityId, f);
                    e.target.value = "";
                  }}
                />
              </label>
            )}
          </div>
        ))
      ) : (
        <p>{t("notAvailable")}</p>
      )}
    </div>
  );
}
export function RowForecastDocument({
  scope,
  editionId,
  commodityId,
  label,
  close,
}: {
  scope: ForecastScope;
  editionId: string;
  commodityId: string;
  label: string;
  close: () => void;
}) {
  const t = useTranslations("portalForecastEditions");
  const q = useQuery({
    queryKey: ["forecast-documents", scope, editionId],
    queryFn: ({ signal }) =>
      api<unknown>("/v1/forecast/commodity-documents", { headers: fh(scope), signal, passive: true }).then((r) =>
        portalForecastReadSchema.parse(r),
      ),
    ...polling,
  });
  const current = !q.isError && q.data?.versionId === editionId ? q.data : undefined,
    item = current?.items.find((x) => x.commodityId === commodityId && x.available);
  if (current?.releaseId && item)
    return (
      <PdfPanel
        key={current.releaseId + commodityId}
        scope={scope}
        target={current.releaseId}
        item={item}
        admin={false}
        close={close}
      />
    );
  return (
    <Panel open title={label} icon="file-pdf" kind="forecast-pdf" dirty={false} onClose={close}>
      <p role={q.isError ? "alert" : "status"}>
        {t(q.isLoading ? "load" : q.isError || !current ? "error" : "missing")}
      </p>
    </Panel>
  );
}
export function ReaderForecastDocuments({ scope, editionId }: { scope: ForecastScope; editionId: string }) {
  const t = useTranslations("portalForecastEditions"),
    [opened, set] = useState(false),
    [id, pick] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["forecast-documents", scope, editionId],
    queryFn: ({ signal }) =>
      api<unknown>("/v1/forecast/commodity-documents", { headers: fh(scope), signal, passive: true }).then((r) =>
        portalForecastReadSchema.parse(r),
      ),
    ...polling,
    enabled: opened,
  });
  const data = !q.isError && q.data?.versionId === editionId ? q.data : undefined,
    item = data?.items.find((a) => a.commodityId === id && a.available);
  return (
    <>
      <Button icon="files" label={t("byCommodity")} onClick={() => set(true)} />
      {opened && (
        <Panel
          open
          title={t("byCommodity")}
          onClose={() => {
            set(false);
            pick(null);
          }}
          dirty={false}
          kind="forecast-documents"
          icon="files"
        >
          {!data ? (
            <p role={q.isError ? "alert" : "status"}>{t(q.isError || !!q.data ? "error" : "load")}</p>
          ) : (
            <div className="pub-pdf-list">
              {data.items.length ? (
                data.items.map((i) => (
                  <div className="pub-pdf-line" key={i.commodityId}>
                    <span className="pub-pdf-icon">
                      <Icon name="file-pdf" />
                    </span>
                    <div>
                      <strong>{i.label}</strong>
                      {i.available ? (
                        <button type="button" className="pub-file-link" onClick={() => pick(i.commodityId)}>
                          {t("view")}
                        </button>
                      ) : (
                        <small>{t("missing")}</small>
                      )}
                    </div>
                  </div>
                ))
              ) : (
                <p>{t("notAvailable")}</p>
              )}
            </div>
          )}
        </Panel>
      )}
      {opened && item && data?.releaseId && (
        <PdfPanel
          key={data.releaseId + id}
          scope={scope}
          target={data.releaseId}
          item={item}
          admin={false}
          close={() => pick(null)}
        />
      )}
    </>
  );
}
