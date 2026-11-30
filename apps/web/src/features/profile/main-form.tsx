import { ProfileFieldRemark } from "./review-notes";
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
import { DataTable } from "@/portal/ui/data-table";
import { Icon } from "@/portal/ui/icon";
import { Property } from "@/portal/ui/property";
import { useSmallScreen } from "@/portal/ui/use-small-screen";

export function MainInformationForm({
  value,
  source,
  onChange,
  disabled,
  errors,
  view = false,
}: {
  value: MainInformationWrite;
  source: MainInformationRead;
  onChange: (value: MainInformationWrite) => void;
  disabled: boolean;
  errors: SectionFieldErrors;
  /** Режим просмотра (PP:267, ветка `!editable()`): значения через Property и таблица площадок без полей ввода. */
  view?: boolean;
}) {
  const fieldId = useProfileFieldId();
  const t = useTranslations("profileEditor");
  const format = useFormat();
  const w = useTranslations("manufacturerProfileWorkspace");
  const brandError = useFieldMessage(errors.description);
  const regions = useProfileChoices("region", source.selectedRegions);
  const mobile = useSmallScreen();
  const ui = useTranslations("portal.ui");
  const regionName = (id: string | null) =>
    (id && regions.choices.find((choice) => choice.value === id)?.label) || ui("notSpecified");
  const siteText = (site: MainInformationWrite["sites"][number]) =>
    [site.city, site.address].filter(Boolean).join(", ") || ui("notSpecified");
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
            {!view && <div className="mfr-brand-files">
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
            </div>}
          </div>
          {view ? (
            <Property label={w("description")}>
              <span id={fieldId("description")} className="whitespace-pre-wrap">{value.description}</span>
            </Property>
          ) : <Field>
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
          </Field>}
        </div>
      </section>
      <LegalInformationCard data={source} />
      {view ? (
        <section className="profile-card mfr-card">
          <header className="profile-card-header">
            <h3>{w("connection")}</h3>
          </header>
          <div className="profile-card-body">
            <div className="mfr-field-grid">
              <Property label={t("companyPhone")}><span className="tabular-nums">{value.companyPhone}</span></Property>
              <Property label={t("contactEmail")}>{value.contactEmail}</Property>
              <Property label={t("website")}>{value.website}</Property>
            </div>
            <div className="mfr-subheader">
              <div>
                <h4 id={fieldId("sites-heading")}>{t("sitesTitle")}</h4>
                <p className="section-subtitle">{t("sitesHint")}</p>
              </div>
            </div>
            <div id={fieldId("sites")} aria-labelledby={fieldId("sites-heading")} role="group">
              {!value.sites.length ? (
                <p className="section-subtitle">{t("noSites")}</p>
              ) : mobile ? (
                <ul className="grid gap-2.5" data-manufacturer-mobile-cards="sites">
                  {value.sites.map((site, index) => (
                    <li key={site.identityId ?? index} className="mobile-row-card card">
                      <header className="mobile-card-header">
                        <h3 className="mobile-card-heading">{regionName(site.regionId)}</h3>
                      </header>
                      <dl className="mobile-card-fields">
                        <div className="mobile-card-field">
                          <dt className="mobile-card-label">{t("siteCityAddress")}</dt>
                          <dd className="mobile-card-value">{siteText(site)}</dd>
                        </div>
                      </dl>
                    </li>
                  ))}
                </ul>
              ) : (
                <DataTable
                  rows={value.sites.map((site, index) => ({ site, index }))}
                  rowKey={({ site, index }) => site.identityId ?? String(index)}
                  columnWidths={[36, 64]}
                  columns={[
                    { id: "region", header: t("region"), cell: ({ site }) => regionName(site.regionId), className: "font-medium text-slate-900" },
                    { id: "address", header: t("siteCityAddress"), cell: ({ site }) => siteText(site) },
                  ]}
                  empty={null}
                />
              )}
            </div>
          </div>
        </section>
      ) : (
      <section className="profile-card mfr-card">
        <header className="profile-card-header">
          <h3>{w("connection")}</h3>
        </header>
        <div className="profile-card-body">
          <div className="mfr-field-grid">
            <ProfileTextField
              path="companyPhone"
              label={t("companyPhone")}
              value={value.companyPhone}
              onChange={(next) => set("companyPhone", next)}
              disabled={disabled}
              errors={errors}
              type="tel"
              hint={t("phoneHint")}
            />
            <ProfileTextField
              path="contactEmail"
              label={t("contactEmail")}
              value={value.contactEmail}
              onChange={(next) => set("contactEmail", next)}
              disabled={disabled}
              errors={errors}
              type="email"
              hint={t("contactEmailHint")}
            />
            <ProfileTextField
              path="website"
              label={t("website")}
              value={value.website}
              onChange={(next) => set("website", next)}
              disabled={disabled}
              errors={errors}
              type="url"
              hint="https://example.com"
            />
          </div>
          <section
            id={fieldId("sites")}
            aria-labelledby={fieldId("sites-heading")}
            aria-describedby={errors.sites ? `${fieldId("sites")}-error` : undefined}
            className="flex flex-col gap-3"
          >
            <div>
              <h2 id={fieldId("sites-heading")} className="text-lg font-semibold">
                {t("sitesTitle")}
              </h2>
              <p className="text-sm text-muted-foreground">{t("sitesHint")}</p>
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
      )}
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
