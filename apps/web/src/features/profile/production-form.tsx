import {
  productionEquipmentWriteSchema,
  entryDisplayName,
  productionEditorChoicesSchema,
  type ProductionRead,
  type ProductionWrite,
} from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useOwnProfileScope } from "./scope";
import { ProfileEntryReferences, useDraftReferences } from "./entry-activity";
import { RecordEditor } from "./record-editor";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { FormGrid, NumberInput } from "@/portal/ui/form-grid";
import { formGridClass, formGridFull } from "@/portal/ui/form-grid-class";
import { Textarea } from "@/components/ui/textarea";
import { RequiredMark } from "@/portal/ui/field";
import { ProfileNotice } from "./profile-card";
import { useFormat } from "@/i18n/format";
import { api } from "@/lib/api";
import { ProductionGallery } from "./production-gallery";
import { ProfileAttachments } from "./attachments";
import { useProfileFieldId, moveRow, requiredErrors } from "./form-data";
import { ProfileChoiceField, ProfileGroupError, ProfileTextField } from "./form-fields";
import { ProfileReferenceList, ProfileReferencePicker } from "./reference-picker";
import { useProfileChange } from "./use-profile-change";
import type { SectionFieldErrors } from "./section-draft";

type Equipment = ProductionWrite["equipment"][number];
export function ProductionForm({
  value,
  source,
  onChange,
  disabled,
  errors,
}: {
  value: ProductionWrite;
  source: ProductionRead;
  onChange: (value: ProductionWrite) => void;
  disabled: boolean;
  errors: SectionFieldErrors;
}) {
  const update = useProfileChange(value, onChange);
  const fieldId = useProfileFieldId();
  const references = useDraftReferences();
  const t = useTranslations("profileProduction");
  const records = useTranslations("profileRecords");
  const view = useTranslations("profileView");
  const format = useFormat();
  const locale = useLocale();
  // Equipment has no business identity. Keep a UI key across local edits and reorders, outside the write DTO.
  const [keys] = useState(() => new WeakMap<Equipment, string>());
  function key(row: Equipment) {
    let identity = keys.get(row);
    if (!identity) {
      identity = crypto.randomUUID();
      keys.set(row, identity);
    }
    return identity;
  }
  const scope = useOwnProfileScope("editor-choices", "production");
  const candidates = useQuery({
    queryKey: scope.queryKey,
    enabled: !disabled && scope.allowed,
    queryFn: async () => productionEditorChoicesSchema.parse(await api("/v1/profiles/own/sections/production/choices")),
  });
  const products = (disabled ? source.productChoices : (candidates.data ?? source.productChoices)) ?? [];
  const productChoices = products.map((product, index) => ({
    value: product.identityId,
    label:
      [locale === "en" ? (product.nameEn ?? product.nameRu) : (product.nameRu ?? product.nameEn), product.tnVedCode]
        .filter(Boolean)
        .join(" — ") || t("productNumber", { number: format.number(index + 1) }),
  }));
  const photos = [...source.photos, ...source.equipmentPhotos.filter((file) => file !== null)];
  function fields(
    row: Equipment,
    index: number,
    disabled: boolean,
    errors: SectionFieldErrors,
    patch: (input: Partial<Equipment>) => void,
  ) {
    const path = `equipment.${index}`;
    return (
      <div id={fieldId(path)} className={formGridClass(2) + " " + formGridFull}>
        <ProfileTextField
          path={`${path}.name`}
          label={t("name")}
          required
          value={row.name}
          disabled={disabled}
          errors={errors}
          onChange={(name) => patch({ name })}
        />
        <Field>
          <FieldLabel htmlFor={fieldId(`${path}.quantity`)}>{t("quantity")}</FieldLabel>
          {disabled ? (
            <Textarea
              id={fieldId(`${path}.quantity`)}
              rows={1}
              readOnly
              value={row.quantity === null ? "—" : format.number(row.quantity)}
            />
          ) : (
            <NumberInput
              id={fieldId(`${path}.quantity`)}
              type="number"
              min={0}
              max={2_147_483_647}
              step={1}
              inputMode="numeric"
              value={row.quantity ?? ""}
              onChange={(event) => patch({ quantity: event.target.value === "" ? null : Number(event.target.value) })}
            />
          )}
          <ProfileGroupError path={`${path}.quantity`} errors={errors} />
        </Field>
        <ProfileReferencePicker
          className={formGridFull}
          kind="equipment_type"
          path={`${path}.typeId`}
          label={t("type")}
          value={row.typeId}
          selected={source.selectedReferences.equipmentTypes}
          disabled={disabled}
          errors={errors}
          onChange={(typeId) => patch({ typeId })}
        />
        <ProfileAttachments
          className={formGridFull}
          target={{ kind: "production", purpose: "production_photo" }}
          path={`${path}.photoId`}
          label={t("equipmentPhoto")}
          ids={row.photoId ? [row.photoId] : []}
          files={photos}
          multiple={false}
          disabled={disabled}
          errors={errors}
          onChange={(ids) => patch({ photoId: ids[0] ?? null })}
        />
        <section
          id={fieldId(`${path}.productIdentityIds`)}
          aria-label={t("products")}
          className={"space-y-3 rounded-lg border p-3 " + formGridFull}
        >
          <h3 className="text-sm font-medium">{t("products")}</h3>
          <ul className="space-y-2">
            {row.productIdentityIds.map((id, productIndex) => (
              <li key={id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>
                  {productChoices.find((item) => item.value === id)?.label ??
                    t("productNumber", { number: format.number(productIndex + 1) })}
                </span>
                {!disabled && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      patch({ productIdentityIds: row.productIdentityIds.filter((value) => value !== id) })
                    }
                  >
                    {records("remove")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {!disabled && (
            <ProfileChoiceField
              path={`${path}.productIdentityIds.add`}
              label={t("addProduct")}
              value={null}
              choices={productChoices.filter((item) => !row.productIdentityIds.includes(item.value))}
              errors={errors}
              disabled={candidates.isPending || candidates.isError}
              onChange={(id) => {
                if (id && !row.productIdentityIds.includes(id))
                  patch({ productIdentityIds: [...row.productIdentityIds, id] });
              }}
            />
          )}
          <ProfileGroupError path={`${path}.productIdentityIds`} errors={errors} />
        </section>
      </div>
    );
  }
  return (
    <ProfileEntryReferences value={references}>
      <div className="mfr-stack">
        {/* PP:553 `alert(t('productionHint'))`. Решение владельца 06.12.2026: раздел обязателен (MAN-41) — площадь, цеха,
            загрузка, процессы и хотя бы одна фотография производства; оборудование необязательно. */}
        <ProfileNotice title={t("productionHint")} />
        <section className="profile-card mfr-card">
          <header className="profile-card-header">
            <h3>{t("base")}</h3>
          </header>
          <div className="profile-card-body">
            {/* Компоновка форм (QA 02.12): площадь, цеха и загрузка — в одну строку, единица — суффиксом в поле;
                «Основные процессы» ниже на всю ширину. */}
            <FormGrid cols={3} className="form-grid--bottom">
              {(["areaSqm", "workshopCount", "utilisationPercent"] as const).map((path) => (
                <Field key={path}>
                  <FieldLabel htmlFor={fieldId(path)}>
                    {t(path)}
                    {!disabled && <RequiredMark />}
                  </FieldLabel>
                  {disabled ? (
                    <Textarea
                      id={fieldId(path)}
                      rows={1}
                      readOnly
                      value={
                        path === "workshopCount"
                          ? value[path] === null
                            ? "—"
                            : format.number(value[path])
                          : format.decimal(value[path])
                      }
                    />
                  ) : (
                    <NumberInput
                      id={fieldId(path)}
                      aria-required
                      aria-invalid={errors[path] ? true : undefined}
                      suffix={path === "areaSqm" ? t("unitSqm") : path === "utilisationPercent" ? "%" : undefined}
                      type={path === "workshopCount" ? "number" : "text"}
                      inputMode={path === "workshopCount" ? "numeric" : "decimal"}
                      min={0}
                      max={path === "workshopCount" ? 2_147_483_647 : undefined}
                      step={path === "workshopCount" ? 1 : undefined}
                      value={value[path] ?? ""}
                      onChange={(event) =>
                        update((current) => ({
                          ...current,
                          [path]:
                            path === "workshopCount"
                              ? event.target.value === ""
                                ? null
                                : Number(event.target.value)
                              : event.target.value,
                        }))
                      }
                    />
                  )}
                  <ProfileGroupError path={path} errors={errors} />
                </Field>
              ))}
            </FormGrid>
            <ProfileReferenceList
              kind="process"
              path="processEntryIds"
              label={t("processes")}
              required
              ids={value.processEntryIds}
              selected={source.selectedReferences.processes}
              disabled={disabled}
              errors={errors}
              onChange={(processEntryIds) => update((current) => ({ ...current, processEntryIds }))}
            />
          </div>
        </section>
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
        <ProfileGroupError path="equipment" errors={errors} />

        <RecordEditor<Equipment>
          title={t("equipment")}
          empty={view("emptyEquipment")}
          addLabel={t("add")}
          count={value.equipment.length}
          path="equipment"
          disabled={disabled}
          errors={errors}
          members={value.equipment.map((row, index) => ({ row, index, id: key(row) }))}
          describe={(row, index) => row.name || t("number", { number: format.number(index + 1) })}
          // PP:343 `columns.equipmentRows`: наименование, тип, количество, связанные товары (`widths`, PP:345).
          columns={[t("name"), t("type"), t("quantity"), t("products")]}
          columnWidths={[25, 25, 13, 25, 12]}
          cells={(row, index) => {
            const type =
              source.selectedReferences.equipmentTypes.find((type) => type.id === row.typeId) ??
              references.items.equipment_type?.[row.typeId ?? ""];
            return [
              row.name || t("number", { number: format.number(index + 1) }),
              type ? entryDisplayName(type.names, locale as "en" | "ru" | "kk", type.code) : "—",
              row.quantity === null ? "—" : format.number(row.quantity),
              row.productIdentityIds.map((id) => productChoices.find((item) => item.value === id)?.label).filter(Boolean).join(", ") || "—",
            ];
          }}
          create={() => ({ name: null, typeId: null, quantity: null, photoId: null, productIdentityIds: [] })}
          commit={(id, row, isNew) =>
            update((current) => ({
              ...current,
              equipment: isNew
                ? [...current.equipment, row]
                : current.equipment.map((item) => {
                    if (key(item) !== id) return item;
                    keys.set(row, id);
                    return row;
                  }),
            }))
          }
          remove={(id) =>
            update((current) => ({ ...current, equipment: current.equipment.filter((item) => key(item) !== id) }))
          }
          move={(from, to) => update((current) => ({ ...current, equipment: moveRow(current.equipment, from, to) }))}
          fileIds={(row) => (row.photoId ? [row.photoId] : [])}
          savedFileIds={photos.map((photo) => photo.fileId)}
          validate={(row, index) => {
            const parsed = productionEquipmentWriteSchema.safeParse(row);
            // A-31, SYS-06: оборудование опознаётся по наименованию; пустая строка не добавляется (оборудование необязательно).
            return {
              ...requiredErrors(`equipment.${index}`, [["name", row.name, "equipment_name_required"]]),
              ...(parsed.success
                ? {}
                : Object.fromEntries(
                    parsed.error.issues.map((i) => [[`equipment.${index}`, ...i.path].join("."), i.message]),
                  )),
            };
          }}
          fields={fields}
        />
        <ProductionGallery value={value} files={source.photos} disabled={disabled} errors={errors} update={update} />
      </div>
    </ProfileEntryReferences>
  );
}
