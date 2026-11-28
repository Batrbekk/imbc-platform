// Панель фильтров каталога OP-02: `F.views.op02` от `div.filter-panel[data-catalogue-toolbar]` до `catalogueSelectionChips()`
// (shared-views.js:3217-3252). На телефоне (≤768 px) та же панель — нижняя шторка `MobileFilterDrawer` (NFR-14).
// Один адрес — один запрос: ни одно значение не задано скрыто (OPR-05); состояние фильтров — адрес страницы.
import { COMMODITY_GROUPS } from "@imbc/contracts";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useTranslations } from "use-intl";

import { type CatalogueFilters, serializeCatalog } from "@/lib/catalog-params";
import { Choice, Chevron } from "@/portal/ui/choice";
import { SortGlyph } from "@/portal/ui/data-table";
import { Filter } from "@/portal/ui/filter";
import { FilterChoice } from "@/portal/ui/filter-choice";
import { InlineReset } from "@/portal/ui/filter-chips";
import type { FilterOption } from "@/portal/ui/filter-state";
import { Icon } from "@/portal/ui/icon";
import { MobileFilterDrawer } from "@/portal/ui/mobile-filter-drawer";
import { useFormat } from "@/i18n/format";

import { CatalogueAdvanced } from "./catalogue-advanced";
import { CatalogueChips } from "./catalogue-chips";
import { advancedCount, catalogueFilterCount, EMPTY_FILTERS, inactiveShown, toggleInactive } from "./catalogue-filters";
import type { CatalogueLabels } from "./catalogue-labels";
import { useAdvancedSummary } from "./use-advanced-summary";
import type { CatalogueSearch } from "./use-catalogue-search";
import { useDictionaryFilter } from "./use-dictionary-filter";

/** Коды из адреса, которых нет среди вариантов, остаются в списке (подписаны кодом) и снимаются (OPR-04). */
const withSelected = (options: readonly FilterOption[], selected: readonly string[]): FilterOption[] => [
  ...options,
  ...selected.filter((code) => !options.some((option) => String(option.value) === code)).map((code) => ({ value: code, label: code })),
];

/** Сортировка API: направление задаёт сервер (`catalogOrder`), как у столбцов таблицы. */
const SORTS = [
  { value: "name", column: "name", dir: "asc" },
  { value: "region", column: "region", dir: "asc" },
  { value: "verified_at", column: "fresh", dir: "desc" },
] as const;

const isGroup = (value: string | number): value is (typeof COMMODITY_GROUPS)[number] =>
  (COMMODITY_GROUPS as readonly (string | number)[]).includes(value);

/** Сеанс шторки: ушла ли в историю запись, `q` при открытии и до какого момента отложенная запись текста ещё может дойти до адреса. */
type Session = {
  pushed: boolean;
  /** Запись в историю пришла только от набора текста и ещё ждёт отправки (отмена её снимает, и записи нет). */
  textPush: boolean;
  textUntil: number;
  q: string;
  page: number;
};

/** Запись текста откладывается на 350 мс (`setText`); окно чуть шире, чтобы не пропустить её. */
const TEXT_DELAY = 450;

export type Writer = (patch: Partial<CatalogueFilters>) => void;

export function CatalogueToolbar({ search, labels }: { search: CatalogueSearch; labels: CatalogueLabels }) {
  const t = useTranslations("portal.catalogue");
  const format = useFormat();
  const navigate = useNavigate();
  const { filters, set, setText } = search;
  // Панель открыта, если в адресе есть расширенный ключ (кроме актуальности: её пишет и переключатель списка) — при входе и
  // когда ключ появляется позже (Назад, ссылка внутри приложения); пока пользователь не закрыл её в этом визите.
  const keyed = advancedCount({ ...filters, updateStatus: [] }) > 0;
  const [open, setOpen] = useState(keyed || advancedCount(filters) > 0);
  const [wasKeyed, setWasKeyed] = useState(keyed);
  const [closedByUser, setClosedByUser] = useState(false);
  if (keyed !== wasKeyed) {
    setWasKeyed(keyed);
    if (keyed && !closedByUser) setOpen(true);
  }
  // Сеанс шторки: каждая запись за сеанс идёт через `write`/`writeText`. Первое настоящее изменение адреса — новая запись истории
  // (push), следующие — замена. Отмена не пишет снимок: если запись была, возвращается ровно на один шаг назад (OPR-05).
  const session = useRef<Session | null>(null);
  // Шаг назад после отмены: помечается, чтобы не сработать после ухода со страницы или нового сеанса шторки.
  const back = useRef<symbol | null>(null);
  useEffect(() => () => void (back.current = null), []);
  const changes = (patch: Partial<CatalogueFilters>) =>
    serializeCatalog({ ...filters, ...patch, page: patch.page ?? 1 }) !== serializeCatalog(filters);
  const history = (patch: Partial<CatalogueFilters>, text: boolean) => {
    const current = session.current;
    if (!current) return undefined;
    const waiting = Date.now() < current.textUntil;
    if (!current.pushed && !changes(patch)) return { history: "replace" as const };
    if (text) {
      // nuqs берёт `history` последнего вызова очереди: пока запись не ушла, каждый вызов просит push.
      const push = waiting || !current.pushed;
      if (push && !current.pushed) current.textPush = true;
      if (push) current.pushed = true;
      current.textUntil = Date.now() + TEXT_DELAY;
      return { history: push ? ("push" as const) : ("replace" as const) };
    }
    // Запись пришла от текста и ещё не в адресе: настоящую запись истории создаёт это изменение.
    const push = !current.pushed || (current.textPush && waiting);
    if (push) {
      current.pushed = true;
      current.textPush = false;
    }
    return { history: push ? ("push" as const) : ("replace" as const) };
  };
  const write: Writer = (patch) => set(patch, history(patch, false));
  const writeText: Writer = (patch) => setText(patch, history(patch, true));
  const type = useDictionaryFilter({ authority: search.requestAuthority, kind: "commodity_type", selected: filters.type, enabled: true });
  const summary = useAdvancedSummary(filters);
  const extra = advancedCount(filters);

  const cert = filters.cert.length === 1 ? filters.cert[0]! : "";
  const certificates = [
    { value: "", label: t("certificateAll") },
    ...withSelected(labels.certificateOptions, filters.cert.length === 1 ? filters.cert : []),
  ];
  const tier = filters.tier.length === 1 ? filters.tier[0]! : "";
  const groups = COMMODITY_GROUPS.map((value) => ({ value, label: t("groupValue", { group: value }) }));
  const sort = SORTS.find((item) => item.value === filters.sort) ?? SORTS[0];
  const hasFilters = search.shown !== "";

  const searchField = (
    <CatalogueSearchField value={filters.q} onChange={(q) => writeText({ q })} placeholder={t("search")} label={t("searchLabel")} />
  );

  const listControls = (
    <div className="catalogue-list-controls">
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          data-fa="catalogue-inactive"
          data-fv=""
          role="switch"
          aria-checked={inactiveShown(filters.updateStatus)}
          aria-label={t("inactive")}
          className="catalogue-switch"
          onClick={() => write({ updateStatus: toggleInactive(filters.updateStatus, !inactiveShown(filters.updateStatus)) })}
        >
          <span className="catalogue-switch-thumb" />
        </button>
        <span className="text-xs text-slate-600">{t("inactive")}</span>
        <InlineReset
          scope="catalogue"
          active={hasFilters}
          onReset={() =>
            session.current ? write({ ...EMPTY_FILTERS, q: "", sort: "name", pageSize: null }) : search.reset()
          }
        />
      </div>
      <div className="catalogue-view-controls">
        <Choice
          id="catalogue-sort-select"
          value={filters.sort}
          options={SORTS.map((item) => ({ value: item.value, label: t(`columns.${item.column}`) }))}
          onChange={(value) => write({ sort: SORTS.find((item) => item.value === value)?.value ?? "name" })}
          label={t("sortPrefix", { label: t(`columns.${sort.column}`) })}
          iconSvg={<SortGlyph direction={sort.dir} size={16} />}
          extraClass="sort-control"
        />
      </div>
    </div>
  );

  return (
    <>
      <MobileFilterDrawer
        scope="catalogue"
        count={catalogueFilterCount(filters)}
        search={searchField}
        extras={listControls}
        panelProps={{ "data-catalogue-toolbar": "" }}
        onOpen={() => {
          back.current = null;
          session.current = { pushed: false, textPush: false, textUntil: 0, q: filters.q, page: filters.page };
        }}
        onApply={() => {
          session.current = null;
        }}
        onCancel={() => {
          const current = session.current;
          session.current = null;
          if (!current?.pushed) return;
          // Запись шторки — одна: один шаг назад. Отложенный текст сначала снимается (иначе он лёг бы на страницу, куда вернулись).
          const token = Symbol("cancel");
          back.current = token;
          const path = window.location.pathname;
          const step = () => {
            if (back.current !== token || window.location.pathname !== path) return;
            back.current = null;
            void navigate(-1);
          };
          const waiting = Date.now() < current.textUntil;
          // Если запись истории была только от ещё не отправленного текста, после его отмены записи нет и шаг назад не нужен.
          const needsStep = !(waiting && current.textPush);
          if (waiting) void search.settleText(current.q, current.page).then(needsStep ? step : () => void (back.current = null));
          else step();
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
                onChange={(values) => write({ group: values.filter(isGroup) })}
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
                ]}
                onChange={(value) => write({ tier: value === "tier_1" || value === "tier_2" ? [value] : [] })}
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
            <CatalogueAdvanced search={search} open={open} write={write} writeText={writeText} />
          </>
        )}
      </MobileFilterDrawer>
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
