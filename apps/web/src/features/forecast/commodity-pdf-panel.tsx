import { useId, useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MAX_FILE_BYTES, portalForecastDeskSchema, type PortalForecastDesk } from "@imbc/contracts";
import { useLocale, useTranslations } from "use-intl";
import { api, ApiError } from "@/lib/api";
import { useFormat } from "@/i18n/format";
import { Button } from "@/portal/ui/button";
import { EmptyState } from "@/portal/ui/empty-state";
import { ErrorState } from "@/portal/ui/error-state";
import { Field } from "@/portal/ui/field";
import { FilePicker, PickedFile } from "@/portal/ui/file-picker";
import { FormGrid } from "@/portal/ui/form-grid";
import { Panel } from "@/portal/ui/panel";
import { SearchCombobox } from "@/portal/ui/search-combobox";
import { fh, polling, useForecastRoutes, useHistory, type ForecastScope } from "./publication-session";

type Commodity = PortalForecastDesk["items"][number];

/**
 * SME-06, флоу прототипа (sme.js `upload('pdf')`, решение владельца 06.12.2026 «да делай как у Руслана»): одна форма
 * «Товарное направление» + «Вложение» → «Загрузить», без шага выбора выпуска; после сохранения окно закрывается, тост
 * «Сохранено».
 * Сервер хранит PDF направления в выпуске прогноза (`POST …/editions/:version/commodities/:commodity/pdf` с ревизией
 * выпуска), поэтому окно само берёт текущий опубликованный выпуск (`GET …/editions` → `current.versionId`) и его
 * направления; пользователю выпуск не показывается. Решение владельца 01.12.2026: в опубликованном выпуске PDF
 * добавляется только направлению без PDF, приложенный не заменяется — такие направления видны в списке, но недоступны.
 * PDF черновика прикладывается в мастере импорта и на странице выпуска.
 */
export function CommodityPdfPanel({
  scope,
  checking,
  close,
  saved,
}: {
  scope: ForecastScope;
  checking: boolean;
  close: () => void;
  saved: () => void;
}) {
  const t = useTranslations("expertPublication"),
    p = useTranslations("portalForecastEditions"),
    a = useTranslations("forecastAdmin"),
    viewer = useTranslations("portal.viewer"),
    ui = useTranslations("portal.ui"),
    format = useFormat(),
    locale = useLocale(),
    qc = useQueryClient(),
    routes = useForecastRoutes(),
    commodityId = useId(),
    fileId = useId();
  const [term, setTerm] = useState(""),
    [chosen, choose] = useState<Commodity | null>(null),
    [file, setFile] = useState<File | null>(null),
    [tried, setTried] = useState(false);
  const history = useHistory(scope);
  const versionId = history.data?.current?.versionId;
  const deskKey = ["portal-forecast-desk", scope, versionId] as const;
  const desk = useQuery({
    queryKey: deskKey,
    queryFn: ({ signal }) =>
      api<unknown>(routes.api + "/editions/" + versionId, { headers: fh(scope), signal, passive: true }).then((v) =>
        portalForecastDeskSchema.parse(v),
      ),
    ...polling,
    enabled: !checking && !!versionId,
  });
  const items = useMemo(
    () => [...(desk.data?.items ?? [])].sort((x, y) => x.label.localeCompare(y.label, locale)),
    [desk.data, locale],
  );
  const query = term.trim().toLocaleLowerCase(locale);
  const matches =
    chosen && term === chosen.label ? items : items.filter((i) => !query || i.label.toLocaleLowerCase(locale).includes(query));
  const upload = useMutation({
    mutationFn: async ({ commodity, picked, revision }: { commodity: string; picked: File; revision: number }) => {
      const body = new FormData();
      body.set("file", picked);
      const value = portalForecastDeskSchema.parse(
        await api<unknown>(routes.api + "/editions/" + versionId + "/commodities/" + commodity + "/pdf", {
          method: "POST",
          headers: { ...fh(scope), "x-imbc-forecast-revision": String(revision) },
          body,
        }),
      );
      if (value.versionId !== versionId) throw Error("edition");
      return value;
    },
    retry: false,
    onSuccess: (value) => {
      qc.setQueryData(deskKey, value);
      void qc.invalidateQueries({ queryKey: ["portal-forecast-history", scope] });
      void qc.invalidateQueries({ queryKey: ["forecast-documents"] });
      saved();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) {
        choose(null);
        setTerm("");
        void desk.refetch();
      }
    },
  });
  const busy = upload.isPending;
  const fileValid = file !== null && file.size > 0 && file.size <= MAX_FILE_BYTES && /\.pdf$/iu.test(file.name);
  const ready = !!desk.data && !!versionId && desk.data.revision > 0;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTried(true);
    if (!ready || !chosen || chosen.document || !fileValid || busy) return;
    upload.mutate({ commodity: chosen.commodityId, picked: file, revision: desk.data!.revision });
  }
  const commodityError = tried && !chosen ? t("selectOne") : undefined;
  const fileError = (tried && !file) || (file && !fileValid) ? p("badPdf") : undefined;
  const uploadError = upload.isError
    ? upload.error instanceof ApiError && (upload.error.status === 409 || upload.error.status === 403)
      ? p("conflict")
      : a("failed")
    : null;
  const failed = history.isError || desk.isError;
  const empty = !failed && history.isSuccess && !versionId;
  const loading = !failed && !empty && (checking || history.isPending || desk.isPending);
  return (
    <Panel
      open
      title={t("pdf")}
      icon="upload-simple"
      kind="forecast-commodity-pdf"
      dirty={(!!file || !!chosen) && !busy}
      onClose={close}
      footer={
        <>
          <Button label={ui("cancel")} data-fa="close-panel" disabled={busy} />
          <Button
            primary
            type="submit"
            form="forecast-pdf-form"
            data-fa="sme-submit"
            label={busy ? a("loading") : t("upload")}
            disabled={busy || !ready}
          />
        </>
      }
    >
      {failed ? (
        <ErrorState
          title={p("error")}
          onRetry={() => void (history.isError ? history.refetch() : desk.refetch())}
        />
      ) : empty ? (
        <EmptyState icon="file-pdf" title={t("noCurrentTitle")} subtitle={t("noCurrent")} />
      ) : loading ? (
        <p role="status">{p("load")}</p>
      ) : (
        <form id="forecast-pdf-form" className="sme-form" noValidate onSubmit={submit}>
          <FormGrid cols={1}>
            <Field id={commodityId} label={t("commodity")} hint={p("pdfLater")} required error={commodityError}>
              <SearchCombobox<Commodity>
                id={commodityId}
                items={matches}
                value={chosen}
                inputValue={term}
                disabled={busy}
                invalid={!!commodityError}
                itemKey={(i) => i.commodityId}
                itemLabel={(i) => i.label}
                itemDescription={(i) => (i.document ? t("pdfAttached") : null)}
                itemDisabled={(i) => !!i.document}
                placeholder={t("selectOne")}
                onInputValueChange={setTerm}
                onValueChange={(next) => {
                  choose(next);
                  setTerm(next?.label ?? "");
                  upload.reset();
                }}
              />
            </Field>
            <Field id={fileId} label={t("file")} required error={fileError}>
              <div className="file-picker-field">
                <FilePicker
                  id={fileId}
                  label={viewer(file ? "replace" : "choose")}
                  accept=".pdf,application/pdf"
                  disabled={busy}
                  invalid={!!fileError}
                  describedBy={fileId + "-state"}
                  onFiles={([picked]) => {
                    setFile(picked ?? null);
                    upload.reset();
                  }}
                />
                <div id={fileId + "-state"}>
                  {file ? (
                    <PickedFile
                      name={file.name}
                      state={fileValid ? "ready" : "error"}
                      meta={viewer("sizeMb", { size: format.number(Math.max(0.1, Math.round((file.size / 1024 ** 2) * 10) / 10)) })}
                    />
                  ) : (
                    <p className="text-xs text-muted-foreground">{viewer("pdfHint", { size: format.number(MAX_FILE_BYTES / 1024 ** 2) })}</p>
                  )}
                </div>
              </div>
            </Field>
          </FormGrid>
          {uploadError ? <p className="sme-error" role="alert">{uploadError}</p> : null}
        </form>
      )}
    </Panel>
  );
}
