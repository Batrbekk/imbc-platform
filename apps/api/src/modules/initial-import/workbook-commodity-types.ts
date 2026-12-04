/**
 * Товарные виды книги аналитика (MIG-09/10, MAN-23; аудит дизайнера 02.12.2026, «Товарные виды и названия компаний»):
 * столбец Commodity type (E) книги производителей под своей группой — столбец Commodity group (F). В книге 37
 * написаний; после склейки регистра, пробелов и «/ » остаётся 23 вида в группах A–E. «OUT OF», «N/A» и пусто — без
 * группы, как в import-enrich.
 *
 * Справочник commodity_type расширяется этими видами штатным загрузчиком (loadReferenceFile) со статусом provisional —
 * до утверждения перечня IMBC. Существующие значения не меняются: Valves уже есть (код `valves`, «Трубопроводная
 * арматура»), он и используется. Английское название — нормализованное написание книги; kk и ru — перевод проекта
 * отраслевыми терминами, ждёт вычитки IMBC.
 *
 * Склейка написаний (`aliases`): «Electrical equipment» (1 строка) — тот же вид, что «Electrical» (114 строк) той же
 * группы A: отдельного вида «электрооборудование» рядом с «Electrical» в перечне нет, слово equipment ничего не
 * различает. «Material and product handling equipment» — то же, что «Materials & Product Handling Equipment».
 * Четыре написания «Steel / Metal materials» и пробелы вокруг «/» склеивает само сравнение (comparableTypeName).
 * Только чистые данные и функции: команды import-enrich и тесты.
 */
import type { ReferenceFile } from '@imbc/contracts';
import { comparableTypeName, type GroupCode } from './region-match.js';

type WorkbookType = {
  code: string;
  group: GroupCode;
  names: { kk: string; ru: string; en: string };
  /** Другие написания столбца E той же группы. */
  aliases?: readonly string[];
};

/** Вид книги, который уже есть в справочнике: позиция получает существующее значение. */
export const EXISTING_WORKBOOK_TYPES: readonly { code: string; group: GroupCode; en: string }[] = [
  { code: 'valves', group: 'A', en: 'Valves' },
];

/** 22 новых вида; вместе с Valves — 23 вида книги в группах A–E. Порядок — группа, затем порядок книги. */
export const WORKBOOK_TYPES: readonly WorkbookType[] = [
  {
    code: 'electrical',
    group: 'A',
    names: { kk: 'Электртехникалық жабдықтар', ru: 'Электротехническое оборудование', en: 'Electrical' },
    aliases: ['Electrical equipment'],
  },
  {
    code: 'instrumentation',
    group: 'A',
    names: {
      kk: 'Бақылау-өлшеу аспаптары және автоматика',
      ru: 'Контрольно-измерительные приборы и автоматика',
      en: 'Instrumentation',
    },
  },
  {
    code: 'generators_power_sources',
    group: 'A',
    names: {
      kk: 'Генераторлар және қуат көздері',
      ru: 'Генераторы и источники питания',
      en: 'Generators, power sources',
    },
  },
  {
    code: 'linepipe_pipe_materials',
    group: 'B',
    names: {
      kk: 'Құбырлар және құбыр желісі материалдары',
      ru: 'Трубы и материалы для трубопроводов',
      en: 'Linepipe & pipe materials',
    },
  },
  {
    code: 'pumps_seals',
    group: 'B',
    names: { kk: 'Сорғылар және тығыздағыштар', ru: 'Насосы и уплотнения', en: 'Pumps & Seals' },
  },
  {
    code: 'hvac',
    group: 'B',
    names: {
      kk: 'Жылыту, желдету және ауа баптау',
      ru: 'Отопление, вентиляция и кондиционирование',
      en: 'HVAC',
    },
  },
  {
    code: 'process_filters',
    group: 'B',
    names: { kk: 'Технологиялық сүзгілер', ru: 'Технологические фильтры', en: 'Process Filters' },
  },
  {
    code: 'atms',
    group: 'B',
    names: { kk: 'Сауда және төлем терминалдары', ru: 'Торговые и платёжные терминалы', en: 'ATMs' },
  },
  {
    code: 'chemicals_oils_paints',
    group: 'C',
    names: {
      kk: 'Химиялық өнімдер, майлар және лак-бояу материалдары',
      ru: 'Химическая продукция, масла и лакокрасочные материалы',
      en: 'Chemical / Oils / Paints',
    },
  },
  {
    code: 'safety_firefighting_equipment',
    group: 'C',
    names: {
      kk: 'Қауіпсіздік және өрт сөндіру жабдықтары',
      ru: 'Оборудование безопасности и пожаротушения',
      en: 'Safety & firefighting equipment',
    },
  },
  {
    code: 'heat_exchangers_air_coolers',
    group: 'C',
    names: {
      kk: 'Жылу алмастырғыштар және ауамен салқындату аппараттары',
      ru: 'Теплообменники и аппараты воздушного охлаждения',
      en: 'Heat Exchangers & Air coolers',
    },
  },
  {
    code: 'insulation_materials',
    group: 'C',
    names: { kk: 'Оқшаулағыш материалдар', ru: 'Изоляционные материалы', en: 'Insulation materials' },
  },
  {
    code: 'material_handling_equipment',
    group: 'C',
    names: {
      kk: 'Жүк көтеру-тасымалдау және тиеу-түсіру жабдықтары',
      ru: 'Подъёмно-транспортное и погрузочно-разгрузочное оборудование',
      en: 'Materials & Product Handling Equipment',
    },
    aliases: ['Material and product handling equipment'],
  },
  {
    code: 'steel_metal_materials',
    group: 'D',
    names: { kk: 'Болат және металл өнімдері', ru: 'Сталь и металлопродукция', en: 'Steel / Metal materials' },
  },
  {
    code: 'compressors_expanders_blowers',
    group: 'D',
    names: {
      kk: 'Компрессорлар, детандерлер, үрлегіштер және керек-жарақтар',
      ru: 'Компрессоры, детандеры, воздуходувки и комплектующие',
      en: 'Compressors / Expanders / Blowers and Accessories',
    },
  },
  {
    code: 'workshop_equipment_handtools',
    group: 'D',
    names: {
      kk: 'Цех жабдықтары және қол құралдары',
      ru: 'Цеховое оборудование и ручной инструмент',
      en: 'Workshop equipment and Handtools',
    },
  },
  {
    code: 'drivers_accessories',
    group: 'D',
    names: { kk: 'Жетектер және керек-жарақтар', ru: 'Приводы и комплектующие', en: 'Drivers and Accessories' },
  },
  {
    code: 'rubber_products',
    group: 'D',
    names: { kk: 'Резеңке-техникалық бұйымдар', ru: 'Резинотехнические изделия', en: 'Rubber products' },
  },
  {
    code: 'non_metal_bearings_seals',
    group: 'D',
    names: {
      kk: 'Металл емес мойынтіректер және тығыздағыштар',
      ru: 'Неметаллические подшипники и уплотнения',
      en: 'Non-metal Bearings & Seals',
    },
  },
  {
    code: 'drilling_wellhead_equipment',
    group: 'E',
    names: {
      kk: 'Бұрғылау және ұңғыма сағасы жабдықтары',
      ru: 'Буровое и устьевое оборудование',
      en: 'Drilling & Wellhead Equipment',
    },
  },
  {
    code: 'tanks_vessels_columns',
    group: 'E',
    names: {
      kk: 'Резервуарлар, ыдыстар және колонналар',
      ru: 'Резервуары, сосуды и колонны',
      en: 'Tanks / Vessels / Columns',
    },
  },
  {
    code: 'heaters_furnaces_boilers',
    group: 'E',
    names: {
      kk: 'Қыздырғыштар, пештер және қазандар',
      ru: 'Нагреватели, печи и котлы',
      en: 'Heaters / Furnaces / Boilers',
    },
  },
];

/** Файл справочника для loadReferenceFile: provisional, после значений прототипа (0–4) и до «Прочее» (900+). */
export const WORKBOOK_COMMODITY_TYPES: ReferenceFile = {
  dictionary: 'commodity_type',
  status: 'provisional',
  source:
    'Из книги аналитика, до утверждения перечня IMBC: столбец Commodity type под группой из столбца Commodity group книги производителей (MIG-09/10, MAN-23)',
  entries: WORKBOOK_TYPES.map((t, index) => ({
    code: t.code,
    parent: t.group,
    names: { ...t.names },
    customNameAllowed: false,
    sortOrder: 10 + index,
  })),
};

/** Написания вида, по которым он узнаётся: английское название и склеенные варианты. */
export function workbookTypeSpellings(code: string): string[] {
  const existing = EXISTING_WORKBOOK_TYPES.find((t) => t.code === code);
  if (existing) return [comparableTypeName(existing.en)];
  const t = WORKBOOK_TYPES.find((w) => w.code === code);
  return t ? [t.names.en, ...(t.aliases ?? [])].map(comparableTypeName) : [];
}

const byGroupAndName = new Map<string, string>();
for (const t of [...EXISTING_WORKBOOK_TYPES.map((e) => ({ ...e, names: { en: e.en } })), ...WORKBOOK_TYPES])
  for (const spelling of workbookTypeSpellings(t.code)) byGroupAndName.set(`${t.group}:${spelling}`, t.code);

/** Код вида книги по группе (F) и написанию (E); другое написание или другая группа — null, не угадывается. */
export function workbookTypeCode(group: GroupCode | null, typeText: string | null | undefined): string | null {
  const name = comparableTypeName(typeText);
  if (!group || !name) return null;
  return byGroupAndName.get(`${group}:${name}`) ?? null;
}
