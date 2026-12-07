import { RequiredMark } from "@/portal/ui/field";
import { ProfileFieldRemark } from "./review-notes";
import { LegalDetailsCard } from "./section-views";
import { useProfileFieldId, useProfileChoices, siteLocation, requiredErrors } from "./form-data";
import {
  productionSiteWriteSchema,
  type MainInformationRead,
  type MainInformationWrite,
  type ProductsRead,
  type SectionRead,
} from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api";
import { useOwnProfileScope } from "./scope";
import { RecordEditor } from "./record-editor";
import { FormGrid } from "@/portal/ui/form-grid";
import { formGridFull } from "@/portal/ui/form-grid-class";
import { ProfileAttachments } from "./attachments";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldLabel, FieldError } from "@/components/ui/field";
import { useFieldMessage } from "./form-data";
import { canDownloadFile } from "./file-capabilities";
import { useLocale, useTranslations } from "use-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/i18n/format";
import { ProfileGroupError, ProfileTextField } from "./form-fields";
import { ProfileSearchChoiceField } from "./reference-picker";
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
  const w = useTranslations("manufacturerProfileWorkspace");
  const v = useTranslations("profileView");
  const brandError = useFieldMessage(errors.description);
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
            <FieldLabel htmlFor={fieldId("description")}>
              {w("description")}
              {!disabled && <RequiredMark />}
            </FieldLabel>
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
                aria-required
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
          {/* PP:58 `generalFields`: сайт, телефон и контактный email компании — в порядке и сетке прототипа (две колонки);
              телефон и email обязательны (SYS-06). */}
          <FormGrid cols={2}>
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
              required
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
              required
              label={v("companyEmail")}
              value={value.contactEmail}
              onChange={(next) => set("contactEmail", next)}
              disabled={disabled}
              errors={errors}
              type="email"
              hint={t("contactEmailHint")}
            />
          </FormGrid>
          <ProductionSites value={value} source={source} onChange={onChange} disabled={disabled} errors={errors} />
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
                  <li key={index} className="[overflow-wrap:anywhere]">{name}</li>
                ))}
              </ul>
            ) : "—"}
          </Property>
          <Property label={t("oked")}>
            {legal.oked.length ? (
              <ul className="space-y-1">
                {legal.oked.map((entry) => (
                  <li key={entry.code} className="[overflow-wrap:anywhere]">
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

type Site = MainInformationWrite["sites"][number];

function ProductionSites({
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
  const t = useTranslations("profileEditor");
  const v = useTranslations("profileView");
  const format = useFormat();
  const locale = useLocale();
  const regions = useProfileChoices("region", source.selectedRegions);
  // P2-08: регион — одиночный выбор по алфавиту в языке интерфейса.
  const regionChoices = [...regions.choices].sort((a, b) => a.label.localeCompare(b.label, locale));
  const regionName = (id: string | null) => regions.choices.find((item) => item.value === id)?.label ?? null;
  // У новой площадки ещё нет identityId: ключ строки держится вне DTO, как у оборудования.
  const [keys] = useState(() => new WeakMap<Site, string>());
  const key = (row: Site) => {
    if (row.identityId) return row.identityId;
    let identity = keys.get(row);
    if (!identity) {
      identity = crypto.randomUUID();
      keys.set(row, identity);
    }
    return identity;
  };
  const describe = (row: Site, index: number) =>
    siteLocation(row) || regionName(row.regionId) || t("siteNumber", { number: format.number(index + 1) });
  // PP:807: площадки, которые указаны у товарных линий в текущей редакции «Продукции» (её черновик или отправленная).
  const productsScope = useOwnProfileScope("sections", "products", "site-usage");
  const products = useQuery({
    queryKey: productsScope.queryKey,
    enabled: productsScope.allowed && !disabled,
    refetchOnWindowFocus: false,
    queryFn: ({ signal }) => api<SectionRead<ProductsRead>>("/v1/profiles/own/sections/products", { signal }),
  });
  const usedSites = new Set(
    products.data?.data.editable.products.flatMap((row) => (row.productionSiteIdentityId ? [row.productionSiteIdentityId] : [])),
  );
  return (
    <>
      <ProfileGroupError path="sites" errors={errors} />
      {!disabled && products.isError && (
        <Alert variant="destructive">
          <AlertDescription>{t("siteLinksLoadError")}</AlertDescription>
          <Button type="button" variant="outline" size="sm" onClick={() => void products.refetch()}>{t("retry")}</Button>
        </Alert>
      )}
      {regions.isError && (
        <Alert variant="destructive">
          <AlertDescription>{t("referenceLoadError")}</AlertDescription>
          <Button type="button" variant="outline" size="sm" onClick={() => void regions.refetch()}>
            {t("retry")}
          </Button>
        </Alert>
      )}
      <RecordEditor<Site>
        subsection
        icon="map-pin"
        title={v("sites")}
        hint={v("sitesHint")}
        empty={t("noSites")}
        addLabel={t("addSite")}
        count={value.sites.length}
        path="sites"
        disabled={disabled}
        errors={errors}
        members={value.sites.map((row, index) => ({ row, index, id: key(row) }))}
        describe={describe}
        columns={[t("region"), t("siteLocation")]}
        columnWidths={[33, 53, 14]}
        cells={(row) => [regionName(row.regionId) ?? "—", siteLocation(row) || "—"]}
        create={() => ({ identityId: null, address: null, city: null, regionId: null })}
        commit={(id, row, isNew) =>
          onChange({
            ...value,
            sites: isNew
              ? [...value.sites, row]
              : value.sites.map((item) => {
                  if (key(item) !== id) return item;
                  if (!row.identityId) keys.set(row, id);
                  return row;
                }),
          })
        }
        remove={products.isSuccess && !products.isFetching || value.sites.every(site=>!site.identityId)
          ? (id) => onChange({ ...value, sites: value.sites.filter((item) => key(item) !== id) })
          : undefined}
        // PP:1087: у площадки в меню — только «Редактировать» и «Удалить»; окно правки — «Редактировать производственную площадку».
        viewable={false}
        editTitle={t("editSite")}
        // PP:807: площадку, указанную у продукции, удалить нельзя — сначала выбрать другую площадку у товарных линий
        // (MAN-11; сервер отклоняет такое удаление кодом `site_in_use`).
        removeBlocked={(row) =>
          row.identityId && usedSites.has(row.identityId) ? { title: t("siteInUse"), detail: t("siteInUseDetail") } : null
        }
        validate={(row, index) => {
          const parsed = productionSiteWriteSchema.safeParse(row);
          // A-18, SYS-06: регион и «Город и адрес площадки» обязательны; пустая строка не добавляется.
          return {
            ...requiredErrors(`sites.${index}`, [
              ["regionId", row.regionId, "site_region_required"],
              ["address", siteLocation(row), "site_location_required"],
            ]),
            ...(parsed.success
              ? {}
              : Object.fromEntries(parsed.error.issues.map((i) => [[`sites.${index}`, ...i.path].join("."), i.message]))),
          };
        }}
        fields={(row, index, locked, rowErrors, patch) => (
          <>
            <ProfileGroupError path={`sites.${index}.identityId`} errors={rowErrors} />
            <ProfileSearchChoiceField
              className={formGridFull}
              path={`sites.${index}.regionId`}
              label={t("region")}
              required
              value={row.regionId}
              onChange={(regionId) => patch({ regionId })}
              disabled={locked || regions.isPending || regions.isError}
              errors={rowErrors}
              choices={regionChoices}
            />
            <ProfileTextField
              className={formGridFull}
              path={`sites.${index}.address`}
              label={t("siteLocation")}
              required
              hint={locked ? undefined : t("siteLocationExample")}
              value={siteLocation(row) || null}
              // Правка пишет всю строку в address и очищает city (см. siteLocation выше).
              onChange={(text) => patch({ address: text, city: null })}
              disabled={locked}
              errors={rowErrors}
            />
            {/* Замечание эксперта к старому полю «Город» видно у общего поля. */}
            <div className={formGridFull}>
              <ProfileGroupError path={`sites.${index}.city`} errors={rowErrors} />
            </div>
          </>
        )}
      />
    </>
  );
}
