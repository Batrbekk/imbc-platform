import { ProfileReviewNote, useRejectedItem } from "./review-notes";
import {
  COMPANY_ISO_CODES,
  entryDisplayName,
  type CertificatesRead,
  type CertificatesWrite,
  type ProfileFile,
} from "@imbc/contracts";
import { useState } from "react";
import { Panel } from "@/portal/ui/panel";
import { Badge } from "@/portal/ui/badge";
import { Button } from "@/portal/ui/button";
import { useLocale, useTranslations } from "use-intl";
import { almatyIsoDate, useFormat } from "@/i18n/format";
import { formGridClass, formGridFull } from "@/portal/ui/form-grid-class";
import { RequirementsLoading } from "./current-requirements";
import { useCurrentRequirements } from "./current-requirements-data";
import { ProfileAttachments } from "./attachments";
import { canDownloadFile } from "./file-capabilities";
import { FileActions, ProfileFileLine, useFileMeta } from "./file-line";
import { requiredErrors, useProfileFieldId, useProfileChoices } from "./form-data";
import { ProfileCheck, ProfileChoiceField, ProfileGroupError, ProfileTextField } from "./form-fields";
import { Note, ProfileNotice } from "./profile-card";
import { RecordEditor, type RecordListActions } from "./record-editor";
import { StaffFilePreview } from "./staff-file-preview";
import { useProfileChange } from "./use-profile-change";
import type { SectionFieldErrors } from "./section-draft";

type Certificate = CertificatesWrite["certificates"][number];
type Member = { id: string; row: Certificate; index: number };

/**
 * «Сертификаты» (PP:515 `certs`): плашка о трёх обязательных ISO, по карточке на каждый ISO (строка файла, флажок
 * «У меня нет этого сертификата»), затем «Сертификаты продукции» и «Другие сертификаты» — списки строк файлов.
 * Добавление и правка — окно записи (`showRowForm`), без вложенных карточек и стрелок порядка.
 */
export function CertificatesForm({
  value,
  source,
  onChange,
  disabled,
  errors,
}: {
  value: CertificatesWrite;
  source: CertificatesRead;
  onChange: (value: CertificatesWrite) => void;
  disabled: boolean;
  errors: SectionFieldErrors;
}) {
  const update = useProfileChange(value, onChange);
  const fieldId = useProfileFieldId();
  const t = useTranslations("profileCertificates");
  const view = useTranslations("profileView");
  const records = useTranslations("profileRecords");
  const ui = useTranslations("portal.ui");
  const locale = useLocale() as "en" | "ru" | "kk";
  const format = useFormat();
  const meta = useFileMeta();
  const rejected = useRejectedItem();
  const [preview, setPreview] = useState<ProfileFile | null>(null);
  const [absence, setAbsence] = useState<string | null>(null);
  const [today] = useState(() => almatyIsoDate(Date.now()));
  const current = useCurrentRequirements("certificates", !disabled);
  const requiredTypes = disabled ? source.requiredTypes : (current.data?.requiredTypes ?? []);
  const linkedProducts = disabled ? source.productLinks : current.data?.productLinks;
  const selected = [
    ...requiredTypes,
    ...source.requiredTypes,
    ...source.certificates.flatMap((item) => (item.certificateType ? [item.certificateType] : [])),
  ];
  const types = useProfileChoices("certificate_type", selected);
  const isIso = (code: string | undefined) => !!code && COMPANY_ISO_CODES.some((iso) => iso.toLowerCase() === code.toLowerCase());
  const members: Member[] = value.certificates.map((row, index) => ({ row, index, id: row.identityId }));
  const savedFile = (row: Certificate) => {
    const file = source.certificates.find((item) => item.identityId === row.identityId)?.file;
    return file && row.fileId === file.fileId ? file : undefined;
  };
  const savedIds = value.certificates.flatMap((row) => {
    const file = savedFile(row);
    return file ? [file.fileId] : [];
  });
  const typeLabel = (row: Certificate) =>
    row.customTypeName || types.choices.find((item) => item.value === row.certificateTypeId)?.label || "";
  const commit = (id: string, row: Certificate, isNew: boolean) =>
    update((current) => ({
      certificates: isNew ? [...current.certificates, row] : current.certificates.map((item) => (item.identityId === id ? row : item)),
    }));
  const remove = (id: string) =>
    update((current) => ({ certificates: current.certificates.filter((item) => item.identityId !== id) }));
  const blank = (certificateTypeId: string | null, group: Certificate["group"], notHeld = false): Certificate => ({
    identityId: crypto.randomUUID(),
    group,
    certificateTypeId,
    customTypeName: null,
    notHeld,
    number: null,
    issuingBody: null,
    issuedOn: null,
    expiresOn: null,
    fileId: null,
  });
  function declareAbsent(typeId: string) {
    update((current) => {
      const rows = current.certificates.filter((row) => row.group === "company" && row.certificateTypeId === typeId);
      const keep = rows[0];
      return {
        certificates: keep
          ? current.certificates
              .filter((row) => !rows.includes(row) || row === keep)
              .map((row) =>
                row === keep
                  ? { ...row, notHeld: true, number: null, issuingBody: null, issuedOn: null, expiresOn: null, fileId: null }
                  : row,
              )
          : [...current.certificates, blank(typeId, "company", true)],
      };
    });
    setAbsence(null);
  }
  const days = (row: Certificate | undefined) =>
    row?.expiresOn ? (Date.parse(row.expiresOn + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / 86400000 : null;
  /** `expiry(item)` (PP:334): «Истёк» или «Истекает в течение 45 дней», иначе «Предоставлен». */
  const statusBadge = (row: Certificate | undefined) => {
    const left = days(row);
    if (left !== null && left < 0) return <Badge tone="danger" label={view("certExpired")} />;
    if (left !== null && left <= 45) return <Badge tone="warning" label={view("certExpiring")} />;
    return <Badge tone="success" label={view("uploaded")} />;
  };
  /** Поля окна записи; у обязательного сертификата тип задан карточкой и не выбирается (PP:750). */
  const fields =
    (fixedType: boolean) =>
    (row: Certificate, index: number, locked: boolean, errs: SectionFieldErrors, patch: (data: Partial<Certificate>) => void) => {
      const custom = types.choices.find((item) => item.value === row.certificateTypeId)?.customNameAllowed;
      const links = linkedProducts?.filter((link) => link.certificateIdentityId === row.identityId) ?? [];
      return (
        <>
          {!fixedType && (
            <ProfileChoiceField
              className={formGridFull}
              path={`certificates.${index}.certificateTypeId`}
              label={t("type")}
              required
              value={row.certificateTypeId}
              disabled={locked || types.isPending || types.isError}
              errors={errs}
              // Три ISO и обязательные типы — свои карточки; здесь их не выбирают.
              choices={types.choices.filter((item) => !isIso(item.code) && !requiredTypes.some((type) => type.id === item.value))}
              onChange={(certificateTypeId) => patch({ certificateTypeId, customTypeName: null })}
            />
          )}
          {(custom || row.customTypeName !== null) && (
            <ProfileTextField
              className={formGridFull}
              path={`certificates.${index}.customTypeName`}
              label={t("customName")}
              required
              value={row.customTypeName}
              disabled={locked}
              errors={errs}
              onChange={(customTypeName) => patch({ customTypeName })}
            />
          )}
          <ProfileTextField
            path={`certificates.${index}.number`}
            label={t("number")}
            required
            value={row.number}
            disabled={locked}
            errors={errs}
            onChange={(number) => patch({ number })}
          />
          <ProfileTextField
            path={`certificates.${index}.issuingBody`}
            label={t("issuer")}
            required={fixedType}
            value={row.issuingBody}
            disabled={locked}
            errors={errs}
            onChange={(issuingBody) => patch({ issuingBody })}
          />
          <ProfileTextField
            path={`certificates.${index}.issuedOn`}
            label={t("issuedOn")}
            type="date"
            required={fixedType}
            value={row.issuedOn}
            disabled={locked}
            errors={errs}
            onChange={(issuedOn) => patch({ issuedOn: issuedOn || null })}
          />
          <ProfileTextField
            path={`certificates.${index}.expiresOn`}
            label={t("expiresOn")}
            type="date"
            value={row.expiresOn}
            hint={t("expiryHint")}
            disabled={locked}
            errors={errs}
            onChange={(expiresOn) => patch({ expiresOn: expiresOn || null })}
          />
          <ProfileAttachments
            className={formGridFull}
            target={{ kind: "certificates", purpose: "certificate_file" }}
            path={`certificates.${index}.fileId`}
            label={t("file")}
            required
            ids={row.fileId ? [row.fileId] : []}
            files={source.certificates.flatMap((item) => (item.identityId === row.identityId && item.file ? [item.file] : []))}
            multiple={false}
            disabled={locked}
            errors={errs}
            onChange={(ids) => patch({ fileId: ids[0] ?? null })}
          />
          {row.group === "product" && links.length > 0 && (
            <div className={formGridFull}>
              <p className="block text-[13px] font-medium text-slate-800">{t("linkedProducts")}</p>
              <Note>
                {links
                  .map(
                    (link, i) =>
                      (locale === "en" ? link.nameEn || link.nameRu : link.nameRu || link.nameEn) ||
                      t("linkedProductNumber", { number: format.number(i + 1) }),
                  )
                  .join(", ")}
              </Note>
            </div>
          )}
        </>
      );
    };
  const validate = (fixedType: boolean) => (row: Certificate, index: number) =>
    requiredErrors(`certificates.${index}`, [
      ...(fixedType ? [] : ([["certificateTypeId", row.certificateTypeId, "required"]] as const)),
      ["number", row.number, "required"],
      ...(fixedType
        ? ([
            ["issuingBody", row.issuingBody, "required"],
            ["issuedOn", row.issuedOn, "required"],
          ] as const)
        : []),
      ["fileId", row.fileId, "required"],
    ]);
  /** Строки файлов карточки (PP:518, PP:479): номер или название, срок, имя файла, размер и дата, действия. */
  const fileRows = (iso: boolean) =>
    function FileRows(list: Member[], actions: RecordListActions<Certificate>) {
      if (!list.length) return iso ? null : <Note>{view("emptyCertificates")}</Note>;
      return list.map((item) => {
        const saved = savedFile(item.row);
        const file = saved ?? (item.row.fileId ? actions.files[item.row.fileId] : undefined);
        const unsaved = !!item.row.fileId && !saved;
        const name = iso ? item.row.number || typeLabel(item.row) : [typeLabel(item.row), item.row.number].filter(Boolean).join(", ");
        const products =
          linkedProducts
            ?.filter((link) => link.certificateIdentityId === item.row.identityId)
            .map((link) => (locale === "en" ? link.nameEn || link.nameRu : link.nameRu || link.nameEn))
            .filter(Boolean)
            .join(", ") || null;
        return (
          <ProfileFileLine
            key={item.id}
            id={item.id}
            icon={!iso}
            title={name || file?.originalName}
            details={[
              iso ? t("expiresOn") + " " + (item.row.expiresOn ? format.dateNumeric(item.row.expiresOn) : view("notProvided")) : null,
              file?.originalName,
              meta(file),
              products,
            ]}
            badge={unsaved ? <Badge tone="warning" label={records("status.unsaved")} /> : !iso && saved ? statusBadge(item.row) : null}
            flagged={rejected("certificate", item.row.identityId)}
            actions={
              <FileActions
                view={canDownloadFile(file) ? () => setPreview(file) : undefined}
                replace={disabled ? undefined : () => actions.edit(item)}
                remove={disabled ? undefined : () => actions.remove(item)}
                name={name || undefined}
              />
            }
          >
            <ProfileReviewNote kind="certificate" id={item.row.identityId} />
            {saved && <ProfileReviewNote kind="file" id={saved.versionId} objectId={saved.fileId} />}
            {actions.hasErrors(item) &&
              (["identityId", "group", "certificateTypeId", "customTypeName", "notHeld", "number", "issuingBody", "issuedOn", "expiresOn", "fileId"] as const).map(
                (key) => <ProfileGroupError key={key} path={`certificates.${item.index}.${key}`} errors={errors} />,
              )}
          </ProfileFileLine>
        );
      });
    };
  const flagged = (list: Member[]) => list.some(({ row }) => rejected("certificate", row.identityId));
  const card = (key: string, title: string, list: Member[], options: {
    fixedType?: string; description?: string; action?: React.ReactNode; footer?: React.ReactNode; group?: Certificate["group"]; cardId?: string; addLabel?: string;
  }) => (
    <RecordEditor<Certificate>
      key={key}
      cardId={options.cardId}
      title={title}
      hint={options.description}
      empty={view("emptyCertificates")}
      addLabel={options.addLabel}
      editLabel={view("replace")}
      icon={options.fixedType ? "certificate" : "plus"}
      members={list}
      path="certificates"
      count={value.certificates.length}
      columns={[]}
      cells={() => []}
      describe={(row, index) => typeLabel(row) || t("itemNumber", { number: format.number(index + 1) })}
      create={() => blank(options.fixedType ?? null, options.group ?? "company")}
      commit={commit}
      remove={remove}
      disabled={disabled}
      errors={errors}
      validate={validate(Boolean(options.fixedType))}
      fields={fields(Boolean(options.fixedType))}
      fileIds={(row) => (row.fileId ? [row.fileId] : [])}
      savedFileIds={savedIds}
      formClassName={formGridClass(2)}
      action={options.action}
      footer={options.footer}
      flagged={flagged(list)}
      list={fileRows(Boolean(options.fixedType))}
    />
  );
  const requiredIndex = new Map(requiredTypes.map((type, index) => [type.id, index]));
  const isoTypes = COMPANY_ISO_CODES.flatMap((code) => {
    const choice = types.choices.find((type) => type.code.toLowerCase() === code.toLowerCase());
    if (!choice || (disabled && !requiredIndex.has(choice.value) && !value.certificates.some((row) => row.certificateTypeId === choice.value)))
      return [];
    return [choice];
  });
  const isoIds = new Set(isoTypes.map((item) => item.value));
  const isoDescription = (code: string) => {
    const index = COMPANY_ISO_CODES.findIndex((iso) => iso.toLowerCase() === code.toLowerCase());
    return index < 0 ? undefined : view((["iso9001", "iso14001", "iso45001"] as const)[index]);
  };
  return (
    <div className="mfr-stack">
      <ProfileNotice title={view("isoRequired")} text={view("isoHint")} />
      {!disabled && (
        <RequirementsLoading pending={current.isPending} error={current.isError} retry={() => void current.refetch()} />
      )}
      {types.isError && <p role="alert">{records("referenceError")}</p>}
      <ProfileGroupError path="certificates" errors={errors} />
      {isoTypes.map((type) => {
        const all = members.filter(({ row }) => row.group === "company" && row.certificateTypeId === type.value);
        const held = all.filter(({ row }) => !row.notHeld);
        const absent = all.some(({ row }) => row.notHeld);
        const index = requiredIndex.get(type.value);
        const checkId = fieldId(`iso-${type.value}`);
        return card(type.value, type.label, held, {
          fixedType: type.value,
          cardId: index === undefined ? undefined : fieldId(`requiredTypes.${index}`),
          description: isoDescription(type.code),
          addLabel: held.length ? undefined : t("add"),
          // PP:521: без сертификата в шапке — только «Добавить сертификат», отсутствие видно по флажку.
          action: held.length ? statusBadge(held[0]!.row) : null,
          footer: (
            <div data-review-group={type.code}>
              <ProfileCheck
                id={checkId}
                label={t("notHeld")}
                checked={absent}
                disabled={disabled}
                onChange={(checked) => {
                  if (!checked)
                    update((current) => ({
                      certificates: current.certificates.filter(
                        (row) => !(row.group === "company" && row.certificateTypeId === type.value && row.notHeld),
                      ),
                    }));
                  else if (held.some(({ row }) => [row.number, row.issuingBody, row.issuedOn, row.expiresOn, row.fileId].some(Boolean)))
                    setAbsence(type.value);
                  else declareAbsent(type.value);
                }}
              />
              {!held.length && !disabled ? <Note>{view("absenceHint")}</Note> : null}
              {all.map(({ index: rowIndex }) => (
                <ProfileGroupError key={rowIndex} path={`certificates.${rowIndex}.notHeld`} errors={errors} />
              ))}
            </div>
          ),
        });
      })}
      {requiredTypes
        .filter((type) => !isoIds.has(type.id))
        .map((type) => {
          const held = members.filter(({ row }) => row.group === "company" && row.certificateTypeId === type.id && !row.notHeld);
          return card(type.id, entryDisplayName(type.names, locale, type.code), held, {
            fixedType: type.id,
            cardId: fieldId(`requiredTypes.${requiredIndex.get(type.id)}`),
            description: t("required"),
            addLabel: held.length ? undefined : t("add"),
            action: held.length ? statusBadge(held[0]!.row) : null,
          });
        })}
      {(["product", "other", "company"] as const).map((group) => {
        const list = members.filter(({ row }) =>
          group === "company"
            ? (!row.group || row.group === "company") && !isoIds.has(row.certificateTypeId ?? "") && !requiredIndex.has(row.certificateTypeId ?? "")
            : row.group === group,
        );
        // Три ISO уже покрывают сертификаты компании; отдельная карточка — только для старых данных.
        if (group === "company" && !list.length) return null;
        return card(group, t(`groupTitle.${group}`), list, {
          group,
          description: group === "product" ? view("productCertHint") : view("optional"),
          addLabel: t("add"),
        });
      })}
      {absence && !disabled && (
        <Panel
          open
          title={t("confirmAbsent")}
          icon="warning"
          alert
          onClose={() => setAbsence(null)}
          footer={
            <>
              <Button label={ui("cancel")} data-fa="panel-close" />
              <Button danger label={t("confirmAbsent")} onClick={() => declareAbsent(absence)} />
            </>
          }
        >
          <p>{t("confirmAbsentBody")}</p>
        </Panel>
      )}
      {preview && <StaffFilePreview file={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}
