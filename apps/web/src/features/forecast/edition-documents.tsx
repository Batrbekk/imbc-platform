import { useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "use-intl";
import { portalForecastReadSchema, type PortalForecastDesk } from "@imbc/contracts";
import { Panel } from "@/portal/ui/panel";
import { useFormat } from "@/i18n/format";
import { saveBlob } from "@/lib/save-blob";
import { Button } from "@/portal/ui/button";
import { FileViewer, readFileBytes } from "@/portal/ui/file-viewer";
import { Disclosure } from "@/portal/ui/disclosure";
import { ProtectedPageViewer } from "@/portal/ui/page-viewer";
import { Icon } from "@/portal/ui/icon";
import { SearchInput } from "@/portal/ui/search-input";
import { EmptyState } from "@/portal/ui/empty-state";
import { api, ApiError } from "@/lib/api";
import { readProtectedPage } from "@/features/technical-requirements/page-image";
import {fh,polling,useForecastRoutes,type ForecastScope} from "./publication-session";
import { useForecastDocuments } from "./forecast-documents";
export type { ForecastScope } from "./publication-session";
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
  const routes = useForecastRoutes();
  const t = useTranslations("portalForecastEditions"),
    ui = useTranslations("portal.ui"),
    viewer = useTranslations("portal.viewer"),
    fmt = useFormat();
  const path = admin
    ? `/api${routes.api}/editions/${target}/commodities/${item.commodityId}/page`
    : `/api/v1/forecast/commodity-documents/${target}/${item.commodityId}/page`;
  // SYS-04, A-32: общий просмотрщик страниц. Временный 503 не убирает показанный лист: причина и «Повторить» —
  // в том же окне; повтор читает тот же документ с той же страницей и масштабом. Отказ в доступе (403/409) —
  // без повтора, лист скрывается.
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
      <ProtectedPageViewer
        queryKey={["portal-forecast-page", scope, target, item.commodityId, admin]}
        read={(page, zoom, signal) => readProtectedPage(path, scope, page, zoom, signal, fh(scope))}
        alt={(page) => viewer("pageAlt", { name: item.label, page: fmt.number(page) })}
        fatal={isAccessLoss}
        fatalMessage={() => t("error")}
        refetchInterval={15000}
      />
    </Panel>
  );
}
const isAccessLoss = (error: unknown) =>
  error instanceof ApiError && (error.status === 401 || error.status === 403 || error.status === 409);
export function PdfRows({
  items,
  open,
  upload,
  uploadable = () => true,
  busy,
}: {
  items: PortalForecastDesk["items"];
  open: (x: PortalForecastDesk["items"][number]) => void;
  upload?: (id: string, f: File) => void;
  /** A published commodity only gets a missing PDF (решение владельца 01.12.2026). */
  uploadable?: (row: PortalForecastDesk["items"][number]) => boolean;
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
            {upload && uploadable(row) && (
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
  const q = useForecastDocuments(scope, editionId);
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
      {/* A-13: у направления без опубликованного PDF — понятное пустое состояние, а не пустой просмотрщик. */}
      {!q.isLoading && !q.isError && current ? (
        <div role="status">
          <EmptyState icon="file-pdf" title={t("missing")} subtitle={t("missingHint")} />
        </div>
      ) : (
        <p role={q.isError ? "alert" : "status"}>{t(q.isLoading ? "load" : "error")}</p>
      )}
    </Panel>
  );
}
/** Only the generated manufacturer selection is downloadable. The publisher's files still use the page viewer. */
function SelectionDownload({ url, disabled }: { url: string; disabled: boolean }) {
  const t = useTranslations("portalForecastEditions");
  const pending = useRef<AbortController | null>(null);
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  useLayoutEffect(() => () => pending.current?.abort(), [url]);
  async function download() {
    if (disabled || pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setState("busy");
    try {
      const response = await fetch(url, { signal: request.signal, credentials: "same-origin", cache: "no-store", redirect: "error" });
      if (!response.ok || response.headers.get("content-type")?.split(";")[0].trim() !== "application/pdf") throw Error("Unavailable PDF");
      const pdf = await response.blob();
      if (!pdf.size) throw Error("Empty PDF");
      if (!request.signal.aborted) {
        saveBlob(pdf, "IMBC-forecast-selection.pdf");
        setState("idle");
      }
    } catch {
      if (!request.signal.aborted) setState("failed");
    } finally {
      pending.current = null;
    }
  }
  return <>
    <Button icon="download-simple" disabled={disabled || state === "busy"} aria-busy={state === "busy"}
      label={t("downloadSelection")} onClick={() => void download()} />
    {state === "failed" && <span role="alert" className="text-sm text-destructive">{t("downloadSelectionFailed")}</span>}
  </>;
}
export function ReaderForecastDocuments({ scope, editionId, selection }: { scope: ForecastScope; editionId: string; selection?: {query:string;total:number} }) {
  const t = useTranslations("portalForecastEditions"),
    [opened, set] = useState(false),
    [id, pick] = useState<string | null>(null);
  const [report, setReport] = useState(false);
  const format=useFormat();
  const params=new URLSearchParams(selection?.query);
  params.set("editionId",editionId); params.delete("offset"); params.delete("size");
  const reportUrl = "/api/v1/forecast/selection.pdf?" + params;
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
            setReport(false);
            pick(null);
          }}
          dirty={false}
          kind="forecast-documents"
          icon="files"
        >
          {selection && <div className="pub-pdf-line">
            <span className="pub-pdf-icon"><Icon name="file-pdf" /></span>
            <div><strong>{t("selectionPdf", {total:format.number(selection.total)})}</strong>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <SelectionDownload key={reportUrl} url={reportUrl} disabled={!selection.total} />
                <Button disabled={!selection.total} label={t("view")} onClick={()=>setReport(true)} />
              </div>
            </div>
          </div>}
          {selection ? <Disclosure title={t("sourcePdfs")}>{data ? <CommodityDirectory items={data.items} open={pick} /> :
            <p role="status">{t(q.isError || !!q.data ? "error" : "load")}</p>}</Disclosure> : !data ? (
            <p role={q.isError ? "alert" : "status"}>{t(q.isError || !!q.data ? "error" : "load")}</p>
          ) : (
            <CommodityDirectory items={data.items} open={(commodityId) => pick(commodityId)} />
          )}
        </Panel>
      )}
      {opened && report && selection && <Panel open title={t("selectionPdf",{total:format.number(selection.total)})} kind="forecast-pdf" icon="file-pdf" dirty={false} onClose={()=>setReport(false)}>
        <FileViewer queryKey={["forecast-selection",scope,params.toString()]} mediaType="application/pdf" name={t("forecast")}
          read={signal=>readFileBytes(reportUrl,null,signal)} />
      </Panel>}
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

/**
 * B-13: «PDF по направлениям» — направления с PDF первыми, поиск по названию и фильтр «Только с PDF»: единственный
 * доступный документ виден с первого экрана, а не через 200 строк «PDF не приложен».
 */
function CommodityDirectory({
  items,
  open,
}: {
  items: { commodityId: string; label: string; available: boolean }[];
  open: (commodityId: string) => void;
}) {
  const t = useTranslations("portalForecastEditions"),
    fmt = useFormat();
  const [query, setQuery] = useState(""),
    [onlyPdf, setOnlyPdf] = useState(false);
  if (!items.length) return <p>{t("notAvailable")}</p>;
  const withPdf = items.filter((i) => i.available).length;
  const needle = query.trim().toLocaleLowerCase();
  const shown = items
    .filter((i) => (!onlyPdf || i.available) && (!needle || i.label.toLocaleLowerCase().includes(needle)))
    .sort((a, b) => Number(b.available) - Number(a.available));
  return (
    <div className="pub-pdf-directory">
      <div className="pub-pdf-tools">
        <SearchInput value={query} onChange={setQuery} placeholder={t("searchCommodity")} />
        <label className="pub-pdf-only">
          <input type="checkbox" checked={onlyPdf} onChange={(event) => setOnlyPdf(event.target.checked)} />
          <span>{t("onlyWithPdf")}</span>
        </label>
        <small className="pub-pdf-count" aria-live="polite">
          {t("withPdf", { count: withPdf, shown: fmt.number(withPdf), total: fmt.number(items.length) })}
        </small>
      </div>
      <div className="pub-pdf-list">
        {shown.length ? (
          shown.map((i) => (
            <div className="pub-pdf-line" key={i.commodityId} data-pdf-available={i.available || undefined}>
              <span className="pub-pdf-icon">
                <Icon name="file-pdf" />
              </span>
              <div>
                <strong>{i.label}</strong>
                {i.available ? (
                  <button type="button" className="pub-file-link" onClick={() => open(i.commodityId)}>
                    {t("view")}
                  </button>
                ) : (
                  <small>{t("missing")}</small>
                )}
              </div>
            </div>
          ))
        ) : (
          <p role="status">{t("noCommodityMatch")}</p>
        )}
      </div>
    </div>
  );
}
