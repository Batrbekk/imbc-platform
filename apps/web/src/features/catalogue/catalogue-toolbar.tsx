// Панель фильтров каталога OP-02: `F.views.op02` от `div.filter-panel[data-catalogue-toolbar]` до `catalogueSelectionChips()`
// (shared-views.js:3217-3252). На телефоне (≤768 px) та же панель — нижняя шторка `MobileFilterDrawer` (NFR-14).
// Один адрес — один запрос: ни одно значение не задано скрыто (OPR-05); состояние фильтров — адрес страницы.
import { CATALOG_PROFILE_STATUSES, COMMODITY_GROUPS, type CommodityGroup } from "@imbc/contracts";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useLocation } from "react-router";
import { useTranslations } from "use-intl";

import type { CatalogueFilters } from "@/lib/catalog-params";
import { Choice, Chevron } from "@/portal/ui/choice";
import { SortGlyph } from "@/portal/ui/data-table";
import { Filter } from "@/portal/ui/filter";
import { FilterChoice } from "@/portal/ui/filter-choice";
import { InlineReset } from "@/portal/ui/filter-chips";
import type { FilterOption } from "@/portal/ui/filter-state";
import { Icon } from "@/portal/ui/icon";
import { MobileFilterDrawer } from "@/portal/ui/mobile-filter-drawer";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { useFormat } from "@/i18n/format";

import { AdataChoice, CatalogueAdvanced, ProcurementFields } from "./catalogue-advanced";
import { CatalogueChips } from "./catalogue-chips";
import { advancedCount, catalogueFilterCount, catalogueInactiveShown, EMPTY_FILTERS, inactiveShown, toggleInactive, toggleCatalogueInactive } from "./catalogue-filters";
import type { CatalogueLabels } from "./catalogue-labels";
import { useAdvancedSummary } from "./use-advanced-summary";
import { type CatalogueSearch, loadCatalog } from "./use-catalogue-search";
import { useDictionaryFilter } from "./use-dictionary-filter";
import { CatalogueViewSwitch, type CatalogueView } from "./catalogue-view-switch";
import { CATALOGUE_SORTS, selectSort, sortColumn, sortDirection } from "./catalogue-sort";

/** Коды из адреса, которых нет среди вариантов, остаются в списке (подписаны кодом) и снимаются (OPR-04). */
const withSelected = (options: readonly FilterOption[], selected: readonly string[]): FilterOption[] => [
  ...options,
  ...selected.filter((code) => !options.some((option) => String(option.value) === code)).map((code) => ({ value: code, label: code })),
];


const isGroup = (value: string | number): value is (typeof COMMODITY_GROUPS)[number] =>
  (COMMODITY_GROUPS as readonly (string | number)[]).includes(value);

/**
 * Сеанс шторки телефона: снимок записанного адреса при открытии и признак, что за сеанс что-то писали. Шторка не пишет в историю
 * браузера: каждая запись — `replace`, отмена возвращает снимок одной записью, «Применить» фиксирует текущее состояние.
 */
type Session = { snapshot: CatalogueFilters; dirty: boolean };

export type Writer = (patch: Partial<CatalogueFilters>) => void;

export function CatalogueToolbar({ operator=false, search, labels, canReadProductTier, canReadAgarSummary, canReadWork, canFilterCooperation, canFilterPublication, canFilterProfileStatus, showProfileStatusChips = canFilterProfileStatus, view, onViewChange }: {
  operator?:boolean; search: CatalogueSearch; labels: CatalogueLabels; canReadProductTier?: boolean; canReadAgarSummary?: boolean; canReadWork?: boolean; canFilterCooperation?: boolean; canFilterPublication?: boolean;
  /** REV-04: «Статус профиля» прототипа (`moderation`) — роли IMBC, читающие все профили; у ГД поля нет (CAT-01, wave 2). */
  canFilterProfileStatus?: boolean;
  /** Чипы «Статуса профиля» из старой ссылки: условие сервера остаётся видимым и снимается и без поля (CAT-01). */
  showProfileStatusChips?: boolean;
  view: CatalogueView; onViewChange: (view: CatalogueView) => void;
}) {
  const t = useTranslations("portal.catalogue");
  const registry = useTranslations("adminRegistry");
  const overview = useTranslations("portal.overview");
  const format = useFormat();
  // «Проверка Adata» на телефоне — в самой шторке, вне «Ещё фильтры» (`catalogueAdvanced` прототипа).
  const small = useSmallScreen();
  const { filters, set, setText } = search;
  // Панель открыта, если в адресе есть расширенный ключ (актуальность — только набор старой ссылки, не положение
  // переключателя списка, P2-09) — при входе и когда ключ появляется позже (Назад, ссылка внутри приложения); пока
  // пользователь не закрыл её в этом визите.
  const keyed = advancedCount(filters) > 0;
  const [open, setOpen] = useState(keyed);
  const [wasKeyed, setWasKeyed] = useState(keyed);
  const [closedByUser, setClosedByUser] = useState(false);
  if (keyed !== wasKeyed) {
    setWasKeyed(keyed);
    if (keyed && !closedByUser) setOpen(true);
  }
  // Сеанс шторки: все записи за него — `replace` (на компьютере сеанса нет, и запись обычная: push, текст с задержкой 350 мс).
  const session = useRef<Session | null>(null);
  const [drawerEntry, setDrawerEntry] = useState(0);
  const { search: location, pathname } = useLocation();
  // Адрес каталога, на котором смонтирована панель: с ним сверяется отмена при размонтировании.
  const [home] = useState(pathname);
  // Размонтирование при открытой шторке — тоже выход из сеанса (R11, R19): повторное подтверждение сеанса при возврате
  // во вкладку снимает панель вместе со шторкой. Изменённый сеанс отменяется, как «Отмена»: снимок одной неотложенной
  // записью. Только пока окно ещё на странице каталога: после «Назад» или перехода снимок лёг бы в адрес чужой
  // страницы (отложенные записи nuqs снимает сам при `popstate` и `pushState`). Запись идёт через сеттер
  // `useQueryStates` страницы, который размонтированием панели не снимается.
  const cancelOnTeardown = useEffectEvent(() => {
    const current = session.current;
    session.current = null;
    if (current?.dirty && window.location.pathname === home) void search.commit(current.snapshot);
  });
  useEffect(() => {
    // Back/Forward can change only the query. The destination owns its URL; never replace it with
    // the previous entry's snapshot. Remount the drawer to dismiss any nested facet popover too.
    const onHistoryTraversal = () => {
      if (!session.current) return;
      session.current = null;
      setDrawerEntry((entry) => entry + 1);
    };
    window.addEventListener("popstate", onHistoryTraversal, true);
    return () => {
      window.removeEventListener("popstate", onHistoryTraversal, true);
      cancelOnTeardown();
    };
  }, []);
  const options = () => {
    if (session.current) session.current.dirty = true;
    return session.current ? { history: "replace" as const } : undefined;
  };
  const write: Writer = (patch) => set(patch, options());
  const writeText: Writer = (patch) => setText(patch, options());
  // Замечания IMBC 03.12.2026: виды выбранных групп (5), которые предлагает каталог (7); в неопубликованном регистре
  // администратора — весь справочник.
  const type = useDictionaryFilter({ authority: search.requestAuthority, kind: "commodity_type", selected: filters.type, enabled: true,
    groups: filters.group, offered: filters.register !== "unpublished" });
  /** Выбор группы снимает виды других групп: такое сочетание ничего не находит (замечание 5). */
  const writeGroups = (group: CommodityGroup[]) => write({ group, type: group.length
    ? filters.type.filter((code) => { const owner = type.groupOf(code); return owner === undefined || (!!owner && group.includes(owner as CommodityGroup)); })
    : filters.type });
  const summary = useAdvancedSummary(filters);
  const extra = advancedCount(filters);

  const cert = filters.cert.length === 1 ? filters.cert[0]! : "";
  const certificates = [
    { value: "", label: t("certificateAll") },
    ...withSelected(labels.certificateOptions, filters.cert.length === 1 ? filters.cert : []),
  ];
  // «Tier 3» прототипа (`tierMatches`): уровень компании Tier 3 (выбор эксперта, решение владельца 30.11.2026) или,
  // у читателя tier.read_products, продукция Tier 3 — сервер объединяет tier=tier_3 и productTier3=true через OR.
  const tier = filters.productTier3 === true && canReadProductTier ? "tier_3" : filters.tier.length === 1 ? filters.tier[0]! : "";
  const groups = COMMODITY_GROUPS.map((value) => ({ value, label: t("groupValue", { group: value }) }));
  // OP-02: «Сортировка: …» прототипа (`catalogueSortSelect`) — «Рекомендуемые» и шесть столбцов, значок — направление.
  const sortLabel = (value: (typeof CATALOGUE_SORTS)[number]["value"] | "verified_at") => {
    const column = sortColumn(value);
    return column ? t(`columns.${column}`) : t("sortRecommended");
  };
  const hasFilters = search.shown !== "";

  const searchField = (
    <CatalogueSearchField value={filters.q} onChange={(q) => writeText({ q })} placeholder={t("search")} label={t("searchLabel")} />
  );

  const includesUnresponsive=operator?inactiveShown(filters.updateStatus):catalogueInactiveShown(filters.updateStatus);
  const listControls = (
    <div className="catalogue-list-controls">
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          data-fa="catalogue-inactive"
          data-fv=""
          role="switch"
          aria-checked={includesUnresponsive}
          aria-label={t(operator?"includeUnresponsive":"inactive")}
          className="catalogue-switch"
          onClick={() => write({ updateStatus: operator ? toggleInactive(filters.updateStatus,!includesUnresponsive) : toggleCatalogueInactive(filters.updateStatus,!includesUnresponsive) })}
        >
          <span className="catalogue-switch-thumb" />
        </button>
        <span className="text-xs text-slate-600">{t(operator?"includeUnresponsive":"inactive")}</span>
        <InlineReset
          scope="catalogue"
          active={hasFilters}
          onReset={() =>
            session.current ? write({ ...EMPTY_FILTERS, q: "", sort: "recommended", dir: null, pageSize: null }) : search.reset()
          }
        />
      </div>
      <div className="catalogue-view-controls">
        {canFilterPublication && <Choice
          id="catalogue-publication-filter"
          label={registry("status")}
          value={filters.register ?? "all"}
          options={[{ value: "all", label: registry("allPublicationStatuses") },
            { value: "published", label: registry("published") }, { value: "unpublished", label: registry("unpublished") }]}
          onChange={value => write({ register: value === "published" || value === "unpublished" ? value : null })}
        />}
        <Choice
          id="catalogue-sort-select"
          value={filters.sort}
          options={CATALOGUE_SORTS.map((item) => ({ value: item.value, label: sortLabel(item.value) }))}
          onChange={(value) => {
            const next = CATALOGUE_SORTS.find((item) => item.value === value)?.value;
            if (next) write(selectSort(filters, next));
          }}
          label={t("sortPrefix", { label: sortLabel(filters.sort) })}
          iconSvg={<SortGlyph direction={sortDirection(filters)} size={16} />}
          extraClass="sort-control"
        />
        <CatalogueViewSwitch view={view} onChange={onViewChange} />
      </div>
    </div>
  );

  return (
    <>
      <MobileFilterDrawer
        key={drawerEntry}
        scope="catalogue"
        count={catalogueFilterCount(filters,operator)}
        search={searchField}
        extras={listControls}
        panelProps={{ "data-catalogue-toolbar": "" }}
        onOpen={() => {
          // Снимок — из записанного адреса, а не из оптимистичного состояния: оно может содержать неотправленный текст.
          session.current = { snapshot: loadCatalog(location), dirty: false };
        }}
        onApply={() => {
          const current = session.current;
          session.current = null;
          // Текущее состояние одной неотложенной записью: текст, набранный меньше 350 мс назад, ложится сразу.
          if (current?.dirty) void search.commit(filters);
        }}
        onCancel={() => {
          const current = session.current;
          session.current = null;
          // Снимок одной неотложенной записью: она же снимает отложенные записи любых полей.
          if (current?.dirty) void search.commit(current.snapshot);
        }}
        onReset={() => write(EMPTY_FILTERS)}
      >
        {(searchNode) => (
          <>
            <div className="filter-row-primary" data-catalogue-toolbar-row="1">
              {searchNode}
              <Filter
                id="catalogue|region"
                label={t("region")}
                options={withSelected(labels.regionOptions, filters.region)}
                value={filters.region}
                onChange={(values) => write({ region: values.map(String) })}
              />
              <Filter
                id="catalogue|group"
                label={t("group")}
                options={groups}
                value={filters.group}
                onChange={(values) => writeGroups(values.filter(isGroup))}
              />
              <Filter
                id="catalogue|type"
                label={t("type")}
                options={type.options}
                value={filters.type}
                onChange={(values) => write({ type: values.map(String) })}
                query={type.query}
                status={type.status}
              />
            </div>
            <div className="filter-row-secondary" data-catalogue-toolbar-row="2">
              {canFilterProfileStatus ? (
                <Filter
                  id="catalogue|profileStatus"
                  label={t("profileStatus")}
                  options={CATALOG_PROFILE_STATUSES.map((value) => ({ value, label: t(`profileStatuses.${value}`) }))}
                  value={filters.profileStatus}
                  onChange={(values) => write({ profileStatus: CATALOG_PROFILE_STATUSES.filter((value) => values.includes(value)) })}
                />
              ) : null}
              <FilterChoice
                id="catalogue-cert-select"
                value={cert}
                options={certificates}
                onChange={(value) => write({ cert: value ? [value] : [] })}
                label={t("certificate")}
              />
              <FilterChoice
                id="catalogue-survey-select"
                value={filters.surveyed === null ? "" : filters.surveyed ? "yes" : "no"}
                options={[
                  { value: "", label: t("surveyAny") },
                  { value: "yes", label: t("surveyYes") },
                  { value: "no", label: t("surveyNo") },
                ]}
                onChange={(value) => write({ surveyed: value === "" ? null : value === "yes" })}
                label={t("survey")}
              />
              <FilterChoice
                id="catalogue-tier-select"
                value={tier}
                options={[
                  { value: "", label: t("tierAll") },
                  { value: "tier_1", label: t("tier.tier_1") },
                  { value: "tier_2", label: t("tier.tier_2") },
                  { value: "tier_3", label: t("tier.tier_3") },
                ]}
                onChange={(value) => write({
                  tier: value === "tier_1" || value === "tier_2" || value === "tier_3" ? [value] : [],
                  productTier3: value === "tier_3" && canReadProductTier ? true : null,
                })}
                label={t("tierLabel")}
              />
              <button
                type="button"
                id="catalogue-more-button"
                className="filter-btn filter-more-button"
                data-extra-count={extra}
                title={summary ? t("selectionChip", { label: t("more"), value: summary }) : t("more")}
                data-fa="catalogue-more"
                data-fv=""
                aria-expanded={open}
                aria-controls="catalogue-advanced-collapse"
                onClick={() => {
                  if (open) setClosedByUser(true);
                  setOpen(!open);
                }}
              >
                <Icon name="funnel" />
                <span data-catalogue-more-label="">{open ? t("less") : t("more")}</span>
                {extra ? (
                  <span className="filter-count-badge inline-flex items-center justify-center min-w-[18px] h-[18px] px-1.5 rounded-full bg-primary text-white text-[11px] font-semibold tabular-nums">
                    {format.number(extra)}
                  </span>
                ) : null}
                <span className="catalogue-more-chevron">
                  <Chevron />
                </span>
              </button>
            </div>
            {small && <AdataChoice value={filters.adata} write={write} />}
            {small && operator && <ProcurementFields search={search} write={writeText} operator/>}
            <CatalogueAdvanced operator={operator} adminPublicWork={canFilterPublication} canReadWork={canReadWork} canFilterCooperation={canFilterCooperation} search={search} open={open} write={write} writeText={writeText} />
          </>
        )}
      </MobileFilterDrawer>
      {showProfileStatusChips && filters.profileStatus.length > 0 && (
        <div className="catalogue-selection-chips" data-catalogue-profile-status="">
          {filters.profileStatus.map((value) => (
            <button key={value} type="button" className="catalogue-extra-condition"
              aria-label={t("removeChip", { label: t(`profileStatuses.${value}`) })}
              onClick={() => write({ profileStatus: filters.profileStatus.filter((item) => item !== value) })}>
              {t(`profileStatuses.${value}`)}<Icon name="x" />
            </button>
          ))}
        </div>
      )}
      {filters.assessment.length > 0 && (
        <div className="catalogue-selection-chips" data-catalogue-assessment="">
          {filters.assessment.map((band) => {
            const label = t("assessmentChip", { band: overview("assessmentBand", { from: format.number(Number(band.split("-")[0])), to: format.number(Number(band.split("-")[1])) }) });
            return (
              <button key={band} type="button" className="catalogue-extra-condition" aria-label={t("removeChip", { label })}
                onClick={() => write({ assessment: filters.assessment.filter((item) => item !== band) })}>
                {label}<Icon name="x" />
              </button>
            );
          })}
        </div>
      )}
      {filters.register === "published" && (
        <div className="catalogue-selection-chips">
          <button type="button" className="catalogue-extra-condition" aria-label={t("removeChip", { label: t("publishedRegister") })} onClick={() => write({ register: null })}>
            {t("publishedRegister")}<Icon name="x" />
          </button>
        </div>
      )}
      {canReadAgarSummary && filters.agarYear !== null && (
        <div className="catalogue-selection-chips" aria-label={t("agarChip", { year: String(filters.agarYear) })}>
          <button type="button" className="catalogue-extra-condition" onClick={() => write({ agarYear: null, agarStatus: null })}>
            {t("agarChip", { year: String(filters.agarYear) })}{filters.agarStatus && ` · ${t(`agarStatuses.${filters.agarStatus}`)}`}
            <Icon name="x" />
          </button>
        </div>
      )}
      <CatalogueChips
        filters={filters}
        labels={labels}
        onRemove={(key, value) =>
          write(key === "cert" ? { cert: filters.cert.filter((code) => code !== value) } : { tier: filters.tier.filter((tier) => tier !== value) })
        }
      />
    </>
  );
}

/** Поле поиска прототипа (`F.views.op02`): не `SearchInput` кита — у него другая обёртка. `className` добавляет шторка. */
function CatalogueSearchField({
  value,
  onChange,
  placeholder,
  label,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
  className?: string;
}) {
  return (
    <div className={`relative min-w-0${className ? ` ${className}` : ""}`}>
      <Icon name="magnifying-glass" className="text-[16px] text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
      <input
        type="search"
        value={value}
        maxLength={200}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={label}
        className="w-full h-9 pl-9 pr-3 rounded-[8px] bg-white border border-border text-[13px] text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/20"
      />
    </div>
  );
}
