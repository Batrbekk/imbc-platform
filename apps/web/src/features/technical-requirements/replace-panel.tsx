import { MAX_FILE_BYTES, type TechnicalRequirementsKind } from "@imbc/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";

import { useFormat } from "@/i18n/format";
import { Button } from "@/portal/ui/button";
import { ErrorState } from "@/portal/ui/error-state";
import { Field } from "@/portal/ui/field";
import { FilePicker, PickedFile } from "@/portal/ui/file-picker";
import { FormGrid } from "@/portal/ui/form-grid";
import { Panel } from "@/portal/ui/panel";

import { adminProduct, currentAdminView, maintainRequirements, requirementsAdminIssue, type Reviewer } from "./admin-data";

/**
 * SME-06, флоу прототипа (sme.js `upload`, `formPanel('upload')`): «Загрузить / заменить STR|KTRE» открывается из меню
 * строки прямо во вкладке «STR и KTRE» — окно с полем «Вложение» (PDF), «Отмена» и «Загрузить»; после сохранения окно
 * закрывается, список обновляется, тост «Сохранено». Запись — существующий API замены документа продукта; перед
 * отправкой читается текущий документ продукта, чтобы сервер отклонил замену уже изменённой записи.
 * Отметка «PDF подготовлен IMBC…» остаётся: сервер принимает файл только с этим подтверждением.
 */
export function ReplaceDocumentPanel({
  reviewer,
  productId,
  productLabel,
  kind,
  close,
  saved,
}: {
  reviewer: Reviewer;
  productId: string;
  productLabel: string;
  kind: TechnicalRequirementsKind;
  close: () => void;
  saved: () => void;
}) {
  const t = useTranslations("expertPublication"),
    admin = useTranslations("technicalRequirementsAdmin"),
    names = useTranslations("technicalRequirements"),
    viewer = useTranslations("portal.viewer"),
    ui = useTranslations("portal.ui"),
    format = useFormat(),
    fileId = useId(),
    consentId = useId();
  const [file, setFile] = useState<File | null>(null),
    [prepared, setPrepared] = useState(false),
    [tried, setTried] = useState(false);
  const product = useQuery({
    queryKey: ["technical-requirements", "replace", reviewer.expectedAccountId, reviewer.expectedOrganizationId, productId],
    queryFn: ({ signal }) => adminProduct(reviewer, productId, null, signal),
    ...currentAdminView,
  });
  const upload = useMutation({
    mutationFn: (picked: File) => maintainRequirements(reviewer, { type: "upload", product: product.data!.product, kind, file: picked }),
    retry: false,
    onSuccess: saved,
  });
  const fileValid = file !== null && file.size > 0 && file.size <= MAX_FILE_BYTES && /\.pdf$/iu.test(file.name);
  const busy = upload.isPending;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTried(true);
    if (!product.data || !fileValid || !prepared || busy) return;
    upload.mutate(file);
  }
  const fileError = tried && !file ? admin("badPdf") : file && !fileValid ? admin("badPdf") : undefined;
  return (
    <Panel
      open
      title={t("replace", { kind: names(kind) })}
      eyebrow={`${names(kind)} / ${productLabel}`}
      icon="upload-simple"
      kind="sme-upload"
      dirty={!!file && !busy}
      onClose={close}
      footer={
        <>
          <Button label={ui("cancel")} data-fa="close-panel" disabled={busy} />
          <Button primary type="submit" form="sme-upload-form" data-fa="sme-submit" label={busy ? admin("saving") : t("upload")} disabled={busy || !product.data} />
        </>
      }
    >
      {product.isError ? (
        <ErrorState title={admin(requirementsAdminIssue(product.error))} onRetry={() => void product.refetch()} />
      ) : (
        <form id="sme-upload-form" className="sme-form" noValidate onSubmit={submit}>
          <FormGrid cols={1}>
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
                    setPrepared(false);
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
            <label className="admin-check sme-upload-consent" htmlFor={consentId}>
              <input id={consentId} type="checkbox" checked={prepared} disabled={busy || !fileValid} onChange={(event) => setPrepared(event.currentTarget.checked)} />
              <span>{admin("prepared")}</span>
            </label>
          </FormGrid>
          {tried && fileValid && !prepared ? <p className="sme-error" role="alert">{t("confirmPrepared")}</p> : null}
          {upload.isError ? <p className="sme-error" role="alert">{admin(requirementsAdminIssue(upload.error))}</p> : null}
        </form>
      )}
    </Panel>
  );
}
