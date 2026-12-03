import { ProfileReviewNote } from "./review-notes";
import {
  CERTIFICATE_GROUPS,
  COMPANY_ISO_CODES,
  entryDisplayName,
  type CertificatesRead,
  type CertificatesWrite,
} from "@imbc/contracts";
import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { Panel } from "@/portal/ui/panel";
import { Icon } from "@/portal/ui/icon";
import { useLocale, useTranslations } from "use-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldContent, FieldLabel } from "@/components/ui/field";
import { almatyIsoDate, useFormat } from "@/i18n/format";
import { RequirementsLoading } from "./current-requirements";
import { useCurrentRequirements } from "./current-requirements-data";
import { ProfileAttachments } from "./attachments";
import { useProfileFieldId, moveRow, useProfileChoices } from "./form-data";
import { formGridClass } from "@/portal/ui/form-grid-class";
import { ProfileChoiceField, ProfileGroupError, ProfileRowActions, ProfileTextField } from "./form-fields";
import { useProfileChange } from "./use-profile-change";
import type { SectionFieldErrors } from "./section-draft";

type Certificate = CertificatesWrite["certificates"][number];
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
  const records = useTranslations("profileRecords");
  const locale = useLocale() as "en" | "ru" | "kk";
  const format = useFormat();
  const current = useCurrentRequirements("certificates", !disabled);
  const requiredTypes = disabled ? source.requiredTypes : (current.data?.requiredTypes ?? []);
  const linkedProducts = disabled ? source.productLinks : current.data?.productLinks;
  const selected = [
    ...requiredTypes,
    ...source.requiredTypes,
    ...source.certificates.flatMap((item) => (item.certificateType ? [item.certificateType] : [])),
  ];
  const types = useProfileChoices("certificate_type", selected);
  const groups = CERTIFICATE_GROUPS.map((group) => ({ value: group, label: t(`group.${group}`) }));
  function change(index: number, patch: Partial<Certificate>) {
    const identityId = value.certificates[index]?.identityId;
    update((current) => ({
      certificates: current.certificates.map((row) => (row.identityId === identityId ? { ...row, ...patch } : row)),
    }));
  }
  const [absence, setAbsence] = useState<string | null>(null);
  const ui = useTranslations("portal.ui");
  function declareAbsent(identityId: string) {
    update((current) => ({
      certificates: current.certificates.map((item) =>
        item.identityId === identityId
          ? {
              ...item,
              notHeld: true,
              number: null,
              issuingBody: null,
              issuedOn: null,
              expiresOn: null,
              fileId: null,
            }
          : item,
      ),
    }));
    setAbsence(null);
  }
  function add(certificateTypeId: string | null = null, group: Certificate["group"] = "company", notHeld = false) {
    update((current) => ({
      certificates: [
        ...current.certificates,
        {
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
        },
      ],
    }));
  }
  const requiredIds = new Map(requiredTypes.map((type, index) => [type.id, index]));
  const isoTypes = COMPANY_ISO_CODES.flatMap((code) => {
    const choice = types.choices.find((type) => type.code.toLowerCase() === code.toLowerCase());
    if (
      !choice ||
      (disabled &&
        !requiredIds.has(choice.value) &&
        !value.certificates.some((row) => row.certificateTypeId === choice.value))
    )
      return [];
    return [choice];
  });
  const isoIds = new Set(isoTypes.map((item) => item.value));
  function certificate(row: Certificate, index: number) {
    const saved = source.editable.certificates.find((item) => item.identityId === row.identityId);
    const record = source.certificates.find((item) => item.identityId === row.identityId);
    const type = types.choices.find((item) => item.value === row.certificateTypeId);
    const allowsAbsence =
      row.group === "company" &&
      type &&
      COMPANY_ISO_CODES.some((code) => code.toLowerCase() === type.code.toLowerCase());
    const status =
      JSON.stringify(saved) !== JSON.stringify(row)
        ? "unsaved"
        : row.notHeld
          ? "not_held"
          : (record?.status ?? "missing");
    return (
      <Card className="mfr-record-edit" key={row.identityId} id={fieldId(`certificates.${index}`)}>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CardTitle>
              {row.customTypeName || type?.label || t("itemNumber", { number: format.number(index + 1) })}
            </CardTitle>
            <Badge variant="secondary">{records(`status.${status}`)}</Badge>
            {!disabled && (
              <ProfileRowActions
                index={index}
                count={value.certificates.length}
                disabled={disabled}
                onMove={(to) =>
                  update((current) => ({
                    certificates: moveRow(
                      current.certificates,
                      current.certificates.findIndex((item) => item.identityId === row.identityId),
                      to,
                    ),
                  }))
                }
                onRemove={() =>
                  update((current) => ({
                    certificates: current.certificates.filter((item) => item.identityId !== row.identityId),
                  }))
                }
              />
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <ProfileReviewNote kind="certificate" id={row.identityId} />
          {row.group === "product" && linkedProducts?.some((link) => link.certificateIdentityId === row.identityId) && (
            <div className="mfr-subheader">
              <h4>{t("linkedProducts")}</h4>
              <ul>
                {linkedProducts
                  .filter((link) => link.certificateIdentityId === row.identityId)
                  .map((link, i) => (
                    <li key={link.productIdentityId}>
                      {(locale === "en" ? link.nameEn || link.nameRu : link.nameRu || link.nameEn) ||
                        t("linkedProductNumber", { number: format.number(i + 1) })}
                    </li>
                  ))}
              </ul>
            </div>
          )}
          <ProfileGroupError path={`certificates.${index}.identityId`} errors={errors} />
          <div className={formGridClass(2)}>
            <ProfileChoiceField
              path={`certificates.${index}.group`}
              label={t("groupLabel")}
              value={row.group}
              disabled={disabled}
              choices={groups}
              errors={errors}
              onChange={(group) =>
                change(index, { group: group as Certificate["group"], notHeld: group === "company" && row.notHeld })
              }
            />
            <ProfileChoiceField
              path={`certificates.${index}.certificateTypeId`}
              label={t("type")}
              value={row.certificateTypeId}
              disabled={disabled || types.isPending || types.isError}
              errors={errors}
              choices={types.choices}
              onChange={(certificateTypeId) =>
                change(index, {
                  certificateTypeId,
                  customTypeName: null,
                  notHeld:
                    row.notHeld &&
                    COMPANY_ISO_CODES.some(
                      (code) =>
                        code.toLowerCase() ===
                        types.choices.find((item) => item.value === certificateTypeId)?.code.toLowerCase(),
                    ),
                })
              }
            />
          </div>
          {(type?.customNameAllowed || row.customTypeName !== null) && (
            <ProfileTextField
              path={`certificates.${index}.customTypeName`}
              label={t("customName")}
              value={row.customTypeName}
              disabled={disabled}
              errors={errors}
              onChange={(customTypeName) => change(index, { customTypeName })}
            />
          )}
          {allowsAbsence && (
            <Field orientation="horizontal">
              <Checkbox
                id={fieldId(`certificates.${index}.notHeld`)}
                checked={row.notHeld}
                disabled={disabled}
                onCheckedChange={(notHeld) => {
                  if (!notHeld) change(index, { notHeld: false });
                  else if ([row.number, row.issuingBody, row.issuedOn, row.expiresOn, row.fileId].some(Boolean))
                    setAbsence(row.identityId);
                  else declareAbsent(row.identityId);
                }}
              />
              <FieldContent>
                <FieldLabel htmlFor={fieldId(`certificates.${index}.notHeld`)}>{t("notHeld")}</FieldLabel>
              </FieldContent>
            </Field>
          )}
          <ProfileGroupError path={`certificates.${index}.notHeld`} errors={errors} />
          {!row.notHeld && (
            <>
              <div className={formGridClass(2)}>
                <ProfileTextField
                  path={`certificates.${index}.number`}
                  label={t("number")}
                  value={row.number}
                  disabled={disabled}
                  errors={errors}
                  onChange={(number) => change(index, { number })}
                />
                <ProfileTextField
                  path={`certificates.${index}.issuingBody`}
                  label={t("issuer")}
                  value={row.issuingBody}
                  disabled={disabled}
                  errors={errors}
                  onChange={(issuingBody) => change(index, { issuingBody })}
                />
                <ProfileTextField
                  path={`certificates.${index}.issuedOn`}
                  label={t("issuedOn")}
                  type="date"
                  value={row.issuedOn}
                  disabled={disabled}
                  errors={errors}
                  onChange={(issuedOn) => change(index, { issuedOn: issuedOn || null })}
                />
                <ProfileTextField
                  path={`certificates.${index}.expiresOn`}
                  label={t("expiresOn")}
                  type="date"
                  value={row.expiresOn}
                  hint={t("expiryHint")}
                  disabled={disabled}
                  errors={errors}
                  onChange={(expiresOn) => change(index, { expiresOn: expiresOn || null })}
                />
              </div>
              <ProfileAttachments
                target={{ kind: "certificates", purpose: "certificate_file" }}
                path={`certificates.${index}.fileId`}
                label={t("file")}
                ids={row.fileId ? [row.fileId] : []}
                files={record?.file ? [record.file] : []}
                multiple={false}
                disabled={disabled}
                errors={errors}
                onChange={(ids) => change(index, { fileId: ids[0] ?? null })}
              />
            </>
          )}
        </CardContent>
      </Card>
    );
  }
  const rows = value.certificates.map((row, index) => ({ row, index }));
  const [today] = useState(() => almatyIsoDate(Date.now()));
  const empty = t("empty");
  return (
    <div className="mfr-stack">
      <div className="mfr-notice flex items-start gap-2">
        <Icon name="info" />
        <p>{t("hint")}</p>
      </div>
      {!disabled && (
        <RequirementsLoading pending={current.isPending} error={current.isError} retry={() => void current.refetch()} />
      )}
      {types.isError && <p role="alert">{records("referenceError")}</p>}
      <ProfileGroupError path="certificates" errors={errors} />
      {isoTypes.map((type) => {
        const matches = rows.filter(({ row }) => row.group === "company" && row.certificateTypeId === type.value),
          attached = matches.find(({ row }) => row.fileId)?.row;
        const index = requiredIds.get(type.value);
        const days = attached?.expiresOn
          ? (Date.parse(attached.expiresOn + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / 86400000
          : null;
        return (
          <section
            key={type.value}
            id={index === undefined ? undefined : fieldId(`requiredTypes.${index}`)}
            className="profile-card mfr-card"
          >
            <header className="profile-card-header">
              <h3>{type.label}</h3>
              <span
                className={
                  "badge badge--" + (days !== null && days <= 45 ? "warning" : attached ? "success" : "neutral")
                }
              >
                {days !== null && days < 0
                  ? records("status.expired")
                  : days !== null && days <= 45
                    ? t("expiring")
                    : attached
                      ? t("provided")
                      : matches.some(({ row }) => row.notHeld)
                        ? records("status.not_held")
                        : records("status.missing")}
              </span>
            </header>
            <div className="profile-card-body">
              <p className="text-sm text-muted-foreground">{t("isoRequired")}</p>
              {matches.map(({ row, index }) => certificate(row, index))}
              {!matches.length && (
                <>
                  {!disabled && (
                    <Button type="button" variant="outline" onClick={() => add(type.value)}>
                      <PlusIcon />
                      {t("add")}
                    </Button>
                  )}
                  <Field orientation="horizontal">
                    <Checkbox
                      id={fieldId(`iso-${type.value}`)}
                      checked={false}
                      disabled={disabled}
                      onCheckedChange={(checked) => {
                        if (checked) add(type.value, "company", true);
                      }}
                    />
                    <FieldLabel htmlFor={fieldId(`iso-${type.value}`)}>{t("notHeld")}</FieldLabel>
                  </Field>
                </>
              )}
            </div>
          </section>
        );
      })}
      {requiredTypes
        .filter((type) => !isoIds.has(type.id))
        .map((type) => (
          <section
            className="profile-card mfr-card"
            key={type.id}
            id={fieldId(`requiredTypes.${requiredIds.get(type.id)}`)}
          >
            <header className="profile-card-header">
              <h3>{entryDisplayName(type.names, locale, type.code)}</h3>
            </header>
            <div className="profile-card-body">
              {t("required")}
              {!disabled && !rows.some(({ row }) => row.certificateTypeId === type.id && row.group === "company") && (
                <Button type="button" variant="outline" onClick={() => add(type.id)}>
                  {t("add")}
                </Button>
              )}
            </div>
          </section>
        ))}
      {CERTIFICATE_GROUPS.map((group) => {
        const members = rows.filter(({ row }) =>
          group === "company"
            ? !row.group || (row.group === "company" && !isoIds.has(row.certificateTypeId ?? ""))
            : row.group === group,
        );
        // Three named ISO cards already cover company certificates. Keep a separate
        // group when older data contains another company certificate or an unclassified draft.
        if (group === "company" && members.length === 0) return null;
        return (
          <section key={group} className="profile-card mfr-card">
            <header className="profile-card-header">
              <h3>{t(`groupTitle.${group}`)}</h3>
              {!disabled && (
                <Button type="button" variant="outline" onClick={() => add(null, group)}>
                  <PlusIcon />
                  {t("add")}
                </Button>
              )}
            </header>
            <div className="profile-card-body">
              {members.length ? (
                members.map(({ row, index }) => certificate(row, index))
              ) : (
                <p className="text-sm text-muted-foreground">{empty}</p>
              )}
            </div>
          </section>
        );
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
              <Button type="button" variant="outline" data-fa="panel-close">
                {ui("cancel")}
              </Button>
              <Button type="button" variant="destructive" onClick={() => declareAbsent(absence)}>
                {t("confirmAbsent")}
              </Button>
            </>
          }
        >
          <p>{t("confirmAbsentBody")}</p>
        </Panel>
      )}
    </div>
  );
}
