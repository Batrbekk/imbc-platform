import { DatePicker } from "@/portal/ui/date-picker";
// «Ещё фильтры» каталога OP-02: `catalogueAdvanced` (shared-views.js:3114-3145) — только поля прототипа (CAT-01, wave 2
// дизайнера 04.12.2026). Поля API без аналога в прототипе (ОКЭД, численность «от», границы дат проверки, флажок истёкших
// сертификатов, точное сотрудничество, актуальность) из панели убраны; сервер их принимает, и условие из старой ссылки или
// подписки видно чипом «Другие условия выборки» (`catalogueExtraSummary` прототипа) и снимается им.
// Панель всегда в разметке: закрытая — `inert` и `aria-hidden`, как `catalogueMore` прототипа (OPR-02, OPR-03).
import { CATALOG_PRIVATE_WORK } from "@imbc/contracts";
import { type ReactNode, useState } from "react";
import { useTranslations } from "use-intl";

import type { CatalogueFilters } from "@/lib/catalog-params";
import { buttonClass } from "@/portal/ui/button";
import { inputClass } from "@/portal/ui/field";
import { Filter } from "@/portal/ui/filter";
import { FilterChoice } from "@/portal/ui/filter-choice";
import { usePortalFormat } from "@/portal/ui/use-portal-format";
import { useSmallScreen } from "@/portal/ui/use-small-screen";

import { Icon } from "@/portal/ui/icon";

import {
  advancedCount, ALL_UPDATE_STATUSES, catalogueInactiveShown, cooperationOf, EMPTY_ADVANCED, legacyUpdateStatus, worksWithFor,
} from "./catalogue-filters";
import type { CatalogueSearch } from "./use-catalogue-search";
import type { Writer } from "./catalogue-toolbar";
import { blurOnWheel } from "@/portal/ui/form-grid-class";

/** `field` прототипа: подпись, элемент и строка ошибки поля (`data-advanced-error`). */
function AdvancedField({ id, label, error = "", children }: { id?: string; label: string; error?: string; children: ReactNode }) {
  return (
    <div className="catalogue-advanced-field">
      <label htmlFor={id}>{label}</label>
      {children}
      <p className="text-xs text-red-700" data-advanced-error role="status">
        {error}
      </p>
    </div>
  );
}

/**
 * Целое неотрицательное число. Неверный ввод (отрицательное, дробное) остаётся в поле с ошибкой и в адрес не пишется;
 * черновик живёт, пока не изменился адрес (`stamp`): «Сбросить» и «Назад» возвращают поле к адресу (OPR-05).
 */
function HeadcountField({
  id, label, placeholder, value, stamp, onCommit,
}: {
  id: string; label: string; placeholder?: string; value: number | null; stamp: string; onCommit: (value: number | null) => void;
}) {
  const t = useTranslations("portal.catalogue");
  const [draft, setDraft] = useState<{ text: string; stamp: string } | null>(null);
  const invalid = draft !== null && draft.stamp === stamp;
  const change = (text: string) => {
    if (text === "" || /^\d+$/.test(text)) {
      setDraft(null);
      onCommit(text === "" ? null : Number(text));
    } else setDraft({ text, stamp });
  };
  return (
    <AdvancedField id={id} label={label} error={invalid ? t("headcountError") : ""}>
      <input
        id={id}
        name={id}
        type="number"
        onWheel={blurOnWheel}
        min={0}
        step={1}
        className={inputClass}
        value={invalid ? draft.text : value === null ? "" : String(value)}
        placeholder={placeholder}
        aria-invalid={invalid || undefined}
        onChange={(event) => change(event.target.value)}
      />
    </AdvancedField>
  );
}

/** «Проверка Adata» (`catalogueAdata` прототипа): без значения на компьютере кнопка показывает «Все» (`idleText`). */
export function AdataChoice({ value, write, idle = false }: { value: CatalogueSearch["filters"]["adata"]; write: Writer; idle?: boolean }) {
  const t = useTranslations("portal.catalogue");
  return (
    <FilterChoice
      id="catalogue-adata-select"
      value={value ?? "any"}
      options={[
        { value: "any", label: t("adataAny") },
        { value: "yes", label: t("adataYes") },
        { value: "no", label: t("adataNo") },
      ]}
      onChange={(next) => write({ adata: next === "yes" || next === "no" ? next : null })}
      label={t("adata")}
      emptyValue="any"
      idleText={idle ? t("adataAny") : undefined}
    />
  );
}

type ExtraCondition = { id: string; label: string; clear: Partial<CatalogueFilters> };

/**
 * Условия выборки без поля в панели (CAT-01): ключи сервера из старой ссылки или подписки. Каждое — отдельный чип,
 * снимает только своё условие; переключатель «Показать неактивные» при снятии актуальности сохраняет положение (P2-09).
 */
function useExtraConditions(filters: CatalogueFilters, canFilterCooperation: boolean): ExtraCondition[] {
  const t = useTranslations("portal.catalogue");
  const filterText = useTranslations("catalog.filters");
  const status = useTranslations("catalog.status");
  const format = usePortalFormat();
  const chip = (label: string, value: string) => t("selectionChip", { label, value });
  const items: ExtraCondition[] = [];
  for (const code of filters.oked)
    items.push({ id: `oked:${code}`, label: chip(filterText("oked"), code), clear: { oked: filters.oked.filter((item) => item !== code) } });
  const cooperation = cooperationOf(filters.worksWith);
  if (filters.worksWith.length && (!canFilterCooperation || cooperation === ""))
    items.push({
      id: "worksWith",
      label: cooperation === "has" || cooperation === "no"
        ? chip(t("cooperation"), t(cooperation === "has" ? "cooperationHas" : "cooperationNo"))
        : chip(filterText("worksWith"), filters.worksWith.map((count) => filterText("worksWithValue", { count: format.number(Number(count)) })).join(", ")),
      clear: { worksWith: [] },
    });
  if (filters.headcountMin !== null)
    items.push({ id: "headcountMin", label: chip(filterText("headcountMin"), format.number(filters.headcountMin)), clear: { headcountMin: null } });
  if (filters.verifiedFrom !== filters.verifiedTo) {
    if (filters.verifiedFrom)
      items.push({ id: "verifiedFrom", label: chip(filterText("verifiedFrom"), format.date(filters.verifiedFrom)), clear: { verifiedFrom: "" } });
    if (filters.verifiedTo)
      items.push({ id: "verifiedTo", label: chip(filterText("verifiedTo"), format.date(filters.verifiedTo)), clear: { verifiedTo: "" } });
  }
  // `catalogueExtraConditions` прототипа: «e-Ondiris: Есть данные» / «e-Ondiris: Нет данных».
  if (filters.eondiris)
    items.push({ id: "eondiris", label: chip(t("eondiris"), t(filters.eondiris === "yes" ? "eondirisYes" : "eondirisNo")), clear: { eondiris: null } });
  if (filters.certAnyStatus) items.push({ id: "certAnyStatus", label: filterText("certAnyStatus"), clear: { certAnyStatus: null } });
  if (legacyUpdateStatus(filters.updateStatus))
    items.push({
      id: "updateStatus",
      label: chip(filterText("updateStatus"), filters.updateStatus.map((value) => status(value)).join(", ")),
      clear: { updateStatus: catalogueInactiveShown(filters.updateStatus) ? [...ALL_UPDATE_STATUSES] : [] },
    });
  return items;
}

export function ProcurementFields({search,write:setText,operator}:{search:CatalogueSearch;write:Writer;operator:boolean}){
  const t=useTranslations("portal.catalogue"),ft=useTranslations("catalog.filters"),{filters,shown}=search;
  // Keep separators while typing several codes, including after the last committed value.
  const joined=filters.oked.join(","),[draft,setDraft]=useState({key:joined,value:joined});
  return <>
            <AdvancedField id="catalogue-tnved-prefix" label={t("tnvedPrefix")}>
              <input
                id="catalogue-tnved-prefix"
                name="tnvedPrefix"
                className={inputClass}
                value={filters.tnved}
                placeholder={t("codePlaceholder")}
                inputMode="numeric"
                maxLength={10}
                onChange={(event) => setText({ tnved: event.target.value.replace(/\D/g, "").slice(0, 10) })}
              />
            </AdvancedField>
    {operator && <AdvancedField id="catalogue-oked" label={ft("oked")}><input id="catalogue-oked" className={inputClass} value={draft.key===joined?draft.value:joined}
       onChange={e=>{const value=e.target.value,oked=value.split(",").map(x=>x.trim()).filter(Boolean);setDraft({key:oked.join(","),value});setText({oked})}} /></AdvancedField>}
    {operator && <HeadcountField id="catalogue-headcount-min" label={ft("headcountMin")} value={filters.headcountMin} stamp={shown} onCommit={headcountMin=>setText({headcountMin})}/>}
    {operator && <HeadcountField
              id="catalogue-headcount-max"
              label={t("headcountMax")}
              placeholder={t("headcountMaxPlaceholder")}
              value={filters.headcountMax}
              stamp={shown}
              onCommit={(headcountMax) => setText({ headcountMax })}
            />}
  </>;
}

/** `write`/`writeText` — запись фильтров через сеанс шторки (на компьютере — обычная запись в адрес). */
export function CatalogueAdvanced({ operator=false, search, open, adminPublicWork, canReadWork, canFilterCooperation = true, write: set, writeText: setText }: {
  operator?: boolean; search: CatalogueSearch; open: boolean; adminPublicWork?: boolean; canReadWork?: boolean; canFilterCooperation?: boolean; write: Writer; writeText: Writer;
}) {
  const t = useTranslations("portal.catalogue");
  const small = useSmallScreen();
  const activity = useTranslations("privateWork");
  const { filters, shown } = search;
  const extra = useExtraConditions(filters, canFilterCooperation);
  const cooperation = cooperationOf(filters.worksWith);
  const unified = filters.unifiedRegister === null ? "any" : filters.unifiedRegister ? "in" : "no";
  const verifiedOn = filters.verifiedFrom === filters.verifiedTo ? filters.verifiedFrom : "";
  const dateField = (id: string, label: string, value: string, change: (value: string) => void) => (
    <AdvancedField id={id} label={label}>
      <DatePicker id={id} name={id} value={value} onValueChange={(next) => change(next)} />
    </AdvancedField>
  );
  return (
    <div id="catalogue-advanced-collapse" className="catalogue-advanced-collapse" data-open={String(open)} aria-hidden={!open} inert={!open}>
      <div className="catalogue-advanced-clip">
        <div id="catalogue-advanced-panel" className="catalogue-advanced-panel" role="group" aria-label={t("advancedGroup")}>
          {extra.length > 0 && (
            <div className="catalogue-extra-summary" data-catalogue-extra-summary="">
              <span className="catalogue-extra-heading">{t("otherConditions")}</span>
              <div className="catalogue-extra-values">
                {extra.map((item) => (
                  <button key={item.id} type="button" className="catalogue-extra-condition" data-fa="catalogue-clear-extra" data-fv={item.id}
                    title={item.label} aria-label={t("removeChip", { label: item.label })} onClick={() => set(item.clear)}>
                    <span>{item.label}</span>
                    <Icon name="x" />
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="catalogue-advanced-grid">
            {(!small || !operator) && <ProcurementFields search={search} write={setText} operator={operator}/>}
            <AdvancedField id="catalogue-kpved-prefix" label={t("kpvedPrefix")}>
              <input
                id="catalogue-kpved-prefix"
                name="kpvedPrefix"
                className={inputClass}
                value={filters.kpved}
                placeholder={t("codePlaceholder")}
                inputMode="decimal"
                maxLength={12}
                onChange={(event) => setText({ kpved: event.target.value.replace(/[^\d.]/g, "").slice(0, 12) })}
              />
            </AdvancedField>
{/* `showWorkFilter` прототипа: у наблюдателя и директора фильтра по сотрудничеству нет (IMBC-16, OPR-20). */}
            {canFilterCooperation && (
            <AdvancedField id="catalogue-cooperation" label={t("cooperation")}>
              <FilterChoice
                id="catalogue-cooperation"
                value={cooperation}
                options={[
                  { value: "any", label: t("cooperationAny") },
                  { value: "has", label: t("cooperationHas") },
                  { value: "no", label: t("cooperationNo") },
                ]}
                onChange={(value) => set({ worksWith: worksWithFor(value as "any" | "has" | "no") })}
                label={t("cooperation")}
                idleText={activity("title.cooperation")}
                emptyValue="any"
              />
            </AdvancedField>
            )}

            {!operator && <HeadcountField
              id="catalogue-headcount-max"
              label={t("headcountMax")}
              placeholder={t("headcountMaxPlaceholder")}
              value={filters.headcountMax}
              stamp={shown}
              onCommit={(headcountMax) => setText({ headcountMax })}
            />}
            {dateField("catalogue-cert-until", t("certificateUntil"), filters.certValidUntil, (certValidUntil) => set({ certValidUntil }))}
            <AdvancedField id="catalogue-unified-register" label={t("unifiedRegister")}>
              <FilterChoice
                id="catalogue-unified-register"
                value={unified}
                options={[
                  { value: "any", label: t("unifiedAny") },
                  { value: "in", label: t("unifiedIn") },
                  { value: "no", label: t("unifiedNo") },
                ]}
                onChange={(value) => set({ unifiedRegister: value === "any" ? null : value === "in" })}
                label={t("unifiedRegister")}
                emptyValue="any"
              />
            </AdvancedField>
            {dateField("catalogue-verified-on", t("verifiedOn"), verifiedOn, (value) =>
              set({ verifiedFrom: value, verifiedTo: value }),
            )}
            {/* «Проверка Adata» (`catalogueAdata` прототипа): все читатели каталога, решение владельца 30.11.2026 (delta v1.4).
                На телефоне прототип выносит её из «Ещё фильтры» прямо в шторку (`CatalogueToolbar`). */}
            {!small && (
              <AdvancedField id="catalogue-adata-select" label={t("adata")}>
                <AdataChoice value={filters.adata} write={set} idle />
              </AdvancedField>
            )}
            {/* «Работа с компанией» (`showWorkFilter` прототипа): только у Оператора с собственными заметками и отметками. */}
            {/* ADM-03: administrators may filter publicly confirmed cooperation, never the presence of private operator notes or visits.
                Both public cooperation controls use the existing count in the catalogue projection (OPR-19/20). */}
            {adminPublicWork && <AdvancedField id="catalogue-admin-work-filter" label={activity("section")}>
              <Filter id="catalogue|publicWork" triggerId="catalogue-admin-work-filter" label={activity("section")} idleText={t("adataAny")}
                options={[{value:"cooperation",label:activity("title.cooperation")}]} value={cooperation === "has" ? ["cooperation"] : []}
                onChange={values => set({worksWith:worksWithFor(values.includes("cooperation") ? "has" : "any")})} />
            </AdvancedField>}
            {canReadWork && <AdvancedField id="catalogue-work-filter" label={activity("section")}>
                <Filter id="catalogue|work" triggerId="catalogue-work-filter" label={activity("section")} value={filters.work}
                  options={CATALOG_PRIVATE_WORK.map(value => ({value, label: activity(`title.${value === "notes" ? "note" : value === "visits" ? "visit" : value}`)}))}
                  onChange={values => set({work: CATALOG_PRIVATE_WORK.filter(kind => values.includes(kind))})} />
            </AdvancedField>}
          </div>
          <div className="catalogue-advanced-footer">
            {advancedCount(filters) > 0 ? (
              <button
                type="button"
                className={`catalogue-advanced-reset ${buttonClass()}`}
                data-fa="catalogue-reset-advanced"
                data-fv=""
                // Положение «Показать неактивные» — не дополнительный фильтр: сброс снимает только набор старой ссылки (P2-09).
                onClick={() => set({ ...EMPTY_ADVANCED, updateStatus: catalogueInactiveShown(filters.updateStatus) ? [...ALL_UPDATE_STATUSES] : [] })}
              >
                <span>{t("resetAdvanced")}</span>
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
