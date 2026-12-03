// «Ещё фильтры» каталога OP-02: `catalogueAdvanced` (shared-views.js:3114-3145) и поля API, которых нет в прототипе
// (ОКЭД, численность «от», границы дат, флажок истёкших сертификатов, точное сотрудничество, актуальность) — в том же оформлении.
// Панель всегда в разметке: закрытая — `inert` и `aria-hidden`, как `catalogueMore` прототипа (OPR-02, OPR-03).
import { CATALOG_PRIVATE_WORK, UPDATE_STATUSES } from "@imbc/contracts";
import { type ReactNode, useState } from "react";
import { useTranslations } from "use-intl";

import { Checkbox } from "@/components/ui/checkbox";
import { buttonClass } from "@/portal/ui/button";
import { inputClass } from "@/portal/ui/field";
import { Filter } from "@/portal/ui/filter";
import { FilterChoice } from "@/portal/ui/filter-choice";
import { usePortalFormat } from "@/portal/ui/use-portal-format";
import { useSmallScreen } from "@/portal/ui/use-small-screen";

import { advancedCount, cooperationOf, EMPTY_ADVANCED, worksWithFor } from "./catalogue-filters";
import type { CatalogueSearch } from "./use-catalogue-search";
import type { Writer } from "./catalogue-toolbar";
import { useDictionaryFilter } from "./use-dictionary-filter";
import { blurOnWheel } from "@/portal/ui/form-grid-class";

const WORKS_WITH = ["0", "1", "2", "3"] as const;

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

/** `write`/`writeText` — запись фильтров через сеанс шторки (на компьютере — обычная запись в адрес). */
export function CatalogueAdvanced({ search, open, canReadWork, canFilterCooperation = true, write: set, writeText: setText }: {
  search: CatalogueSearch; open: boolean; canReadWork?: boolean; canFilterCooperation?: boolean; write: Writer; writeText: Writer;
}) {
  const t = useTranslations("portal.catalogue");
  const small = useSmallScreen();
  const activity = useTranslations("privateWork");
  const filterText = useTranslations("catalog.filters");
  const status = useTranslations("catalog.status");
  const format = usePortalFormat();
  const { filters, shown, requestAuthority } = search;
  const oked = useDictionaryFilter({
    authority: requestAuthority,
    kind: "oked",
    selected: filters.oked,
    enabled: open || filters.oked.length > 0,
  });
  const cooperation = cooperationOf(filters.worksWith);
  const unified = filters.unifiedRegister === null ? "any" : filters.unifiedRegister ? "in" : "no";
  const verifiedOn = filters.verifiedFrom === filters.verifiedTo ? filters.verifiedFrom : "";
  const dateField = (id: string, label: string, value: string, change: (value: string) => void) => (
    <AdvancedField id={id} label={label}>
      <input id={id} name={id} type="date" className={inputClass} value={value} onChange={(event) => change(event.target.value)} />
    </AdvancedField>
  );
  return (
    <div id="catalogue-advanced-collapse" className="catalogue-advanced-collapse" data-open={String(open)} aria-hidden={!open} inert={!open}>
      <div className="catalogue-advanced-clip">
        <div id="catalogue-advanced-panel" className="catalogue-advanced-panel" role="group" aria-label={t("advancedGroup")}>
          {/* P2-06: the API fields below the design's own (OKED, work, cooperation count, update status) have their label
              above; an idle trigger says «Все» instead of repeating a long label («Сотрудничество с крупными операторами»
              was cut to «…с крупными оп...» at 1440 px). The design's own fields keep the field name, as in the prototype. */}
          <div className="catalogue-advanced-grid">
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
                emptyValue="any"
              />
            </AdvancedField>
            )}
            <HeadcountField
              id="catalogue-headcount-max"
              label={t("headcountMax")}
              placeholder={t("headcountMaxPlaceholder")}
              value={filters.headcountMax}
              stamp={shown}
              onCommit={(headcountMax) => setText({ headcountMax })}
            />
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
            {/* Ниже — поля API, которых нет в прототипе, в том же оформлении. */}
            {canReadWork && <AdvancedField id="catalogue-work-filter" label={activity("section")}>
                <Filter id="catalogue|work" triggerId="catalogue-work-filter" label={activity("section")} idleText={t("adataAny")} value={filters.work}
                  options={CATALOG_PRIVATE_WORK.map(value => ({value, label: activity(`title.${value === "notes" ? "note" : value === "visits" ? "visit" : value}`)}))}
                  onChange={values => set({work: CATALOG_PRIVATE_WORK.filter(kind => values.includes(kind))})} />
            </AdvancedField>}
            <AdvancedField label={filterText("oked")}>
              <div id="catalogue-oked-filter">
                <Filter
                  id="catalogue|oked"
                  idleText={t("adataAny")}
                  label={filterText("oked")}
                  options={oked.options}
                  value={filters.oked}
                  onChange={(values) => set({ oked: values.map(String) })}
                  query={oked.query}
                  status={oked.status}
                />
              </div>
            </AdvancedField>
            <HeadcountField
              id="catalogue-headcount-min"
              label={filterText("headcountMin")}
              placeholder={t("headcountMaxPlaceholder")}
              value={filters.headcountMin}
              stamp={shown}
              onCommit={(headcountMin) => setText({ headcountMin })}
            />
            {dateField("catalogue-verified-from", filterText("verifiedFrom"), filters.verifiedFrom, (verifiedFrom) => set({ verifiedFrom }))}
            {dateField("catalogue-verified-to", filterText("verifiedTo"), filters.verifiedTo, (verifiedTo) => set({ verifiedTo }))}
            <AdvancedField label={filterText("worksWith")}>
              <div id="catalogue-works-with-filter">
                <Filter
                  id="catalogue|worksWith"
                  idleText={t("adataAny")}
                  label={filterText("worksWith")}
                  options={WORKS_WITH.map((value) => ({ value, label: filterText("worksWithValue", { count: format.number(Number(value)) }) }))}
                  value={filters.worksWith}
                  onChange={(values) => set({ worksWith: WORKS_WITH.filter((value) => values.includes(value)) })}
                />
              </div>
            </AdvancedField>
            <AdvancedField label={filterText("updateStatus")}>
              <div id="catalogue-update-status-filter">
                <Filter
                  id="catalogue|updateStatus"
                  idleText={t("adataAny")}
                  label={filterText("updateStatus")}
                  options={UPDATE_STATUSES.map((value) => ({ value, label: status(value) }))}
                  value={filters.updateStatus}
                  onChange={(values) => {
                    // Все три статуса — то же, что «без ограничения» (как у переключателя «Показать неактивные»).
                    const chosen = UPDATE_STATUSES.filter((value) => values.includes(value));
                    set({ updateStatus: chosen.length === UPDATE_STATUSES.length ? [] : chosen });
                  }}
                />
              </div>
            </AdvancedField>
            {/* Флажок shadcn/ui на строке полей: по высоте элемента управления, подпись через отступ (не `> label` поля). */}
            <div className="catalogue-advanced-field flex items-end">
              <div className="flex min-h-(--control-height) items-center gap-2">
                <Checkbox
                  id="catalogue-cert-any-status"
                  checked={filters.certAnyStatus === true}
                  onCheckedChange={(checked) => set({ certAnyStatus: checked ? true : null })}
                />
                <label htmlFor="catalogue-cert-any-status" className="cursor-pointer text-[13px] leading-snug text-slate-800">
                  {filterText("certAnyStatus")}
                </label>
              </div>
            </div>
          </div>
          <div className="catalogue-advanced-footer">
            {advancedCount(filters) > 0 ? (
              <button
                type="button"
                className={`catalogue-advanced-reset ${buttonClass()}`}
                data-fa="catalogue-reset-advanced"
                data-fv=""
                onClick={() => set(EMPTY_ADVANCED)}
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
