import {ReaderForecastDocuments} from '@/features/forecast/edition-documents';
import { SkeletonTable } from "@/portal/ui/skeleton";
import {
  can,
  currentNdaStateSchema,
  isStaffForecastReader,
  LOCALES,
  forecastWorkspacePageSchema,
  manufacturerForecastQuerySchema,
  type CurrentNdaState,
  type ForecastWorkspacePage,
} from "@imbc/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { useLocale, useTranslations } from "use-intl";

import { ManufacturerNdaCard } from "@/features/manufacturer-portal/nda-card";
import { Disclosure } from "@/portal/ui/disclosure";
import { EmptyState } from "@/portal/ui/empty-state";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { PageTitle } from "@/components/app/page-title";
import { ListToolbar } from "@/portal/ui/list-toolbar";
import { Field as PortalField, inputClass } from "@/portal/ui/field";
import { FormGrid } from "@/portal/ui/form-grid";
import { SearchInput } from "@/portal/ui/search-input";
import { FilterControl } from "@/portal/ui/filter-control";
import {
  dimensions,
  wireField,
  literal,
  type Dimension,
  type Choices,
  type ForecastChoice,
} from "@/features/forecast/facet-params";
import { ForecastFacet } from "@/features/forecast/facets";
import { ForecastGrid, ForecastOrder, type GridSort } from "@/features/forecast/grid";
import { Icon } from "@/portal/ui/icon";
import { Button as PortalButton, buttonClass } from "@/portal/ui/button";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { useMe, type Me } from "@/lib/session";

const forecastPaths = { manufacturer: "/v1/forecast", staff: "/v1/imbc/forecast" } as const;
type ForecastReader = keyof typeof forecastPaths;
const ndaPath = "/v1/nda/current";

const code = (error: unknown) => (error instanceof ApiError ? error.code : undefined);
const authorityError = (error: unknown) =>
  error instanceof ApiError &&
  (error.status === 401 ||
    (error.status === 403 &&
      !["profile_verification_required", "nda_acceptance_required"].includes(error.code ?? "")) ||
    error.code === "forecast_account_changed" ||
    error.code === "nda_account_changed");
const privateRead = {
  gcTime: 0,
  retry: false,
  refetchOnMount: "always",
  refetchOnWindowFocus: "always",
  refetchOnReconnect: "always",
} as const;
type Expectation = { expectedAccountId: string; expectedOrganizationId: string };
type TextFilters = { q: string; tnVedPrefix: string; kpvedPrefix: string };
const emptyFilters: TextFilters = { q: "", tnVedPrefix: "", kpvedPrefix: "" };
/** Исходный порядок — строки файла; другая сортировка показывает общий «Сбросить». */
const DEFAULT_SORT: { key: GridSort; dir: "asc" | "desc" } = { key: "row", dir: "asc" };
type BoundChoices = { editionId: string; items: Choices };
const emptyChoices: Choices = {};

export function ManufacturerForecastPage() {
  return <ForecastPage reader="manufacturer" />;
}

export function StaffForecastPage({embedded=false,onEdition}:{embedded?:boolean;onEdition?:(value:string|undefined)=>void}={}) {
  return <ForecastPage reader="staff" embedded={embedded} onEdition={onEdition} />;
}

function ForecastPage({ reader,embedded=false,onEdition }: { reader: ForecastReader;embedded?:boolean;onEdition?:(value:string|undefined)=>void }) {
  const t = useTranslations("manufacturerForecast");
  const staff = reader === "staff";
  const me = useMe({ revalidateSensitiveView: staff });
  const user = me.isError ? undefined : me.data?.user;
  const checking = staff && me.fetchStatus !== "idle";
  const authorized =
    user &&
    (staff
      ? isStaffForecastReader(user.role) && user.organizationType === "imbc"
      : user.role === "manufacturer" && user.organizationType === "manufacturer") &&
    can(user.role, "forecast.read", "f_forecast");

  return (
    <section
      data-screen={
        staff
          ? user?.role === "expert"
            ? "SME-FORECAST"
            : user?.role === "director"
              ? "DIR-FORECAST"
              : "ADM-FORECAST"
          : "MFR-FORECAST"
      }
      className="space-y-4 forecast-page print:hidden"
    >
      {!embedded&&<PageTitle title={t("title")} />}
      {authorized ? (
        <ForecastContent
          key={JSON.stringify([reader, user.id, user.organizationId, user.role])}
          reader={reader}
          role={user.role}
          documents={!!me.data?.portalForecastDocuments}
          embedded={embedded}
          onEdition={onEdition}
          checking={checking}
          expected={{ expectedAccountId: user.id, expectedOrganizationId: user.organizationId }}
          refreshIdentity={me.refetch}
        />
      ) : me.isPending || checking ? (
        <p role="status">{t("loading")}</p>
      ) : (
        <Status message={t("forbidden")} />
      )}
    </section>
  );
}

function ForecastContent({
  reader,
  role,
  documents,
  embedded,
  onEdition,
  checking,
  expected,
  refreshIdentity,
}: {
  reader: ForecastReader;
  documents:boolean;
  embedded:boolean;
  onEdition?:(value:string|undefined)=>void;
  role: Me["user"]["role"];
  checking: boolean;
  expected: Expectation;
  refreshIdentity: () => Promise<unknown>;
}) {
  const t = useTranslations("manufacturerForecast");
  const nda = useTranslations("manufacturerNda");
  const forecastPath = forecastPaths[reader];
  const manufacturer = reader === "manufacturer";
  const formatter = useFormat();
  const rawLocale = useLocale();
  const locale = LOCALES.find((item) => item === rawLocale) ?? "kk";
  const [filters, setFilters] = useState<TextFilters>(emptyFilters);
  const [textDraft, setTextDraft] = useState<TextFilters>(emptyFilters);
  const [classification, setClassification] = useState<BoundChoices | null>(null);
  const [activeFacet, setActiveFacet] = useState<Dimension | null>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [facetBlocked, setFacetBlocked] = useState(false);
  const ui = useTranslations("portal.ui");
  const gridT = useTranslations("forecastGrid"),
    small = useSmallScreen();
  const [window, setWindow] = useState({ offset: 0, size: 10, editionId: "" }),
    [sort, setSort] = useState<{ key: GridSort; dir: "asc" | "desc" }>(DEFAULT_SORT),
    [more, setMore] = useState(false);
  const resetPage = () => setWindow((x) => ({ ...x, offset: 0, editionId: "" }));
  const selectSort = (key: GridSort, dir: "asc" | "desc") => {
    setSort({ key, dir });
    resetPage();
  };

  const [invalid, setInvalid] = useState(false);
  const [changed, setChanged] = useState(false);
  const [staffAccess, setStaffAccess] = useState<{ denied: "list" | "options" | null; attempt: number }>({
    denied: null,
    attempt: 0,
  });
  const page = Math.floor(window.offset / window.size) + 1;
  const request = new URLSearchParams({
    ...expected,
    locale,
    layout: "workspace",
    size: String(window.size),
    offset: String(window.offset),
    sort: sort.key,
    direction: sort.dir,
  });
  if (window.editionId || classification?.editionId)
    request.set("editionId", window.editionId || classification!.editionId);
  for (const name of Object.keys(filters) as (keyof TextFilters)[]) if (filters[name]) request.set(name, filters[name]);
  for (const dimension of dimensions) {
    const selected = classification?.items[dimension] ?? [];
    if (literal(dimension)) selected.forEach((item) => request.append(wireField[dimension], item.id));
    else if (selected.length) request.set(wireField[dimension], selected.map((item) => item.id).join(","));
  }
  const query = request.toString();
  const forecast = useQuery<ForecastWorkspacePage>({
    ...privateRead,
    // Disable this key as soon as staff access is rejected, even before React renders.
    enabled: (current) => !checking && !staffAccess.denied && (manufacturer || !authorityError(current.state.error)),
    queryKey: [
      "published-forecast",
      forecastPath,
      role,
      expected.expectedAccountId,
      expected.expectedOrganizationId,
      query,
      staffAccess.attempt,
    ],
    queryFn: async ({ signal }) =>
      forecastWorkspacePageSchema.parse(await api<unknown>(`${forecastPath}?${query}`, { signal })),
    // Owner's remarks 03.12.2026: a new filter or page keeps the shown rows until the answer — same account, path and
    // access attempt only. A reread of the same selection (return to the tab) still waits as before.
    placeholderData: (previous, source) =>
      source && source.queryKey[1] === forecastPath && source.queryKey[2] === role && source.queryKey[3] === expected.expectedAccountId &&
      source.queryKey[4] === expected.expectedOrganizationId && source.queryKey[6] === staffAccess.attempt ? previous : undefined,
  });
  const failure = code(forecast.error);
  const invalidScope = authorityError(forecast.error);
  // Keep the refusal for this staff session and attempt even if the query key changes.
  if (!manufacturer && invalidScope && staffAccess.denied === null) {
    setStaffAccess({ ...staffAccess, denied: "list" });
  }
  const result = forecast.data;
  const editionId = result?.edition?.id;
  const visiblePublication = forecast.isSuccess && !checking && !staffAccess.denied ? result?.edition?.publishedAt : undefined;
  useEffect(() => { onEdition?.(visiblePublication); }, [onEdition,visiblePublication]);
  const obsoleteChoices = forecast.isSuccess && classification !== null && classification.editionId !== editionId;
  useEffect(() => {
    if (invalidScope && staffAccess.denied !== "options") void refreshIdentity();
  }, [invalidScope, staffAccess.denied, refreshIdentity]);
  function resetClassification() {
    setActiveFacet(null);
    setClassification(null);
    resetPage();
  }

  function rejectChoices(error: unknown) {
    if (activeFacet === null) return;
    resetClassification();
    setFacetBlocked(true);
    setChanged(code(error) === "forecast_page_changed" || code(error) === "forecast_filter_parent_invalid");
    if (authorityError(error)) {
      if (!manufacturer) {
        setStaffAccess((access) => ({ ...access, denied: "options" }));
        void refreshIdentity();
        return;
      }
      void refreshIdentity();
    }
    void forecast.refetch();
  }
  const selected = classification?.editionId === editionId ? (classification?.items ?? emptyChoices) : emptyChoices;
  function choose(key: Dimension, values: ForecastChoice[]) {
    if (!editionId) return;
    const items = { ...selected, [key]: values };
    if (key === "source" && (selected.source ?? []).map(i => i.id).join("\n") !== values.map(i => i.id).join("\n")) {
      delete items.commodity;
      delete items.subcommodity;
    }
    if (
      key === "commodity" &&
      (selected.commodity ?? []).map((i) => i.id).join(",") !== values.map((i) => i.id).join(",")
    )
      delete items.subcommodity;
    if (key === "group" && (selected.group ?? []).map((i) => i.id).join(",") !== values.map((i) => i.id).join(","))
      delete items.type;
    setClassification(Object.values(items).some((v) => v.length) ? { editionId, items } : null);
    setActiveFacet(null);
    resetPage();
    setChanged(false);
  }

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = {
      q: textDraft.q.trim(),
      tnVedPrefix: textDraft.tnVedPrefix.trim(),
      kpvedPrefix: textDraft.kpvedPrefix.trim(),
    };
    const parsed = manufacturerForecastQuerySchema.safeParse(
      Object.fromEntries(Object.entries(values).filter(([, value]) => value)),
    );
    setInvalid(!parsed.success);
    if (parsed.success) {
      setFilters(values);
      setTextDraft(values);
      setActiveFacet(null);
      resetPage();
      setChanged(false);
    }
  }

  if (checking || (forecast.isFetching && !forecast.isPlaceholderData)) return <SkeletonTable rows={6} columns={6} />;
  if (manufacturer && failure === "profile_verification_required")
    return (
      <Status message={t("verification")}>
        <Link className={buttonClass()} to="/profile">
          {t("profile")}
        </Link>
      </Status>
    );
  if (manufacturer && failure === "nda_acceptance_required")
    return <ForecastNda expected={expected} onComplete={forecast.refetch} refreshIdentity={refreshIdentity} />;
  if (invalidScope || staffAccess.denied)
    return (
      <Status
        message={t("forbidden")}
        retry={
          manufacturer ? undefined : () => setStaffAccess((access) => ({ denied: null, attempt: access.attempt + 1 }))
        }
      />
    );
  if (manufacturer && failure === "nda_unavailable")
    return <Status message={t("ndaUnavailable")} retry={() => void forecast.refetch()} />;
  const heading = !embedded&&(
    <PortalPageTitle title={t("title")} subtitle={t(manufacturer ? "description" : "staffDescription")} />
  );
  const lostPage =
    forecast.isError &&
    (page > 1 || classification) &&
    (failure === "forecast_page_changed" ||
      failure === "forecast_cursor_invalid" ||
      (forecast.error instanceof ApiError && forecast.error.status === 409));
  if (lostPage || obsoleteChoices)
    return (
      <Status message={t("changed")}>
        <PortalButton
          primary
          label={t("firstPage")}
          onClick={() => {
            resetClassification();
            setChanged(false);
          }}
        />
      </Status>
    );
  if (forecast.isError) return <Status message={t("error")} retry={() => void forecast.refetch()} />;

  if (!result?.edition)
    return (
      <>
        {heading}
        {/* Пустое состояние прототипа (`F.empty`) в карточке таблицы прогноза. */}
        <section className="imbc-card mfr-dev-table-card" data-cabinet-result={result ? `forecast-${reader}` : undefined} role="status">
          <EmptyState icon="chart-bar"
            title={manufacturer ? nda("forecastEmpty") : t("unpublished")}
            subtitle={manufacturer ? nda("forecastEmptyText") : undefined}
          />
        </section>
      </>
    );
  const label = (d: Dimension) =>
    d === "source"
      ? gridT("declared")
      : d === "kpvedCode"
        ? gridT("KPVED_code")
        : d === "tnVedCode"
          ? gridT("TNVED_code")
          : d === "group"
            ? gridT("classified")
            : t(d);
  const textDirty = Object.keys(filters).some(
    (key) => filters[key as keyof TextFilters] !== textDraft[key as keyof TextFilters],
  );
  const facetButton = (d: Dimension, field?: { id: string; idleText: string }) => (
    <FilterControl
      key={d}
      label={label(d)}
      idleText={field?.idleText}
      labels={(selected[d] ?? []).map((i) => i.name)}
      fa="forecast-filter"
      fv={d}
      clearFa="forecast-clear"
      onClear={() => choose(d, [])}
      trigger={{
        id: field?.id,
        "aria-expanded": activeFacet === d,
        onClick: (e) => {
          setAnchor(e.currentTarget);
          setActiveFacet(activeFacet === d ? null : d);
          setFacetBlocked(false);
        },
      }}
    />
  );
  return (
    <>
      <div data-cabinet-result={`forecast-${reader}`}>
        {!embedded&&<PortalPageTitle
          title={t("title")}
          subtitle={gridT("published", { date: formatter.dateNumeric(result.edition.publishedAt) })}
          actions={documents&&role!=="director"?<ReaderForecastDocuments key={result.edition.id + query} scope={expected} editionId={result.edition.id} selection={manufacturer && !forecast.isPlaceholderData ? { query, total:result.total } : undefined}/>:undefined}
        />}
      </div>
      {changed && <p role="status">{t("changed")}</p>}
      <form
        aria-label={t("filters")}
        data-filter-scope="forecast"
        className="filter-panel forecast-filters"
        onSubmit={apply}
        id="forecast-filters"
      >
        {/* Общий тулбар реестров (ListToolbar): кнопки по ширине подписи, сортировка справа в той же строке, если
            помещается; «Сбросить» снимает и условия, и сортировку не по умолчанию (замечания владельца 06.12.2026). */}
        <ListToolbar
          className="forecast-filter-bar"
          search={
            <SearchInput
              value={textDraft.q}
              placeholder={gridT("search")}
              onChange={(q) => setTextDraft({ ...textDraft, q: q.slice(0, 160) })}
            />
          }
          reset={{
            scope: "forecast",
            filtersActive: Object.values(textDraft).some(Boolean) || Object.values(filters).some(Boolean) || !!classification,
            sortChanged: sort.key !== DEFAULT_SORT.key || sort.dir !== DEFAULT_SORT.dir,
            onReset: () => {
              setTextDraft(emptyFilters);
              setFilters(emptyFilters);
              setSort(DEFAULT_SORT);
              resetClassification();
              setFacetBlocked(false);
              setInvalid(false);
              setChanged(false);
            },
          }}
          end={
            !small && role !== "manufacturer" && (
              <div className="forecast-order">
                <ForecastOrder admin={role === "administrator"} sort={sort.key} direction={sort.dir} onSort={selectSort} />
              </div>
            )
          }
        >
          {facetButton("source")}
          {facetButton("commodity")}
          {!small && (
            <button
              className="filter-btn forecast-more"
              type="button"
              aria-expanded={more}
              aria-controls="forecast-extra"
              onClick={() => {
                setMore(!more);
                setActiveFacet(null);
              }}
            >
              <Icon name="funnel" />
              {gridT("more")}
            </button>
          )}
          {/* A-09 (SYS-05): «Применить» — в строке тулбара, место зарезервировано заранее, как у «Сбросить»: ввод до
              отправки не добавляет ряд и не сдвигает таблицу. Enter в поиске и эта кнопка отправляют одну форму. */}
          <span className="forecast-apply-slot" data-apply-visible={String(textDirty)}>
            <PortalButton
              type="submit"
              primary
              // Короткая подпись помещает кнопку в строку на 1280–1440 px; доступное имя — полное «Применить фильтры».
              label={ui("apply")}
              aria-label={t("apply")}
              {...(textDirty ? {} : ({ disabled: true, tabIndex: -1, "aria-hidden": true } as const))}
            />
          </span>
        </ListToolbar>
        <div id="forecast-extra" className="forecast-extra" hidden={!small && !more}>
          {dimensions.slice(2, 6).map((d) => facetButton(d))}
        </div>
        {dimensions.some((d) => selected[d]?.length) ? (
          <div className="mfr-dev-chips">
            {dimensions.flatMap((d) =>
              (selected[d] ?? []).map((i) => (
                <button
                  type="button"
                  className="selected-chip"
                  key={d + i.id}
                  onClick={() =>
                    choose(
                      d,
                      selected[d]!.filter((o) => o.id !== i.id),
                    )
                  }
                >
                  {i.name}
                  <Icon name="x" />
                </button>
              )),
            )}
          </div>
        ) : null}
        {facetBlocked && (
          <p role="status" className="text-sm text-muted-foreground">
            {t("optionsUnavailable")}
          </p>
        )}
        {activeFacet && (
          <ForecastFacet
            key={JSON.stringify([result.edition.id, locale, activeFacet])}
            dimension={activeFacet}
            label={label(activeFacet)}
            anchor={anchor}
            editionId={result.edition.id}
            locale={locale}
            expected={expected}
            forecastPath={forecastPath}
            role={role}
            choices={selected}
            reject={rejectChoices}
            close={() => setActiveFacet(null)}
            save={(items) => choose(activeFacet, items)}
          />
        )}
        {invalid && <Status message={t("invalidFilters")} />}
      </form>
      <ForecastGrid
        fullBook={role === "administrator" || role === "expert"}
        admin={role === "administrator"}
        documentScope={documents&&role!=="director"?expected:undefined}
        page={result}
        sort={sort.key}
        direction={sort.dir}
        onSort={selectSort}
        onPage={(p) =>
          setWindow((x) => ({ ...x, offset: (p - 1) * x.size, editionId: p > 1 ? result.edition!.id : "" }))
        }
        onSize={(size) => setWindow({ size, offset: 0, editionId: "" })}
      />
      {/* shadcn Collapsible вместо нативного <details> («▶ …» без стилей в отчёте аналитика 01.12.2026).
          Замечание владельца 06.12.2026: у всех четырёх полей видимая подпись, контролы одной высоты на одной линии,
          сетка форм дизайнера (4 колонки, уже — 2, ≤ 768 px — одна), строка пояснения под заголовком. */}
      <Disclosure title={gridT("advanced")} keepMounted className="forecast-detail-filters">
        <p className="text-xs text-slate-500 leading-relaxed mb-3">{gridT(manufacturer ? "advancedHint" : "advancedHintStaff")}</p>
        <FormGrid cols={4}>
          {dimensions.slice(6).map((d) => (
            <PortalField key={d} id={`forecast-facet-${d}`} label={label(d)}>
              {facetButton(d, { id: `forecast-facet-${d}`, idleText: gridT("anyValue") })}
            </PortalField>
          ))}
          <TextFilter
            name="tnVedPrefix"
            label={t("tnVedPrefix")}
            placeholder={gridT("tnVedPlaceholder")}
            value={textDraft.tnVedPrefix}
            onChange={(value) => setTextDraft({ ...textDraft, tnVedPrefix: value })}
            maxLength={10}
            digits
          />
          <TextFilter
            name="kpvedPrefix"
            label={t("kpvedPrefix")}
            placeholder={gridT("kpvedPlaceholder")}
            value={textDraft.kpvedPrefix}
            onChange={(value) => setTextDraft({ ...textDraft, kpvedPrefix: value })}
            maxLength={64}
          />
        </FormGrid>
      </Disclosure>
    </>
  );
}

function TextFilter({
  name,
  label,
  placeholder,
  value,
  onChange,
  maxLength,
  digits,
}: {
  name: string;
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  maxLength: number;
  digits?: boolean;
}) {
  const id = useId();
  return (
    <PortalField id={id} label={label}>
      {/* Поле вне <form> тулбара (блок под таблицей), но Enter отправляет ту же форму, что и «Применить». */}
      <input
        id={id}
        name={name}
        form="forecast-filters"
        className={inputClass}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        maxLength={maxLength}
        autoComplete="off"
        inputMode={digits ? "numeric" : undefined}
        pattern={digits ? "[0-9]{1,10}" : undefined}
      />
    </PortalField>
  );
}

function ForecastNda({
  expected,
  onComplete,
  refreshIdentity,
}: {
  expected: Expectation;
  onComplete: () => Promise<unknown>;
  refreshIdentity: () => Promise<unknown>;
}) {
  const t = useTranslations("manufacturerForecast");
  const nda = useTranslations("manufacturerNda");
  const format = useFormat();
  const [tick, setTick] = useState<CurrentNdaState["nda"] | null>(null);
  const [changed, setChanged] = useState(false);
  const query = new URLSearchParams(expected);
  const agreement = useQuery({
    ...privateRead,
    queryKey: ["forecast-current-nda", expected.expectedAccountId, expected.expectedOrganizationId],
    queryFn: async ({ signal }) => currentNdaStateSchema.parse(await api<unknown>(`${ndaPath}?${query}`, { signal })),
  });
  const accept = useMutation({
    mutationFn: async (versionNumber: number) => {
      const saved = currentNdaStateSchema.parse(
        await api<unknown>(ndaPath, { method: "POST", json: { ...expected, versionNumber, accepted: true } }),
      );
      if (!saved.accepted || !saved.profileLinked || saved.nda.version !== versionNumber)
        throw new Error("nda_not_linked");
    },
    onSuccess: async () => {
      await onComplete();
    },
    onError: async (error) => {
      if (code(error) === "nda_version_changed") {
        setTick(null);
        setChanged(true);
        await agreement.refetch();
      }
    },
  });
  const invalidScope = authorityError(agreement.error) || authorityError(accept.error);
  useEffect(() => {
    if (invalidScope) void refreshIdentity();
  }, [invalidScope, refreshIdentity]);

  if (invalidScope) return <Status message={t("forbidden")} />;
  if (agreement.isFetching) return <p role="status">{t("loading")}</p>;
  if (agreement.isError || !agreement.data)
    return <Status message={t("ndaUnavailable")} retry={() => void agreement.refetch()} />;

  const current = agreement.data;
  const checked = tick?.version === current.nda.version && tick.body === current.nda.body;
  // Шаг NDA остаётся по ТЗ (FC-01, FC-02); вид — карточка кабинета под заголовком «Прогноз спроса».
  return (
    <>
      <PortalPageTitle title={t("title")} subtitle={t("description")} />
      <ManufacturerNdaCard
        heading={nda("forecastHeading")}
        lockedTitle={nda("forecastLocked")}
        lockedText={nda("forecastLockedText")}
        title={t("ndaTitle", { version: format.number(current.nda.version) })}
        body={current.nda.body}
        accepted={current.accepted}
        checked={checked}
        busy={accept.isPending}
        tick={t("ndaCheck")}
        submitLabel={t(current.accepted ? "openForecast" : "accept")}
        notice={changed ? t("ndaChanged") : undefined}
        error={accept.isError && code(accept.error) !== "nda_version_changed" ? t("ndaError") : undefined}
        onTick={(value) => setTick(value ? current.nda : null)}
        onSubmit={() => accept.mutate(current.nda.version)}
      />
    </>
  );
}

function Status({ message, retry, children }: { message: string; retry?: () => void; children?: React.ReactNode }) {
  const t = useTranslations("manufacturerForecast");
  return (
    // Состояние прогноза — карточка с `F.empty` прототипа (без shadcn Alert, решение владельца 06.12.2026).
    <div className="imbc-card" role="status">
      <EmptyState
        icon="chart-bar"
        title={message}
        action={
          retry || children ? (
            <div className="flex flex-wrap justify-center gap-2">
              {retry && <PortalButton label={t("retry")} icon="arrow-clockwise" onClick={retry} />}
              {children}
            </div>
          ) : undefined
        }
      />
    </div>
  );
}
