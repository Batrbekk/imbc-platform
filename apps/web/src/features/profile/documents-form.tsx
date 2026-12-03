import { ProfileReviewNote } from "./review-notes";
import { entryDisplayName, type DocumentsRead, type DocumentsWrite } from "@imbc/contracts";
import { PlusIcon } from "lucide-react";
import { useLocale, useTranslations } from "use-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useFormat } from "@/i18n/format";
import { RequirementsLoading } from "./current-requirements";
import { useCurrentRequirements } from "./current-requirements-data";
import { hasFileContent } from "./file-capabilities";
import { DocumentArchive } from "./document-archive";
import { ProfileAttachments } from "./attachments";
import { useProfileFieldId, moveRow, useProfileChoices } from "./form-data";
import { formGridClass } from "@/portal/ui/form-grid-class";
import { ProfileChoiceField, ProfileGroupError, ProfileRowActions, ProfileTextField } from "./form-fields";
import { useProfileChange } from "./use-profile-change";
import type { SectionFieldErrors } from "./section-draft";

export function DocumentsForm({
  value,
  source,
  onChange,
  disabled,
  errors,
}: {
  value: DocumentsWrite;
  source: DocumentsRead;
  onChange: (value: DocumentsWrite) => void;
  disabled: boolean;
  errors: SectionFieldErrors;
}) {
  const update = useProfileChange(value, onChange);
  const fieldId = useProfileFieldId();
  const t = useTranslations("profileDocuments");
  const records = useTranslations("profileRecords");
  const locale = useLocale() as "en" | "ru" | "kk";
  const format = useFormat();
  const current = useCurrentRequirements("documents", !disabled);
  const requiredTypes = disabled ? source.requiredTypes : (current.data?.requiredTypes ?? []);
  const selected = [
    ...requiredTypes,
    ...source.requiredTypes,
    ...source.documents.flatMap((item) => (item.documentType ? [item.documentType] : [])),
  ];
  const types = useProfileChoices("document_type", selected);
  function change(index: number, patch: Partial<DocumentsWrite["documents"][number]>) {
    const identityId = value.documents[index]?.identityId;
    update((current) => ({
      documents: current.documents.map((row) => (row.identityId === identityId ? { ...row, ...patch } : row)),
    }));
  }
  function add(documentTypeId: string | null = null) {
    update((current) => ({
      documents: [
        ...current.documents,
        { identityId: crypto.randomUUID(), documentTypeId, customName: null, fileId: null },
      ],
    }));
  }
  const requiredIds = new Set(requiredTypes.map((type) => type.id));
  const rows = value.documents.map((row, index) => ({ row, index }));
  const files = rows.flatMap(({ row }) => {
    const file = source.documents.find((item) => item.identityId === row.identityId)?.file;
    return file && row.fileId === file.fileId ? [file] : [];
  });
  function documentRow(row: DocumentsWrite["documents"][number], index: number) {
    const saved = source.editable.documents.find((item) => item.identityId === row.identityId);
    const record = source.documents.find((item) => item.identityId === row.identityId);
    const custom = types.choices.find((item) => item.value === row.documentTypeId)?.customNameAllowed;
    const status = JSON.stringify(saved) !== JSON.stringify(row) ? "unsaved" : (record?.status ?? "missing");
    return (
      <Card key={row.identityId} id={fieldId(`documents.${index}`)}>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CardTitle>
              {row.customName ||
                types.choices.find((type) => type.value === row.documentTypeId)?.label ||
                t("number", { number: format.number(index + 1) })}
            </CardTitle>
            <Badge variant="secondary">{records(`status.${status}`)}</Badge>
            {!disabled && (
              <ProfileRowActions
                index={index}
                count={value.documents.length}
                disabled={disabled}
                onMove={(to) =>
                  update((current) => ({
                    documents: moveRow(
                      current.documents,
                      current.documents.findIndex((item) => item.identityId === row.identityId),
                      to,
                    ),
                  }))
                }
                onRemove={() =>
                  update((current) => ({
                    documents: current.documents.filter((item) => item.identityId !== row.identityId),
                  }))
                }
              />
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <ProfileReviewNote kind="document" id={row.identityId} />
          <ProfileGroupError path={`documents.${index}.identityId`} errors={errors} />
          {/* Компоновка форм (QA 02.12): вид документа и его название — парой, файл — на всю ширину. */}
          <div className={formGridClass(2)}>
          <ProfileChoiceField
            path={`documents.${index}.documentTypeId`}
            label={t("type")}
            value={row.documentTypeId}
            disabled={disabled || types.isPending || types.isError}
            errors={errors}
            choices={types.choices}
            onChange={(documentTypeId) => change(index, { documentTypeId, customName: null })}
          />
          {(custom || row.customName !== null) && (
            <ProfileTextField
              path={`documents.${index}.customName`}
              label={t("name")}
              value={row.customName}
              disabled={disabled}
              errors={errors}
              onChange={(customName) => change(index, { customName })}
            />
          )}
          </div>
          <ProfileAttachments
            target={{ kind: "documents", purpose: "document_file" }}
            path={`documents.${index}.fileId`}
            label={t("file")}
            ids={row.fileId ? [row.fileId] : []}
            files={record?.file ? [record.file] : []}
            multiple={false}
            disabled={disabled}
            errors={errors}
            onChange={(ids) => change(index, { fileId: ids[0] ?? null })}
          />
        </CardContent>
      </Card>
    );
  }
  const extra = rows.filter(({ row }) => !requiredIds.has(row.documentTypeId ?? ""));
  return (
    <div className="mfr-stack">
      <div className="mfr-document-tools">
        <p className="text-sm text-muted-foreground">{t("hint")}</p>
        <DocumentArchive files={files} />
      </div>
      {!disabled && (
        <RequirementsLoading pending={current.isPending} error={current.isError} retry={() => void current.refetch()} />
      )}
      {types.isError && <p role="alert">{records("referenceError")}</p>}
      <ProfileGroupError path="documents" errors={errors} />
      {requiredTypes.map((type, index) => {
        const matching = rows.filter(({ row }) => row.documentTypeId === type.id);
        const provided = matching.some(({ row }) => {
          const file = source.documents.find((item) => item.identityId === row.identityId)?.file;
          return row.fileId === file?.fileId && hasFileContent(file);
        });
        const unsaved = matching.some(
          ({ row }) =>
            row.fileId &&
            row.fileId !== source.editable.documents.find((item) => item.identityId === row.identityId)?.fileId,
        );
        return (
          <section key={type.id} id={fieldId(`requiredTypes.${index}`)} className="profile-card mfr-card">
            <header className="profile-card-header">
              <h3>{entryDisplayName(type.names, locale, type.code)}</h3>
              <span className={"badge badge--" + (provided ? "success" : "neutral")}>
                {provided ? t("provided") : unsaved ? records("status.unsaved") : records("status.missing")}
              </span>
            </header>
            <div className="profile-card-body">
              <p className="text-sm text-muted-foreground">{t("required")}</p>
              {matching.length ? (
                matching.map(({ row, index }) => documentRow(row, index))
              ) : (
                <>
                  {!disabled && (
                    <Button type="button" variant="outline" onClick={() => add(type.id)}>
                      <PlusIcon />
                      {t("add")}
                    </Button>
                  )}
                </>
              )}
            </div>
          </section>
        );
      })}
      <section className="profile-card mfr-card">
        <header className="profile-card-header">
          <h3>{t("additional")}</h3>
          {!disabled && (
            <Button type="button" variant="outline" onClick={() => add()}>
              <PlusIcon />
              {t("add")}
            </Button>
          )}
        </header>
        <div className="profile-card-body">
          {extra.length ? extra.map(({ row, index }) => documentRow(row, index)) : <p>{t("empty")}</p>}
        </div>
      </section>
    </div>
  );
}
