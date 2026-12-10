import { AGAR_PROGRAM_STATUSES, CATALOG_PRIVATE_WORK, CATALOG_SORT_DIRECTIONS, CATALOG_SORTS, CATALOG_PROFILE_STATUSES, CATALOG_GROUP_VALUES, IMBC_ASSESSMENT_BAND_KEYS, PROFILE_TIERS, UPDATE_STATUSES } from "@imbc/contracts";
import {
  createSerializer,
  type inferParserType,
  parseAsArrayOf,
  parseAsBoolean,
  parseAsInteger,
  parseAsNumberLiteral,
  parseAsString,
  parseAsStringLiteral,
} from "nuqs";

/**
 * Фильтры каталога в адресе страницы (OPR-05, D-21). Формат совпадает с catalogFilterSchema
 * из @imbc/contracts: списки через запятую, логические — true/false. Запрос в
 * GET /api/v1/catalog/search строится из этих ключей, поэтому известный ключ уходит в API в том
 * же виде, что и в адресе, а ссылку можно переслать. Размер страницы — по выбору пользователя (10, 20, 50, 100).
 */
export const catalogParsers = {
  register: parseAsStringLiteral(["published", "unpublished"] as const),
  // REV-04: «Статус профиля» — только у ролей IMBC со всеми профилями; другим ролям сервер отвечает 403.
  profileStatus: parseAsArrayOf(parseAsStringLiteral(CATALOG_PROFILE_STATUSES)).withDefault([]),
  q: parseAsString.withDefault(""),
  region: parseAsArrayOf(parseAsString).withDefault([]),
  group: parseAsArrayOf(parseAsStringLiteral(CATALOG_GROUP_VALUES)).withDefault([]),
  type: parseAsArrayOf(parseAsString).withDefault([]),
  cert: parseAsArrayOf(parseAsString).withDefault([]),
  // Уровень компании (OPR-02): Tier 1/2/3, Tier 3 — выбор эксперта (решение владельца 30.11.2026); неизвестное значение
  // (tier_4) парсер отбрасывает, и в API оно не уходит.
  tier: parseAsArrayOf(parseAsStringLiteral(PROFILE_TIERS)).withDefault([]),
  productTier3: parseAsBoolean,
  agarYear: parseAsInteger,
  agarStatus: parseAsStringLiteral(AGAR_PROGRAM_STATUSES),
  surveyed: parseAsBoolean,
  unifiedRegister: parseAsBoolean,
  tnved: parseAsString.withDefault(""),
  kpved: parseAsString.withDefault(""),
  oked: parseAsArrayOf(parseAsString).withDefault([]),
  work: parseAsArrayOf(parseAsStringLiteral(CATALOG_PRIVATE_WORK)).withDefault([]),
  worksWith: parseAsArrayOf(parseAsStringLiteral(["0", "1", "2", "3"] as const)).withDefault([]),
  headcountMin: parseAsInteger,
  headcountMax: parseAsInteger,
  certValidUntil: parseAsString.withDefault(""),
  certAnyStatus: parseAsBoolean,
  verifiedFrom: parseAsString.withDefault(""),
  verifiedTo: parseAsString.withDefault(""),
  updateStatus: parseAsArrayOf(parseAsStringLiteral(UPDATE_STATUSES)).withDefault([]),
  // «Проверка Adata» прототипа (`catalogueAdata`): есть ли опубликованный отчёт DD; решение владельца 30.11.2026 (delta v1.4).
  adata: parseAsStringLiteral(["yes", "no"] as const),
  // «e-Ondiris» прототипа (`catalogueExtraConditions`): поля в панели нет, условие из подписки видно чипом «Другие условия выборки».
  eondiris: parseAsStringLiteral(["yes", "no"] as const),
  // «Оценка IMBC» (B12 от 03.12.2026): диапазон оценки из «Обзора»; отбирать по нему могут только роли IMBC (сервер — 403).
  assessment: parseAsArrayOf(parseAsStringLiteral(IMBC_ASSESSMENT_BAND_KEYS)).withDefault([]),
  // OP-02: «Рекомендуемые» по умолчанию, как в прототипе; в адрес умолчание не пишется, в API уходит всегда
  // (`serializeCatalogRequest`). `verified_at` — значение старых ссылок (NFR-06).
  sort: parseAsStringLiteral(CATALOG_SORTS).withDefault("recommended"),
  // Направление выбранной сортировки; без значения — по возрастанию (`dir: 1` прототипа).
  dir: parseAsStringLiteral(CATALOG_SORT_DIRECTIONS),
  page: parseAsInteger.withDefault(1),
  // Размер страницы выбирает пользователь (OPR-06); без умолчания: 20 на компьютере и 10 на телефоне подставляет страница,
  // неизвестное значение отбрасывается, как tier_4.
  pageSize: parseAsNumberLiteral([10, 20, 50, 100] as const),
};

export const serializeCatalog = createSerializer(catalogParsers);

/**
 * Запрос к API: тот же порядок ключей, но сортировка передаётся и по умолчанию — у API своё умолчание (`name`, Pull API
 * и подписки, NFR-06), а каталог открывается «Рекомендуемыми» (OP-02).
 */
export const serializeCatalogRequest = createSerializer({ ...catalogParsers, sort: parseAsStringLiteral(CATALOG_SORTS) });

export type CatalogueFilters = inferParserType<typeof catalogParsers>;
