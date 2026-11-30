import { ProfileFieldRemark } from "./review-notes";
import { LegalDetailsCard } from "./section-views";
import { useProfileFieldId, moveRow, useProfileChoices } from "./form-data";
import type { MainInformationRead, MainInformationWrite } from "@imbc/contracts";
import { ProfileAttachments } from "./attachments";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldLabel, FieldError } from "@/components/ui/field";
import { useFieldMessage } from "./form-data";
import { canDownloadFile } from "./file-capabilities";
import { PlusIcon } from "lucide-react";
import { useTranslations } from "use-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useFormat } from "@/i18n/format";
import { ProfileChoiceField, ProfileGroupError, ProfileRowActions, ProfileTextField } from "./form-fields";
import type { SectionFieldErrors } from "./section-draft";
import { Icon } from "@/portal/ui/icon";
import { Property } from "@/portal/ui/property";

export function MainInformationForm({
  value,
  source,
  onChange,
  disabled,
  errors,
}: {
  value: MainInformationWrite;
  source: MainInformationRead;
  onChange: (value: MainInformationWrite) => void;
  disabled: boolean;
  errors: SectionFieldErrors;
}) {
  const fieldId = useProfileFieldId();
  const t = useTranslations("profileEditor");
  const format = useFormat();
  const w = useTranslations("manufacturerProfileWorkspace");
  const v = useTranslations("profileView");
  const brandError = useFieldMessage(errors.description);
  const regions = useProfileChoices("region", source.selectedRegions);
  const set = (field: "website" | "companyPhone" | "contactEmail", text: string) =>
    onChange({ ...value, [field]: text });
  return (
    <div className="mfr-main mfr-stack">
      <section className="profile-card mfr-card">
        <header className="profile-card-header">
          <h3>{w("brand")}</h3>
        </header>
        <div className="profile-card-body">
          <div className="mfr-brand">
            {source.logo &&
              value.logoFileId === source.logo.fileId &&
              canDownloadFile(source.logo) &&
              ["image/png", "image/jpeg"].includes(source.logo.mediaType ?? "") && (
                <img
                  className="mfr-logo"
                  alt={w("logo")}
                  src={`/api/v1/files/${source.logo.fileId}/content?version=${source.logo.versionNumber}`}
                />
              )}
            <div className="mfr-brand-files">
              <ProfileAttachments
                multiple={false}
                path="logoFileId"
                target={{ kind: "main_information", purpose: "company_logo" }}
                label={w("logo")}
                ids={value.logoFileId ? [value.logoFileId] : []}
                files={source.logo ? [source.logo] : []}
                disabled={disabled}
                errors={errors}
                onChange={(ids) => onChange({ ...value, logoFileId: ids[0] ?? null })}
              />
            </div>
          </div>
          <Field>
            <FieldLabel htmlFor={fieldId("description")}>{w("description")}</FieldLabel>
            {disabled ? (
              <p id={fieldId("description")} className="mfr-read-value">
                {value.description || "—"}
              </p>
            ) : (
              <Textarea
                id={fieldId("description")}
                rows={3}
                className="form-textarea"
                maxLength={2000}
                value={value.description ?? ""}
                onChange={(event) => onChange({ ...value, description: event.target.value })}
                aria-invalid={Boolean(brandError)}
                aria-describedby={brandError ? `${fieldId("description")}-error` : undefined}
              />
            )}
            <ProfileFieldRemark path="description"/>
            {brandError && <FieldError id={`${fieldId("description")}-error`}>{brandError}</FieldError>}
          </Field>
        </div>
      </section>
      <LegalDetailsCard data={source} />
      <section className="profile-card mfr-card">
        <header className="profile-card-header">
          <h3>{w("connection")}</h3>
        </header>
        <div className="profile-card-body">
          {/* PP:458: сайт, телефон и контактный email компании — в порядке прототипа. */}
          <div className="mfr-field-grid">
            <ProfileTextField
              path="website"
              label={v("website")}
              value={value.website}
              onChange={(next) => set("website", next)}
              disabled={disabled}
              errors={errors}
              type="url"
              hint="https://example.com"
            />
            <ProfileTextField
              path="companyPhone"
              label={v("companyPhone")}
              value={value.companyPhone}
              onChange={(next) => set("companyPhone", next)}
              disabled={disabled}
              errors={errors}
              type="tel"
              hint={t("phoneHint")}
            />
            <ProfileTextField
              path="contactEmail"
              label={v("companyEmail")}
              value={value.contactEmail}
              onChange={(next) => set("contactEmail", next)}
              disabled={disabled}
              errors={errors}
              type="email"
              hint={t("contactEmailHint")}
            />
          </div>
          <section
            id={fieldId("sites")}
            aria-labelledby={fieldId("sites-heading")}
            aria-describedby={errors.sites ? `${fieldId("sites")}-error` : undefined}
            className="flex flex-col gap-3"
          >
            <div>
              <h4 id={fieldId("sites-heading")} className="text-sm font-semibold">
                {v("sites")}
              </h4>
              <p className="section-subtitle">{v("sitesHint")}</p>
            </div>
            <ProfileGroupError path="sites" errors={errors} />
            {regions.isError && (
              <Alert variant="destructive">
                <AlertDescription>{t("referenceLoadError")}</AlertDescription>
                <Button type="button" variant="outline" size="sm" onClick={() => void regions.refetch()}>
                  {t("retry")}
                </Button>
              </Alert>
            )}
            {value.sites.map((site, index) => (
              <Card key={site.identityId ?? index}>
                <CardHeader className="flex flex-row items-center justify-between gap-2">
                  <CardTitle className="text-base">{t("siteNumber", { number: format.number(index + 1) })}</CardTitle>
                  {!disabled && (
                    <ProfileRowActions
                      index={index}
                      count={value.sites.length}
                      disabled={disabled}
                      onMove={(to) => onChange({ ...value, sites: moveRow(value.sites, index, to) })}
                      onRemove={() => onChange({ ...value, sites: value.sites.filter((_, at) => at !== index) })}
                    />
                  )}
                </CardHeader>
                <CardContent className="grid gap-4 sm:grid-cols-2">
                  <ProfileGroupError path={`sites.${index}.identityId`} errors={errors} />
                  <ProfileChoiceField
                    path={`sites.${index}.regionId`}
                    label={t("region")}
                    value={site.regionId}
                    onChange={(regionId) =>
                      onChange({
                        ...value,
                        sites: value.sites.map((row, at) => (at === index ? { ...row, regionId } : row)),
                      })
                    }
                    disabled={disabled || regions.isPending || regions.isError}
                    errors={errors}
                    choices={regions.choices}
                  />
                  <ProfileTextField
                    path={`sites.${index}.address`}
                    label={t("productionAddress")}
                    value={site.address}
                    onChange={(address) =>
                      onChange({
                        ...value,
                        sites: value.sites.map((row, at) => (at === index ? { ...row, address } : row)),
                      })
                    }
                    disabled={disabled}
                    errors={errors}
                  />
                  <ProfileTextField
                    path={`sites.${index}.city`}
                    label={t("city")}
                    value={site.city}
                    onChange={(city) =>
                      onChange({
                        ...value,
                        sites: value.sites.map((row, at) => (at === index ? { ...row, city } : row)),
                      })
                    }
                    disabled={disabled}
                    errors={errors}
                  />
                </CardContent>
              </Card>
            ))}
            {!value.sites.length && (
              <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">{t("noSites")}</p>
            )}
            {!disabled && (
              <Button
                type="button"
                variant="outline"
                className="self-start"
                onClick={() =>
                  onChange({
                    ...value,
                    sites: [...value.sites, { identityId: null, address: null, city: null, regionId: null }],
                  })
                }
              >
                <PlusIcon />
                {t("addSite")}
              </Button>
            )}
          </section>
        </div>
      </section>
    </div>
  );
}

export function LegalInformationCard({ data }: { data: MainInformationRead }) {
  const workspace = useTranslations("manufacturerProfileWorkspace");
  const t = useTranslations("profileEditor");
  const format = useFormat();
  const legal = data.legalInformation;
  const fields: [string, string | null][] = [
    [t("bin"), data.bin],
    [t("loginEmail"), data.loginEmail],
    [t("legalName"), legal.legalName],
    [t("alternativeName"), legal.alternativeName],
    [t("legalForm"), legal.legalForm],
    [t("director"), legal.directorFullName],
    [t("registeredOn"), format.date(legal.stateRegisteredOn)],
    [t("legalAddress"), legal.legalAddress],
  ];
  const source =
    data.source.provenance === "migration"
      ? t("sourceMigration")
      : data.source.state === "received"
        ? t("sourceReceived", { date: format.dateTime(data.source.readAt) })
        : data.source.state === "waiting"
          ? t("sourceWaiting")
          : t("sourceUnavailable");
  // PP:458 general: «Юридические сведения» — плашка mfr-notice и сетка Property (mfr-legal-grid).
  return (
    <section className="profile-card mfr-card" role="region" aria-label={t("legalTitle")}>
      <header className="profile-card-header">
        <h3>{workspace("legal")}</h3>
      </header>
      <div className="profile-card-body">
        <div className="mfr-notice">
          <Icon name="info" />
          <div>
            <p>{t("adataReadOnly")}</p>
            <p className="section-subtitle">{source}</p>
          </div>
        </div>
        <div className="mfr-legal-grid">
          {fields.map(([label, value]) => (
            <Property key={label} label={label}>
              {value ? <span className="[overflow-wrap:anywhere]">{value}</span> : "—"}
            </Property>
          ))}
          <Property label={t("founders")}>
            {legal.founders.length ? (
              <ul className="space-y-1">
                {legal.founders.map((name, index) => (
                  <li key={index} className="break-words [overflow-wrap:anywhere]">{name}</li>
                ))}
              </ul>
            ) : "—"}
          </Property>
          <Property label={t("oked")}>
            {legal.oked.length ? (
              <ul className="space-y-1">
                {legal.oked.map((entry) => (
                  <li key={entry.code} className="break-words [overflow-wrap:anywhere]">
                    <span className="tabular-nums">{entry.code}</span>
                    {entry.name ? ` — ${entry.name}` : ""}
                  </li>
                ))}
              </ul>
            ) : "—"}
          </Property>
        </div>
      </div>
    </section>
  );
}
