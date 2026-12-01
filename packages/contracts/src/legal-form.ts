import { z } from 'zod';
import type { Locale } from './enums.js';

/**
 * Короткая организационно-правовая форма (ОПФ) компании (delta v1.4, решение аналитика 01.12.2026; MAN-06, OPR-06).
 *
 * Отображаемое название — название из Adata без формы собственности и без внешних кавычек; форма — отдельной колонкой.
 * Источник формы — ОПФ из юридических сведений (Adata, «Основная информация»); если ОПФ нет — префикс или суффикс самого
 * названия. Незнакомую форму не угадываем: форма пустая, название не меняется.
 *
 * Коды LLP, LLC, JSC совпадают с кодами справочника `legal_form` (reference-data/release/legal_form.json).
 */
export const LEGAL_FORM_CODES = [
  'LLP', 'JSC', 'IE', 'INDIVIDUAL', 'SCE', 'RSE', 'PC', 'FARM', 'NJSC', 'PA', 'INSTITUTION', 'PRIVATE_INSTITUTION',
  'BRANCH', 'LLC', 'LTD',
] as const;
export type LegalFormCode = (typeof LEGAL_FORM_CODES)[number];
/** Необязательное поле ответов: нет ключа — сервер прежней версии, `null` — форма не узнана. */
export const legalFormFieldSchema = z.enum(LEGAL_FORM_CODES).nullable().optional();

type LegalFormSpec = {
  /** Короткая запись на языке интерфейса. */
  short: Record<Locale, string>;
  /** Полные названия формы на трёх языках (и принятые варианты); сравниваются без учёта регистра. */
  full: readonly string[];
  /** Сокращения, которые узнаются в самом названии: заглавными (латиница и ANY_CASE — в любом регистре). */
  abbreviations: readonly string[];
  /** Сокращение, совпадающее с обычным словом: узнаётся в названии, только если за ним стоят кавычки («Ақ Жол»). */
  quotedOnly?: readonly string[];
};

const SPECS: Record<LegalFormCode, LegalFormSpec> = {
  LLP: {
    short: { ru: 'ТОО', kk: 'ЖШС', en: 'LLP' },
    full: ['Товарищество с ограниченной ответственностью', 'Жауапкершілігі шектеулі серіктестік', 'Limited liability partnership'],
    abbreviations: ['ТОО', 'ЖШС', 'LLP'],
  },
  JSC: {
    short: { ru: 'АО', kk: 'АҚ', en: 'JSC' },
    full: ['Акционерное общество', 'Акционерлік қоғам', 'Joint-stock company', 'Joint stock company'],
    abbreviations: ['АО', 'JSC'],
    quotedOnly: ['АҚ'],
  },
  IE: {
    short: { ru: 'ИП', kk: 'ЖК', en: 'IE' },
    full: ['Индивидуальный предприниматель', 'Жеке кәсіпкер', 'Individual entrepreneur'],
    abbreviations: ['ИП', 'ЖК'],
  },
  INDIVIDUAL: {
    short: { ru: 'ФЛ', kk: 'ЖТ', en: 'Individual' },
    full: ['Физическое лицо', 'Жеке тұлға'],
    abbreviations: ['ФЛ'],
  },
  SCE: {
    short: { ru: 'ГКП', kk: 'МКК', en: 'SCE' },
    full: [
      'Государственное коммунальное предприятие на праве хозяйственного ведения', 'Государственное коммунальное предприятие',
      'Шаруашылық жүргізу құқығындағы мемлекеттік коммуналдық кәсіпорын', 'Мемлекеттік коммуналдық кәсіпорын',
      'State communal enterprise', 'State municipal enterprise',
    ],
    abbreviations: ['ГКП на ПХВ', 'ГКП', 'МКК'],
  },
  RSE: {
    short: { ru: 'РГП', kk: 'РМК', en: 'RSE' },
    full: [
      'Республиканское государственное предприятие на праве хозяйственного ведения', 'Республиканское государственное предприятие',
      'Шаруашылық жүргізу құқығындағы республикалық мемлекеттік кәсіпорын', 'Республикалық мемлекеттік кәсіпорын',
      'Republican state enterprise',
    ],
    abbreviations: ['РГП на ПХВ', 'РГП', 'РМК'],
  },
  PC: {
    short: { ru: 'ПК', kk: 'ӨК', en: 'PC' },
    full: ['Производственный кооператив', 'Өндірістік кооператив', 'Production cooperative'],
    abbreviations: ['ПК', 'ӨК'],
  },
  FARM: {
    short: { ru: 'КХ', kk: 'ШҚ', en: 'Farm' },
    full: [
      'Крестьянское (фермерское) хозяйство', 'Крестьянское хозяйство', 'Фермерское хозяйство',
      'Шаруа (фермер) қожалығы', 'Шаруа қожалығы', 'Фермер қожалығы', 'Peasant farm',
    ],
    abbreviations: ['КФХ', 'КХ', 'ФХ', 'ШҚ'],
  },
  NJSC: {
    short: { ru: 'НАО', kk: 'КЕАҚ', en: 'NJSC' },
    full: ['Некоммерческое акционерное общество', 'Коммерциялық емес акционерлік қоғам', 'Non-profit joint-stock company'],
    abbreviations: ['НАО', 'КЕАҚ', 'NJSC'],
  },
  PA: {
    short: { ru: 'ОО', kk: 'ҚБ', en: 'PA' },
    full: ['Общественное объединение', 'Қоғамдық бірлестік', 'Public association'],
    abbreviations: ['ОО', 'ҚБ'],
  },
  INSTITUTION: {
    short: { ru: 'У', kk: 'Мекеме', en: 'Institution' },
    full: ['Учреждение', 'Мекеме', 'Institution'],
    abbreviations: [],
  },
  PRIVATE_INSTITUTION: {
    short: { ru: 'ЧУ', kk: 'ЖМ', en: 'PI' },
    full: ['Частное учреждение', 'Жеке мекеме', 'Private institution'],
    abbreviations: ['ЧУ'],
  },
  BRANCH: {
    short: { ru: 'Филиал', kk: 'Филиал', en: 'Branch' },
    full: ['Филиал', 'Branch'],
    abbreviations: [],
  },
  LLC: {
    short: { ru: 'ООО', kk: 'ЖШҚ', en: 'LLC' },
    full: ['Общество с ограниченной ответственностью', 'Жауапкершілігі шектеулі қоғам', 'Limited liability company'],
    abbreviations: ['ООО', 'ЖШҚ', 'LLC'],
  },
  // Иностранная форма — как есть на всех языках.
  LTD: { short: { ru: 'Ltd', kk: 'Ltd', en: 'Ltd' }, full: [], abbreviations: ['LTD'] },
};

/** У филиала после слова «Филиал» обычно стоит форма головной организации в родительном падеже. */
const BRANCH_PARENTS = ['товарищества с ограниченной ответственностью', 'акционерного общества', 'ТОО', 'АО'];

const QUOTES = '"«»“”„\'';
const fold = (value: string) => value.toLocaleLowerCase('ru').replaceAll('ё', 'е');
const space = (value: string) => value.normalize('NFC').replace(/\s+/g, ' ').trim();
const latin = (value: string) => /^[A-Za-z.]+$/.test(value);
/** Сокращения, которые не бывают обычным словом: узнаются в любом регистре («ип Иванов»). */
const ANY_CASE = new Set(['ИП', 'ТОО', 'ЖШС']);
const sameAbbreviation = (text: string, phrase: string) =>
  latin(phrase) || ANY_CASE.has(phrase) ? fold(text) === fold(phrase) : text === phrase;

export function isLegalFormCode(value: unknown): value is LegalFormCode {
  return typeof value === 'string' && (LEGAL_FORM_CODES as readonly string[]).includes(value);
}

/** Короткая форма на языке интерфейса: ТОО / ЖШС / LLP. */
export function legalFormLabel(code: LegalFormCode | null | undefined, locale: Locale): string | null {
  return code ? SPECS[code].short[locale] : null;
}

/** «КазСтрой · ТОО» для списков выбора компании. */
export function companyNameWithForm(name: string, code: LegalFormCode | null | undefined, locale: Locale): string {
  const form = legalFormLabel(code, locale);
  return form ? `${name} · ${form}` : name;
}

/**
 * ОПФ из юридических сведений → код. Принимает полное название на любом из трёх языков, запись справочника
 * («Товарищество с ограниченной ответственностью (ТОО)»), сокращение или код справочника (`LLP`).
 */
export function legalFormFromSource(source: string | null | undefined): LegalFormCode | null {
  const raw = space(source ?? '');
  if (!raw) return null;
  if (isLegalFormCode(raw)) return raw;
  const value = fold(raw.replace(/\s*\([^()]*\)\s*$/, '').replace(/[.,;]+$/, ''));
  for (const code of LEGAL_FORM_CODES) {
    const spec = SPECS[code];
    const names = [...spec.full, ...spec.abbreviations, ...(spec.quotedOnly ?? []), ...Object.values(spec.short)];
    if (names.some((name) => fold(name) === value)) return code;
  }
  return null;
}

function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++)
      current.push(Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    previous = current;
  }
  return previous[b.length]!;
}

/** Граница после формы: пробел, кавычка, запятая, тире или конец строки. */
const boundary = (rest: string) => rest === '' || /^[\s,"«“„'(\-–—]/.test(rest);

/**
 * Длина совпавшего в начале `text` фрагмента `phrase` или 0. Фраза из трёх и более слов допускает до двух опечаток
 * («ОГРАНИЧЕНОЙ», «ТОВАРИЩЕСТВА»): так длинную форму с опечаткой в Adata не спутать ни с чем.
 */
function prefixLength(text: string, phrase: string, kind: 'full' | 'abbreviation'): number {
  if (kind === 'abbreviation') {
    return sameAbbreviation(text.slice(0, phrase.length), phrase) && boundary(text.slice(phrase.length)) ? phrase.length : 0;
  }
  const lowered = fold(text), target = fold(phrase);
  if (lowered.startsWith(target) && boundary(text.slice(target.length))) return target.length;
  const words = target.split(' ').length;
  if (words < 3) return 0;
  const match = new RegExp(`^(?:[^\\s${QUOTES}]+\\s+){${words - 1}}[^\\s${QUOTES}]+`, 'u').exec(text);
  if (!match || !boundary(text.slice(match[0].length))) return 0;
  return distance(fold(match[0]), target) <= 2 ? match[0].length : 0;
}

/** Длина формы в конце `text` (сокращение после пробела или закрывающей кавычки: «"КазСтрой" LLP») или 0. */
function suffixLength(text: string, phrase: string): number {
  const dot = text.endsWith('.') ? 1 : 0;
  const end = text.slice(0, text.length - dot);
  if (end.length <= phrase.length) return 0;
  return sameAbbreviation(end.slice(-phrase.length), phrase) && /[\s,»”"']$/.test(end.slice(0, -phrase.length)) ? phrase.length + dot : 0;
}

function prefixes(code: LegalFormCode): { phrase: string; kind: 'full' | 'abbreviation' }[] {
  const spec = SPECS[code];
  const list: { phrase: string; kind: 'full' | 'abbreviation' }[] = [
    ...spec.full.map((phrase) => ({ phrase, kind: 'full' as const })),
    ...spec.abbreviations.map((phrase) => ({ phrase, kind: 'abbreviation' as const })),
  ];
  if (code === 'BRANCH')
    for (const parent of BRANCH_PARENTS) list.push({ phrase: `Филиал ${parent}`, kind: 'full' });
  return list.sort((a, b) => b.phrase.length - a.phrase.length);
}

/** Снимает одну пару внешних кавычек, если она охватывает всё название: «"КазСтрой"» → «КазСтрой», «"А" и "Б"» — нет. */
export function stripOuterQuotes(value: string): string {
  const text = value.trim();
  if (text.length < 3) return text;
  const open = text[0]!, close = text[text.length - 1]!;
  const inner = text.slice(1, -1);
  if (open === '«' && close === '»') {
    let depth = 0;
    for (const ch of inner) {
      if (ch === '«') depth++;
      if (ch === '»' && --depth < 0) return text;
    }
    return depth === 0 && inner.trim() ? inner.trim() : text;
  }
  const pairs: Record<string, string> = { '"': '"', '“': '”', '„': '“', "'": "'" };
  if (pairs[open] !== close) return text;
  return inner.includes(open) || inner.includes(close) || !inner.trim() ? text : inner.trim();
}

const trimEdges = (value: string) => value.replace(/^[\s,;:\-–—]+|[\s,;:\-–—]+$/g, '');

export type CompanyNameParts = {
  /** Название без формы и внешних кавычек; если отделить нечего — исходное название. */
  name: string;
  legalForm: LegalFormCode | null;
  /** Откуда форма: ОПФ юридических сведений или запись в самом названии. */
  source: 'legal_form' | 'name' | null;
};

/**
 * Делит название компании на короткое название и форму собственности.
 * - `legalFormSource` задан и узнан — форма из него; из названия снимается только запись этой же формы.
 * - `legalFormSource` задан, но не узнан — форма пустая, название не меняется (не угадываем).
 * - `legalFormSource` пуст — форма из префикса или суффикса названия.
 * Регистр не меняется.
 */
export function splitCompanyName(name: string | null | undefined, legalFormSource?: string | null): CompanyNameParts {
  const raw = space(name ?? '');
  const declared = space(legalFormSource ?? '');
  const known = declared ? legalFormFromSource(declared) : null;
  if (declared && !known) return { name: raw, legalForm: null, source: null };
  if (!raw) return { name: raw, legalForm: known, source: known ? 'legal_form' : null };
  const candidates = known ? [known] : LEGAL_FORM_CODES;

  let code: LegalFormCode | null = null, rest = raw, best = 0;
  for (const candidate of candidates) {
    for (const { phrase, kind } of prefixes(candidate)) {
      const length = prefixLength(raw, phrase, kind);
      if (length > best) { best = length; code = candidate; }
    }
    for (const phrase of SPECS[candidate].quotedOnly ?? [])
      if (raw.startsWith(phrase) && /^\s*[«"“„]/.test(raw.slice(phrase.length)) && phrase.length > best) {
        best = phrase.length; code = candidate;
      }
  }
  if (best) rest = raw.slice(best);
  // Суффикс: «"КазСтрой" LLP», «КазСтрой ТОО». У известной формы — только её сокращения.
  const suffixCodes = code ? [code] : candidates;
  for (const candidate of suffixCodes) {
    const found = SPECS[candidate].abbreviations.map((phrase) => suffixLength(trimEdges(rest), phrase)).find((n) => n > 0);
    if (found) {
      const cut = trimEdges(rest);
      rest = cut.slice(0, cut.length - found);
      code ??= candidate;
      break;
    }
  }
  const short = stripOuterQuotes(trimEdges(rest));
  const meaningful = /[\p{L}\p{N}]/u.test(short);
  const legalForm = known ?? code;
  return {
    name: meaningful ? short : raw,
    legalForm,
    source: known ? 'legal_form' : legalForm ? 'name' : null,
  };
}

/** Все записи формы для разбора вне TypeScript (порядок SQL-сортировки во внутреннем каталоге). */
export function legalFormPrefixPhrases(): string[] {
  return [...new Set(LEGAL_FORM_CODES.flatMap((code) => prefixes(code).map((p) => p.phrase)))].sort((a, b) => b.length - a.length);
}
