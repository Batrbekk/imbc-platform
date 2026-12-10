import { ProfileReviewNote, useRejectedItem } from "./review-notes";
import { entryDisplayName, type DocumentsRead, type DocumentsWrite, type ProfileFile } from "@imbc/contracts";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
import { Badge } from "@/portal/ui/badge";
import { formGridClass, formGridFull } from "@/portal/ui/form-grid-class";
import { RequirementsLoading } from "./current-requirements";
import { useCurrentRequirements } from "./current-requirements-data";
import { canDownloadFile, hasFileContent } from "./file-capabilities";
import { DocumentArchive } from "./document-archive";
import { ProfileAttachments } from "./attachments";
import { FileActions, ProfileFileLine, useFileMeta } from "./file-line";
import { useProfileFieldId, useProfileChoices, requiredErrors } from "./form-data";
import { ProfileChoiceField, ProfileGroupError, ProfileTextField } from "./form-fields";
import { Note } from "./profile-card";
import { RecordEditor, type RecordListActions } from "./record-editor";
import { StaffFilePreview } from "./staff-file-preview";
import { useProfileChange } from "./use-profile-change";
import type { SectionFieldErrors } from "./section-draft";

type Document = DocumentsWrite["documents"][number];

/**
 * «Документы» (PP:528 `docs`): подсказка и «Скачать все (ZIP)», по карточке на обязательный документ (MAN-37:
 * свидетельство о регистрации, устав) и карточка «Дополнительные документы». Замечание владельца 06.12.2026:
 * одна карточка на документ, у обязательного тип не выбирается и не двигается, строка файла — имя, размер, дата,
 * действия. Загрузка и замена — окно записи с полем файла, как `showRowForm` прототипа.
 */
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
  const view = useTranslations("profileView");
  const workspace = useTranslations("manufacturerProfileWorkspace");
  const records = useTranslations("profileRecords");
  const locale = useLocale() as "en" | "ru" | "kk";
  const format = useFormat();
  const meta = useFileMeta();
  const rejected = useRejectedItem();
  const [preview, setPreview] = useState<ProfileFile | null>(null);
  const current = useCurrentRequirements("documents", !disabled);
  const requiredTypes = disabled ? source.requiredTypes : (current.data?.requiredTypes ?? []);
  const selected = [
    ...requiredTypes,
    ...source.requiredTypes,
    ...source.documents.flatMap((item) => (item.documentType ? [item.documentType] : [])),
  ];
  const types = useProfileChoices("document_type", selected);
  const requiredIds = new Set(requiredTypes.map((type) => type.id));
  const members = value.documents.map((row, index) => ({ row, index, id: row.identityId }));
  const savedFile = (row: Document) => {
    const file = source.documents.find((item) => item.identityId === row.identityId)?.file;
    return file && row.fileId === file.fileId ? file : undefined;
  };
  const archive = value.documents.flatMap((row) => {
    const file = savedFile(row);
    return file ? [file] : [];
  });
  const typeName = (row: Document) =>
    row.customName || types.choices.find((type) => type.value === row.documentTypeId)?.label || "";
  const commit = (id: string, row: Document, isNew: boolean) =>
    update((current) => ({
      documents: isNew ? [...current.documents, row] : current.documents.map((item) => (item.identityId === id ? row : item)),
    }));
  const remove = (id: string) =>
    update((current) => ({ documents: current.documents.filter((item) => item.identityId !== id) }));
  const fileField = (row: Document, index: number, locked: boolean, errs: SectionFieldErrors, patch: (data: Partial<Document>) => void) => (
    <ProfileAttachments
      className={formGridFull}
      target={{ kind: "documents", purpose: "document_file" }}
      path={`documents.${index}.fileId`}
      label={t("file")}
      required
      ids={row.fileId ? [row.fileId] : []}
      files={source.documents.flatMap((item) => (item.identityId === row.identityId && item.file ? [item.file] : []))}
      multiple={false}
      disabled={locked}
      errors={errs}
      onChange={(ids) => patch({ fileId: ids[0] ?? null })}
    />
  );
  const validate = (row: Document, index: number) =>
    requiredErrors(`documents.${index}`, [["fileId", row.fileId, "required"]]);
  /** Строки файлов карточки (PP:473 `fileList`, PP:535): имя, размер, дата и действия. */
  const fileRows = (required: boolean) =>
    function FileRows(
      list: { id: string; row: Document; index: number }[],
      actions: RecordListActions<Document>,
    ) {
      if (!list.length) return required ? <ProfileFileLine icon={false} title={view("missing")} /> : <Note>{view("emptyDocuments")}</Note>;
      return list.map((item) => {
        const saved = savedFile(item.row);
        const file = saved ?? (item.row.fileId ? actions.files[item.row.fileId] : undefined);
        const unsaved = !!item.row.fileId && !saved;
        const name = required ? file?.originalName : typeName(item.row) || file?.originalName;
        return (
          <ProfileFileLine
            key={item.id}
            id={item.id}
            icon={!required}
            badgeBesideTitle={!required}
            title={name ?? view("missing")}
            // Имя файла в подробностях — только когда заголовок строки уже занят типом документа.
            details={[required || name === file?.originalName ? null : file?.originalName, meta(file)]}
            badge={
              unsaved ? (
                <Badge tone="warning" label={records("status.unsaved")} />
              ) : !required && saved ? (
                <Badge tone="success" label={view("uploaded")} />
              ) : null
            }
            flagged={rejected("document", item.row.identityId)}
            actions={
              <FileActions
                view={canDownloadFile(file) ? () => setPreview(file) : undefined}
                replace={disabled ? undefined : () => actions.edit(item)}
                remove={disabled ? undefined : () => actions.remove(item)}
                name={name ?? undefined}
              />
            }
          >
            <ProfileReviewNote kind="document" id={item.row.identityId} />
            {saved && <ProfileReviewNote kind="file" id={saved.versionId} objectId={saved.fileId} />}
            {actions.hasErrors(item) && (
              <>
                <ProfileGroupError path={`documents.${item.index}.identityId`} errors={errors} />
                <ProfileGroupError path={`documents.${item.index}.documentTypeId`} errors={errors} />
                <ProfileGroupError path={`documents.${item.index}.customName`} errors={errors} />
                <ProfileGroupError path={`documents.${item.index}.fileId`} errors={errors} />
              </>
            )}
          </ProfileFileLine>
        );
      });
    };
  const flagged = (list: { row: Document }[]) =>
    list.some(({ row }) => rejected("document", row.identityId) || (savedFile(row) && rejected("file", savedFile(row)!.versionId, row.fileId!)));
  const extra = members.filter(({ row }) => !requiredIds.has(row.documentTypeId ?? ""));
  return (
    <div className="mfr-stack">
      <div className="mfr-document-tools">
        <Note>{view("docsHint")}</Note>
        <DocumentArchive files={archive} label={view("downloadAll")} />
      </div>
      {!disabled && (
        <RequirementsLoading pending={current.isPending} error={current.isError} retry={() => void current.refetch()} />
      )}
      {types.isError && <p role="alert">{records("referenceError")}</p>}
      <ProfileGroupError path="documents" errors={errors} />
      {requiredTypes.map((type, typeIndex) => {
        const matching = members.filter(({ row }) => row.documentTypeId === type.id);
        const provided = matching.some(({ row }) => hasFileContent(savedFile(row)));
        const unsaved = matching.some(({ row }) => row.fileId && !savedFile(row));
        return (
          <RecordEditor<Document>
            addToDraftLabel={workspace("documentToDraft")}
            key={type.id}
            cardId={fieldId(`requiredTypes.${typeIndex}`)}
            title={entryDisplayName(type.names, locale, type.code)}
            empty={view("missing")}
            addLabel={matching.length ? undefined : view("upload")}
            editLabel={view("replace")}
            icon="upload-simple"
            members={matching}
            path="documents"
            count={value.documents.length}
            columns={[]}
            cells={() => []}
            describe={() => entryDisplayName(type.names, locale, type.code)}
            create={() => ({ identityId: crypto.randomUUID(), documentTypeId: type.id, customName: null, fileId: null })}
            commit={commit}
            remove={remove}
            disabled={disabled}
            errors={errors}
            validate={validate}
            fields={fileField}
            fileIds={(row) => (row.fileId ? [row.fileId] : [])}
            savedFileIds={archive.map((file) => file.fileId)}
            formClassName={formGridClass(1)}
            action={
              <Badge
                tone={provided ? "success" : unsaved ? "warning" : "neutral"}
                label={provided ? view("uploaded") : unsaved ? records("status.unsaved") : view("missing")}
              />
            }
            flagged={flagged(matching)}
            list={fileRows(true)}
          />
        );
      })}
      <RecordEditor<Document>
            addToDraftLabel={workspace("documentToDraft")}
        title={view("extraDocs")}
        hint={view("optional")}
        empty={view("emptyDocuments")}
        addLabel={t("add")}
        icon="plus"
        members={extra}
        path="documents"
        count={value.documents.length}
        columns={[]}
        cells={() => []}
        describe={(row, index) => typeName(row) || t("number", { number: format.number(index + 1) })}
        create={() => ({ identityId: crypto.randomUUID(), documentTypeId: null, customName: null, fileId: null })}
        commit={commit}
        remove={remove}
        disabled={disabled}
        errors={errors}
        validate={validate}
        fields={(row, index, locked, errs, patch) => {
          const custom = types.choices.find((item) => item.value === row.documentTypeId)?.customNameAllowed;
          return (
            <>
              <ProfileChoiceField
                path={`documents.${index}.documentTypeId`}
                label={t("type")}
                value={row.documentTypeId}
                disabled={locked || types.isPending || types.isError}
                errors={errs}
                // MAN-37: обязательный документ — своя карточка; здесь его тип не выбирается.
                choices={types.choices.filter((item) => !requiredIds.has(item.value))}
                onChange={(documentTypeId) => patch({ documentTypeId, customName: null })}
              />
              {(custom || row.customName !== null) && (
                <ProfileTextField
                  path={`documents.${index}.customName`}
                  label={t("name")}
                  value={row.customName}
                  disabled={locked}
                  errors={errs}
                  onChange={(customName) => patch({ customName })}
                />
              )}
              {fileField(row, index, locked, errs, patch)}
            </>
          );
        }}
        fileIds={(row) => (row.fileId ? [row.fileId] : [])}
        savedFileIds={archive.map((file) => file.fileId)}
        flagged={flagged(extra)}
        list={fileRows(false)}
      />
      {preview && <StaffFilePreview file={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}
