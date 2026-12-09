// Поиск каталога: фильтры в адресе, запрос к API и условие готовности выгрузки (OPR-05, OPR-06).
// Размер страницы зависит от экрана, если он не закреплён в адресе.
import { CATALOG_TIER_MATCH_HEADER, CATALOG_AGAR_ROSTER_HEADER, catalogFilterSchema, type CatalogPage, type InternalCatalogPage } from "@imbc/contracts";
import { type UseQueryResult, useQuery, useQueryClient } from "@tanstack/react-query";
import { createLoader, debounce, useQueryStates } from "nuqs";
import { useEffect } from "react";
import { useLocation } from "react-router";

import { type CatalogAuthority, readCatalog } from "@/features/catalog-downloads/session-proof";
import { type CatalogueFilters, catalogParsers, serializeCatalog, serializeCatalogRequest } from "@/lib/catalog-params";
import { keepPreviousWithin } from "@/lib/keep-previous";
import { useSmallScreen } from "@/portal/ui/use-small-screen";

import { withActivityDefault } from "./catalogue-filters";

/** Фильтры из записанного адреса страницы — теми же парсерами, что у полей. */
export const loadCatalog = createLoader(catalogParsers);

export type CatalogueHistory = { history?: "push" | "replace" };

export type CatalogueSearch = {
  filters: CatalogueFilters;
  /** Меняет фильтры; страница — 1, если не задана. */
  set(patch: Partial<CatalogueFilters>, options?: CatalogueHistory): void;
  /** То же для текстовых полей: адрес записывается с задержкой 350 мс. */
  setText(patch: Partial<CatalogueFilters>, options?: CatalogueHistory): void;
  reset(): void;
  /**
   * Записывает состояние целиком одним замещением, не отложенным: каждый ключ парсеров, у отсутствующих — `null`.
   * Запись ключа без задержки прерывает отложенную запись этого ключа в очереди nuqs (`debounceController.abort`,
   * nuqs/dist/index.js `setState`, nuqs/dist/debounce-*.js `DebounceController.abort`), поэтому набранный, но ещё не записанный текст
   * ни одного поля не ляжет в адрес позже. Шторка телефона: «Применить» — текущее состояние, отмена — снимок.
   */
  commit(state: CatalogueFilters): Promise<unknown>;
  /** Строка запроса к API: адрес страницы с размером страницы. */
  query: string;
  /** Адрес, который видит пользователь, включая текст, набранный меньше 350 мс назад. */
  shown: string;
  /** Выборка показанного адреса в формате API (с актуальностью по умолчанию, P2-09): начальные условия новой подписки. */
  selection: string;
  valid: boolean;
  pageSize: 10 | 20 | 50 | 100;
  result: UseQueryResult<CatalogPage | InternalCatalogPage>;
  /** Результат соответствует показанным фильтрам и не устарел: можно выгружать и подписываться. */
  ready: boolean;
  requestAuthority: CatalogAuthority;
};

export function useCatalogueSearch({ identity, proof, authority, operator=false }: {
  operator?: boolean; identity: string;
  proof: number;
  authority: boolean;
}): CatalogueSearch {
  const client = useQueryClient();
  const small = useSmallScreen();
  // Каждое изменение фильтра — новый адрес; history: push, чтобы «назад» возвращал прошлый поиск.
  // shallow: false — адаптер nuqs сообщает адрес и роутеру: иначе useLocation() в AppShell не видел бы
  // новых фильтров, и возврат после истёкшего сеанса потерял бы их.
  const [filters, setFilters] = useQueryStates(catalogParsers, { history: "push", shallow: false });
  // Поля показывают состояние nuqs сразу, а запрос строится из записанного адреса: ввод с задержкой
  // 350 мс даёт один запрос, и он совпадает с адресом, который вернёт returnTo (OPR-05).
  const { search } = useLocation();
  const loaded = loadCatalog(search);
  // 20 на компьютере и 10 на телефоне; в адрес умолчание не попадает, в API уходит всегда (OPR-06).
  const defaultSize = small ? 10 : 20;
  const pageSize = filters.pageSize ?? defaultSize;
  // Запрос — из записанного адреса целиком, включая размер страницы: оптимистичное состояние nuqs
  // не даёт промежуточного запроса «?page=3&pageSize=50».
  // P2-09: без «Показать неактивные» в адресе запрос берёт только активные и устаревшие (`withActivityDefault`).
  // OP-02: сортировка уходит в API и по умолчанию («Рекомендуемые»).
  const effective=<T extends Pick<CatalogueFilters,"updateStatus">>(f:T)=>operator && f.updateStatus.length===0 ? f : withActivityDefault(f);
  const query = serializeCatalogRequest(effective({ ...loaded, pageSize: loaded.pageSize ?? defaultSize }));
  const valid = catalogFilterSchema.safeParse(Object.fromEntries(new URLSearchParams(query))).success;
  const requestAuthority = { identity, proof };

  const result = useQuery({
    queryKey: ["catalog", identity, proof, query],
    queryFn: ({ signal }) => readCatalog<CatalogPage | InternalCatalogPage>(client, requestAuthority, `/v1/catalog/search${query}`, signal,
      {headers:{[CATALOG_AGAR_ROSTER_HEADER]:"1",...(operator?{[CATALOG_TIER_MATCH_HEADER]:"1"}:{})}}), // OP-01: pre-roster APIs safely ignore the header.
    // Owner's remarks 03.12.2026: a new filter, page or Me recheck of the same account keeps the shown rows (dimmed) until
    // the answer. A new proof still rereads (the key holds it); export waits for that answer (`ready` excludes placeholders).
    placeholderData: keepPreviousWithin(["catalog", identity]),
    enabled: authority && valid,
    gcTime: 0,
  });

  const set: CatalogueSearch["set"] = (patch, options) =>
    void setFilters({ ...patch, page: patch.page ?? 1 }, options);
  const setText: CatalogueSearch["setText"] = (patch, options) =>
    void setFilters({ ...patch, page: 1 }, { ...options, limitUrlUpdates: debounce(350) });
  const shown = serializeCatalog(filters);
  const settled =
    authority &&
    valid &&
    serializeCatalogRequest(effective({ ...filters, pageSize })) === query &&
    result.isSuccess &&
    result.fetchStatus === "idle" &&
    !result.isPlaceholderData;
  const lastPage = settled && result.data && result.data.total > 0 && result.data.items.length === 0
    ? Math.ceil(result.data.total / pageSize)
    : filters.page;
  // Смена размера экрана или состава выдачи может оставить номер уже несуществующей страницы.
  // Исправляем только текущий адрес, не теряя фильтры и не добавляя шаг к истории.
  const needsPageCorrection = filters.page > lastPage;
  useEffect(() => {
    if (needsPageCorrection) void setFilters({ page: lastPage }, { history: "replace" });
  }, [lastPage, needsPageCorrection, setFilters]);

  return {
    filters,
    set,
    setText,
    reset: () => void setFilters(null),
    commit: (state) =>
      setFilters(
        Object.fromEntries(Object.keys(catalogParsers).map((key) => [key, state[key as keyof CatalogueFilters] ?? null])),
        { history: "replace" },
      ),
    query,
    shown,
    selection: serializeCatalog(effective(filters)),
    valid,
    pageSize,
    result,
    ready: settled && !needsPageCorrection,
    requestAuthority,
  };
}
