import { useAnnualCapacityLabel } from "./annual-capacity";
import {
  entryDisplayName,
  MANUAL_CAPACITY_UNIT_CODES,
  productsReadSchema,
  profileProductWriteSchema,
  type ProductsRead,
  type ProductsWrite,
  type ProfileProductWrite,
} from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ProductInlineSite } from "./product-inline-site";
import { useOwnProfileScope } from "./scope";
import { ProfileEntryReferences, useDraftReferences } from "./entry-activity";
import { RecordEditor } from "./record-editor";
import { useLocale, useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { FormGrid, NumberInput } from "@/portal/ui/form-grid";
import { formGridFull } from "@/portal/ui/form-grid-class";
import { Textarea } from "@/components/ui/textarea";
import { useFormat } from "@/i18n/format";
import { api } from "@/lib/api";
import { ProfileAttachments } from "./attachments";
import { commodityTypeErrors, commodityTypeLabel } from "./commodity-label";
import { useProfileFieldId, requiredErrors, siteLocation } from "./form-data";
import { ProfileCheck, ProfileChoiceField, ProfileGroupError, ProfileTextField } from "./form-fields";
import { ProfileReferenceList, ProfileReferencePicker } from "./reference-picker";
import { useProfileChange } from "./use-profile-change";
import type { SectionFieldErrors } from "./section-draft";

export function ProductsForm({
  value,
  source,
  onChange,
  disabled,
  errors,
}: {
  value: ProductsWrite;
  source: ProductsRead;
  onChange: (value: ProductsWrite) => void;
  disabled: boolean;
  errors: SectionFieldErrors;
}) {
  const update = useProfileChange(value, onChange);
  const fieldId = useProfileFieldId();
  const references = useDraftReferences();
  const t = useTranslations("profileProducts"), view = useTranslations("profileView");
  const records = useTranslations("profileRecords");
  const cache = useQueryClient();
  const locale = useLocale() as "en" | "ru" | "kk";
  const format = useFormat();
  const scope = useOwnProfileScope("editor-choices", "products");
  const candidates = useQuery({
    queryKey: scope.queryKey,
    enabled: !disabled && scope.allowed,
    queryFn: async () =>
      productsReadSchema.shape.relatedChoices.unwrap().parse(await api("/v1/profiles/own/sections/products/choices")),
  });
  const related = disabled ? source.relatedChoices : (candidates.data ?? source.relatedChoices);
  const newProduct = (): ProfileProductWrite => ({
    kind: "manual",
    identityId: crypto.randomUUID(),
    nameEn: null,
    nameRu: null,
    commodityTypeId: null,
    tnVedEntryId: null,
    kpvedEntryIds: [],
    capacityQuantity: null,
    inCountryValueShare: null,
    capacityUnitId: null,
    productionSiteIdentityId: null,
    note: null,
    certificateIdentityIds: [],
  });
  const siteChoices =
    related?.sites.map((site, index) => ({
      value: site.identityId,
      // A-36: подпись площадки — как в просмотре и в разделе «Основная информация» («город, адрес»).
      label: siteLocation(site) || t("siteNumber", { number: format.number(index + 1) }),
    })) ?? [];
  const certificateChoices =
    related?.productCertificates.map((certificate, index) => ({
      value: certificate.identityId,
      label:
        [
          certificate.certificateType
            ? entryDisplayName(certificate.certificateType.names, locale, certificate.certificateType.code)
            : certificate.customTypeName,
          certificate.number,
        ]
          .filter(Boolean)
          .join(" — ") || t("certificateNumber", { number: format.number(index + 1) }),
    })) ?? [];
  const referenceLabel = (
    code: string | null | undefined,
    reference: ProductsRead["selectedReferences"]["tnVed"][number] | undefined,
  ) => {
    if (!reference) return code;
    const name = entryDisplayName(reference.names, locale, reference.code);
    return name === reference.code ? reference.code : `${reference.code} — ${name}`;
  };
  const storedById = new Map(source.lines.map((row) => [row.identityId, row]));
  // A-36: мощность в таблице редактора — число и локализованная единица, как в просмотре (`ProductsView`).
  const annual = useAnnualCapacityLabel();
  function capacity(row: ProfileProductWrite) {
    const stored = storedById.get(row.identityId);
    const quantity = row.kind === "manual" ? row.capacityQuantity : stored?.capacityQuantity;
    const unitId = row.kind === "manual" ? row.capacityUnitId : stored?.capacityUnitId;
    const unit =
      source.selectedReferences.units.find((item) => item.id === unitId) ?? references.items.unit?.[unitId ?? ""];
    if (quantity && unit) {
      const name = entryDisplayName(unit.names, locale, unit.code);
      return `${format.decimal(quantity)} ${row.kind === "manual" ? annual(unit.code, name) : name}`;
    }
    return (row.kind === "manual" ? null : stored?.capacityText) || (quantity ? format.decimal(quantity) : "—");
  }
  function title(row: ProfileProductWrite, index: number) {
    const line = row.kind === "manual" ? row : storedById.get(row.identityId);
    return (
      (locale === "en" ? line?.nameEn || line?.nameRu : line?.nameRu || line?.nameEn) ||
      t("number", { number: format.number(index + 1) })
    );
  }
  function fields(
    row: ProfileProductWrite,
    index: number,
    disabled: boolean,
    errors: SectionFieldErrors,
    patch: (data: Partial<ProfileProductWrite>) => void,
  ) {
    const stored = storedById.get(row.identityId),
      path = `products.${index}`,
      rawKpved = stored?.kpved.filter((item) => item.entryId === null) ?? [];
    const selectedType = row.kind === "manual" ? source.selectedReferences.commodityTypes.find(item=>item.id===row.commodityTypeId) : undefined;
    const groupLabel = selectedType?.group
      ? entryDisplayName(selectedType.group.names, locale, selectedType.group.code)
      : row.kind === "manual" && references.items.commodity_type?.[row.commodityTypeId??""]?.groupCode;
    return (
      <div id={fieldId(path)} className={`mfr-stack ${formGridFull}`}>
        <ProfileGroupError path={path} errors={errors}/><ProfileGroupError path={`${path}.identityId`} errors={errors}/>
        {row.kind === "manual" ? <section className="mfr-product-section"><h3>{t("classification")}</h3><FormGrid cols={2}>
              <ProfileTextField
                path={`${path}.nameRu`}
                label={t("nameRu")}
                required
                value={row.nameRu}
                disabled={disabled}
                errors={errors}
                onChange={(nameRu) => patch({ nameRu })}
              />
              <ProfileTextField
                path={`${path}.nameEn`}
                label={t("nameEn")}
                required
                value={row.nameEn}
                disabled={disabled}
                errors={errors}
                onChange={(nameEn) => patch({ nameEn })}
              />
            <ProfileReferencePicker
              kind="commodity_type"
              path={`${path}.commodityTypeId`}
              label={t("type")}
              value={row.commodityTypeId}
              selected={source.selectedReferences.commodityTypes}
              disabled={disabled}
              errors={commodityTypeErrors(errors, `${path}.commodityTypeId`)}
              onChange={(commodityTypeId) => patch({ commodityTypeId })}
            />
            <div className="form-field space-y-2">
              <label htmlFor={fieldId(`${path}.group`)}>{t("group")}</label>
              <output id={fieldId(`${path}.group`)} className="mfr-derived">{groupLabel || t("chooseType")}</output>
            </div>
            <ProfileReferencePicker
              kind="tn_ved"
              path={`${path}.tnVedEntryId`}
              label={t("tnVed")}
              value={row.tnVedEntryId}
              selected={source.selectedReferences.tnVed}
              disabled={disabled}
              errors={errors}
              onChange={(tnVedEntryId) => patch({ tnVedEntryId })}
            />
            <ProfileReferenceList
              kind="kpved"
              path={`${path}.kpvedEntryIds`}
              label={t("kpved")}
              ids={row.kpvedEntryIds}
              selected={source.selectedReferences.kpved}
              disabled={disabled}
              errors={errors}
              onChange={(kpvedEntryIds) => patch({ kpvedEntryIds })}
            />
            {stored?.tnVedEntryId === null && stored.tnVedCode && (
              <SourceValue className={formGridFull} label={t("sourceTnVed")} value={stored.tnVedCode} />
            )}
            {rawKpved.length > 0 && (
              <SourceValue
                  label={t("sourceKpved")}
                value={rawKpved.map((item) => [item.code, item.sourceName].filter(Boolean).join(" — ")).join("\n")}
              />
            )}
        </FormGrid></section> : (
          <section aria-label={t("registryFacts")} className={`space-y-3 rounded-lg border p-4 ${formGridFull}`}>
            <p className="text-sm text-muted-foreground">{t("registryHint")}</p>
            <SourceValue label={t("nameEn")} value={stored?.nameEn} />
            <SourceValue label={t("nameRu")} value={stored?.nameRu} />
            <SourceValue
              label={t("type")}
              value={(() => {
                const type = source.selectedReferences.commodityTypes.find(
                  (item) => item.id === stored?.commodityTypeId,
                );
                return type ? commodityTypeLabel(type, locale) : null;
              })()}
            />
            <SourceValue
              label={t("tnVed")}
              value={referenceLabel(
                stored?.tnVedCode,
                source.selectedReferences.tnVed.find((item) => item.id === stored?.tnVedEntryId),
              )}
            />
            <SourceValue
              label={t("kpved")}
              value={stored?.kpved
                .map((item) =>
                  referenceLabel(
                    item.sourceName ? `${item.code} — ${item.sourceName}` : item.code,
                    source.selectedReferences.kpved.find((entry) => entry.id === item.entryId),
                  ),
                )
                .join("\n")}
            />
            <SourceValue
              label={t("capacity")}
              value={stored?.capacityText ?? format.decimal(stored?.capacityQuantity)}
            />
            <SourceValue
              label={t("unit")}
              value={referenceLabel(
                null,
                source.selectedReferences.units.find((item) => item.id === stored?.capacityUnitId),
              )}
            />
            <SourceValue label={t("registration")} value={stored?.unifiedRegisterRegistrationNumber} />
            <SourceValue label={t("includedOn")} value={format.date(stored?.unifiedRegisterIncludedOn)} />
            <SourceValue
              label={t("registerActive")}
              value={stored?.unifiedRegisterActive == null ? "—" : t(stored.unifiedRegisterActive ? "yes" : "no")}
            />
            <SourceValue
              label={t("enstru")}
              value={[stored?.enstruCode, stored?.enstruName].filter(Boolean).join(" — ")}
            />
          </section>
        )}
        <section className="mfr-product-section"><h3>{t("parameters")}</h3><FormGrid cols={2}>
        {row.kind==="manual" && <>
              <Field data-invalid={Boolean(errors[`${path}.capacityQuantity`])}>
                <FieldLabel htmlFor={fieldId(`${path}.capacityQuantity`)}>{t("capacity")}</FieldLabel>
                {disabled ? (
                  <Textarea
                    readOnly
                    rows={1}
                    id={fieldId(`${path}.capacityQuantity`)}
                    value={format.decimal(row.capacityQuantity)}
                  />
                ) : (
                  <NumberInput
                    id={fieldId(`${path}.capacityQuantity`)}
                    type="text"
                    inputMode="decimal"
                    value={row.capacityQuantity ?? ""}
                    onChange={(event) => patch({ capacityQuantity: event.target.value })}
                    aria-invalid={Boolean(errors[`${path}.capacityQuantity`])}
                    aria-describedby={errors[`${path}.capacityQuantity`] ? `${fieldId(`${path}.capacityQuantity`)}-error` : undefined}
                  />
                )}
                <ProfileGroupError path={`${path}.capacityQuantity`} errors={errors} />
              </Field>
              <ProfileReferencePicker
                kind="unit"
                path={`${path}.capacityUnitId`}
                label={t("unit")}
                value={row.capacityUnitId}
                selected={source.selectedReferences.units}
                allowedCodes={MANUAL_CAPACITY_UNIT_CODES}
                disabled={disabled}
                errors={errors}
                onChange={(capacityUnitId) => patch({ capacityUnitId })}
              />
        {row.kind === "manual" && !disabled ? (
          <Field>
            <FieldLabel htmlFor={fieldId(`${path}.inCountryValueShare`)}>{t("dvc")}</FieldLabel>
            <NumberInput
              id={fieldId(`${path}.inCountryValueShare`)}
              type="text"
              suffix="%"
              inputMode="decimal"
              value={row.inCountryValueShare ?? ""}
              onChange={(e) => patch({ inCountryValueShare: e.target.value || null })}
            />
            <ProfileGroupError path={`${path}.inCountryValueShare`} errors={errors} />
          </Field>
        ) : (
          <SourceValue
            label={t("dvc")}
            value={format.decimal(
              row.kind === "manual"
                ? (row.inCountryValueShare ?? stored?.inCountryValueShare)
                : stored?.inCountryValueShare,
            )}
          />
        )}
        </>}
        <div>
        <ProfileChoiceField
          path={`${path}.productionSiteIdentityId`}
          label={t("site")}
          value={row.productionSiteIdentityId}
          errors={errors}
          choices={
            row.productionSiteIdentityId && !siteChoices.some((item) => item.value === row.productionSiteIdentityId)
              ? [...siteChoices, { value: row.productionSiteIdentityId, label: t("linkedSite"), disabled: true }]
              : siteChoices
          }
          required
          disabled={disabled || candidates.isPending || candidates.isError}
          onChange={(productionSiteIdentityId) => patch({ productionSiteIdentityId })}
        />
          {!disabled && candidates.isSuccess && siteChoices.length===0 && <p className="text-xs text-muted-foreground">{t("siteHint")}</p>}
          <ProductInlineSite key={row.identityId} disabled={disabled||!candidates.isSuccess} triggerId={fieldId(`${path}.productionSiteIdentityId`)}
            onAdded={site=>{
              cache.setQueryData<typeof related>(scope.queryKey, previous => previous && ({...previous,sites:[...previous.sites.filter(s=>s.identityId!==site.identityId),site]}));
              patch({productionSiteIdentityId:site.identityId});
            }}/>
        </div></FormGrid></section>
        <section id={fieldId(`${path}.certificateIdentityIds`)} className="mfr-product-section">
          <h3>{t("certificates")}</h3>
          <fieldset className="mfr-certificates" aria-label={t("certificates")}>
            {certificateChoices.map(c=><ProfileCheck key={c.value} id={fieldId(`${path}.cert.${c.value}`)} label={c.label}
              checked={row.certificateIdentityIds.includes(c.value)} disabled={disabled||!candidates.isSuccess}
              onChange={on=>patch({certificateIdentityIds:on?[...row.certificateIdentityIds,c.value]:row.certificateIdentityIds.filter(id=>id!==c.value)})}/>)}
            {(disabled||candidates.isSuccess)&&!certificateChoices.length && <p className="mfr-note">{t("noCertificates")}</p>}
          </fieldset>
          <ProfileGroupError path={`${path}.certificateIdentityIds`} errors={errors}/>
        </section>
      </div>
    );
  }
  return (
    <ProfileEntryReferences value={references}>
      <div className="mfr-stack">
        {candidates.isError && !disabled && (
          <div className="flex flex-wrap items-center gap-3">
            <p role="alert" className="text-sm text-destructive">
              {records("referenceError")}
            </p>
            <Button type="button" variant="outline" size="sm" onClick={() => void candidates.refetch()}>
              {records("retry")}
            </Button>
          </div>
        )}
        <ProfileGroupError path="products" errors={errors} />

        {(["registry", "manual"] as const).map((kind) => (
          <RecordEditor<ProfileProductWrite>
            key={kind}
            wide
            icon="package"
            title={t(kind === "registry" ? "externalRows" : "manualRows")}
            hint={kind === "registry" ? t("registryHint") : undefined}
            empty={t("empty")}
            addLabel={kind === "manual" ? t("add") : undefined}
            create={kind === "manual" ? newProduct : undefined}
            members={value.products.flatMap((row, index) =>
              row.kind === kind ? [{ row, index, id: row.identityId }] : [],
            )}
            path="products"
            count={value.products.length}
            errors={errors}
            disabled={disabled}
            // MFR-01 (wave 2): короткие заголовки таблицы из словаря прототипа (`field.siteShort`, `field.tnved`, `field.capacityShort`).
            columns={[t("productName"), view("site"), view("tnved"), view("capacity")]}
            columnWidths={[29, 26, 17, 18, 10]}
            // PP:1089, PP:745: у строки e-Ondiris — «Связать площадку и сертификаты» (пункт меню и заголовок окна).
            editLabel={kind === "registry" ? t("linkProduct") : undefined}
            editTitle={kind === "registry" ? t("linkProduct") : t("editProduct")}
            describe={title}
            cells={(row, index) => {
              const stored = storedById.get(row.identityId),
                manual = row.kind === "manual" ? row : null;
              return [
                <>{title(row, index)}<ProfileGroupError path={`products.${index}`} errors={errors} /></>,
                siteChoices.find((site)=>site.value===row.productionSiteIdentityId)?.label ?? (row.productionSiteIdentityId?t("linkedSite"):"—"),
                manual
                  ? (source.selectedReferences.tnVed.find((entry) => entry.id === manual.tnVedEntryId)?.code ??
                    references.items.tn_ved?.[manual.tnVedEntryId ?? ""]?.code ??
                    "—")
                  : (stored?.tnVedCode ?? "—"),
                capacity(row),
              ];
            }}
            commit={(id, row, isNew) =>
              update((cur) => ({
                ...cur,
                products: isNew ? [...cur.products, row] : cur.products.map((it) => (it.identityId === id ? row : it)),
              }))
            }
            remove={
              kind === "manual"
                ? (id) => update((cur) => ({ ...cur, products: cur.products.filter((it) => it.identityId !== id) }))
                : undefined
            }
            validate={(row, index) => {
              const parsed = profileProductWriteSchema.safeParse(row);
              // A-31, SYS-06: минимальные поля ручной позиции — наименования на русском и английском (MAN-23); пустая
              // строка не добавляется. Остальные обязательные для отправки поля раздела показывает «Не заполнено».
              const required =
                row.kind === "manual"
                  ? requiredErrors(`products.${index}`, [
                      ["nameEn", row.nameEn, "product_name_en_required"],
                      ["nameRu", row.nameRu, "product_name_ru_required"],
                    ])
                  : {};
              return {
                ...required,
                ...(parsed.success
                  ? {}
                  : Object.fromEntries(
                      parsed.error.issues.map((i) => [[`products.${index}`, ...i.path].join("."), i.message]),
                    )),
              };
            }}
            fields={fields}
          />
        ))}
            <ProfileAttachments card
              target={{ kind: "products", purpose: "unified_register_extract" }}
              path="unifiedRegisterExtractId"
              label={t("extract")}
              // PP:540: «Выписка e-Ondiris» — необязательно, одна на весь перечень (`extractHint`).
              description={view("extractHint")}
              ids={value.unifiedRegisterExtractId ? [value.unifiedRegisterExtractId] : []}
              files={source.extract ? [source.extract] : []}
              disabled={disabled}
              errors={errors}
              multiple={false}
              onChange={(ids) => update((current) => ({ ...current, unifiedRegisterExtractId: ids[0] ?? null }))}
            />
      </div>
    </ProfileEntryReferences>
  );
}
function SourceValue({ label, value, className }: { label: string; value: string | null | undefined; className?: string }) {
  return (
    <div className={className ? `space-y-1 ${className}` : "space-y-1"}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="whitespace-pre-wrap break-words text-sm">{value || "—"}</p>
    </div>
  );
}
