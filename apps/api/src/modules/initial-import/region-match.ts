/**
 * Сопоставление текста места со справочником `region` (MIG-09/10, MAN-11): регион площадки из столбца Region книги
 * аналитика или юридический адрес Adata → код области или города республиканского значения (KZ-XXX, временная
 * схема стенда до перечня IMBC). Только чистые функции без зависимостей: команда `import-enrich` и тесты.
 *
 * Правила, чтобы не выдумывать регион:
 * - область узнаётся только с признаком области рядом с названием: «Атырауская обл.», «область Абай»,
 *   «Қарағанды облысы», «Pavlodar region», или по сокращению ЗКО/ВКО/СКО/ЮКО (WKO/EKO/NKO);
 * - город — по признаку города («г.», «город», «қаласы», «city») или по голому названию, если рядом нет признака
 *   улицы, района или микрорайона: «ул. Атырау», «пр. Абая», «район Алматы» (район Астаны) городом не считаются;
 * - Нур-Султан — Астана; ЮКО — Туркестанская область; Семей, Талдыкорган, Жезказган — новые области 2022 года
 *   (Абай, Жетысу, Улытау), даже если в адресе осталась прежняя область;
 * - несколько разных регионов без такого правила — неоднозначно; ничего не найдено — неизвестно. Оба случая
 *   остаются без региона и считаются.
 */
export const REGION_CODES = [
  'KZ-ABA',
  'KZ-AKM',
  'KZ-AKT',
  'KZ-ALA',
  'KZ-ALM',
  'KZ-AST',
  'KZ-ATY',
  'KZ-KAR',
  'KZ-KUS',
  'KZ-KZY',
  'KZ-MAN',
  'KZ-PAV',
  'KZ-SEV',
  'KZ-SHY',
  'KZ-ULY',
  'KZ-VOS',
  'KZ-YUZ',
  'KZ-ZAP',
  'KZ-ZHA',
  'KZ-ZHT',
] as const;
export type RegionCode = (typeof REGION_CODES)[number];

export type RegionMatch =
  { state: 'matched'; code: RegionCode } | { state: 'ambiguous'; codes: RegionCode[] } | { state: 'unknown' };

/** Нижний регистр, ё → е, всё, кроме букв и цифр, — пробел. Казахские буквы сохраняются. */
export function normalizePlace(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * Основы названий областей (рус., каз., лат.). Совпадение — начало слова; после основы допускаются буквы окончания
 * («атырауская», «атырау облысы»). Двухсловные основы — через пробел.
 */
const OBLAST_STEMS: Record<Exclude<RegionCode, 'KZ-ALA' | 'KZ-AST' | 'KZ-SHY'>, string[]> = {
  'KZ-ABA': ['абай', 'абайск', 'abai', 'abay'],
  'KZ-AKM': ['акмолин', 'акмола', 'ақмола', 'akmola', 'aqmola'],
  'KZ-AKT': ['актюбин', 'актобе', 'ақтөбе', 'aktobe', 'aqtobe', 'aktyubinsk'],
  'KZ-ALM': ['алматин', 'алматы', 'almaty', 'almatin'],
  'KZ-ATY': ['атырау', 'atyrau'],
  'KZ-KAR': ['караганд', 'қарағанд', 'karaganda', 'karagandy', 'qaragandy'],
  'KZ-KUS': ['костанай', 'қостанай', 'kostanay', 'kostanai', 'qostanay'],
  'KZ-KZY': ['кызылорд', 'қызылорд', 'kyzylorda', 'qyzylorda'],
  'KZ-MAN': ['мангистау', 'мангыстау', 'маңғыстау', 'mangystau', 'mangistau', 'mangyshlak'],
  'KZ-PAV': ['павлодар', 'pavlodar'],
  'KZ-SEV': ['северо казахстан', 'солтүстік қазақстан', 'north kazakhstan'],
  'KZ-ULY': ['улытау', 'ұлытау', 'ulytau'],
  'KZ-VOS': ['восточно казахстан', 'шығыс қазақстан', 'east kazakhstan'],
  'KZ-YUZ': [
    'туркестан',
    'түркістан',
    'turkestan',
    'turkistan',
    'южно казахстан',
    'оңтүстік қазақстан',
    'south kazakhstan',
  ],
  'KZ-ZAP': ['западно казахстан', 'батыс қазақстан', 'west kazakhstan'],
  'KZ-ZHA': ['жамбыл', 'zhambyl', 'jambyl'],
  'KZ-ZHT': ['жетысу', 'жетісу', 'zhetysu', 'jetisu', 'zhetisu'],
};
/** Признак области после названия («… обл.», «… облысы», «… region») или перед ним («область Абай»). */
const OBLAST_AFTER = '(?:обл|область|области|облысы|облысының|region|oblast|obl|province)';
const OBLAST_BEFORE = '(?:обл|область|области|region of|oblast)';
const ABBREVIATIONS: Record<string, RegionCode> = {
  зко: 'KZ-ZAP',
  wko: 'KZ-ZAP',
  вко: 'KZ-VOS',
  eko: 'KZ-VOS',
  ско: 'KZ-SEV',
  nko: 'KZ-SEV',
  юко: 'KZ-YUZ',
};

/** Города республиканского значения и крупные города областей. Название — целиком, как слова. */
const CITIES: Record<RegionCode, string[]> = {
  'KZ-ALA': ['алматы', 'алма ата', 'almaty', 'alma ata'],
  'KZ-AST': ['астана', 'нур султан', 'нұр сұлтан', 'astana', 'nur sultan', 'nursultan'],
  'KZ-SHY': ['шымкент', 'чимкент', 'shymkent'],
  'KZ-ABA': ['семей', 'семипалатинск', 'semey', 'курчатов', 'аягоз'],
  'KZ-AKM': ['кокшетау', 'көкшетау', 'kokshetau', 'степногорск', 'stepnogorsk', 'щучинск', 'косшы', 'қосшы'],
  'KZ-AKT': ['актобе', 'ақтөбе', 'актюбинск', 'aktobe', 'хромтау', 'кандыагаш'],
  'KZ-ALM': [
    'конаев',
    'қонаев',
    'konaev',
    'капчагай',
    'қапшағай',
    'kapchagay',
    'талгар',
    'каскелен',
    'қаскелең',
    'есик',
    'есік',
  ],
  'KZ-ATY': ['атырау', 'atyrau', 'кульсары', 'құлсары', 'kulsary'],
  'KZ-KAR': [
    'караганда',
    'қарағанды',
    'karaganda',
    'karagandy',
    'темиртау',
    'теміртау',
    'temirtau',
    'балхаш',
    'балқаш',
    'balkhash',
    'сарань',
    'шахтинск',
  ],
  'KZ-KUS': ['костанай', 'қостанай', 'kostanay', 'рудный', 'rudny', 'лисаковск', 'аркалык'],
  'KZ-KZY': ['кызылорда', 'қызылорда', 'kyzylorda'],
  'KZ-MAN': ['актау', 'ақтау', 'aktau', 'жанаозен', 'жаңаөзен', 'zhanaozen'],
  'KZ-PAV': ['павлодар', 'pavlodar', 'экибастуз', 'екібастұз', 'ekibastuz'],
  'KZ-SEV': ['петропавловск', 'петропавл', 'petropavl', 'petropavlovsk'],
  'KZ-ULY': ['жезказган', 'жезқазған', 'zhezkazgan', 'сатпаев', 'сәтбаев', 'satpayev', 'satpaev', 'каражал'],
  'KZ-VOS': ['усть каменогорск', 'өскемен', 'оскемен', 'ust kamenogorsk', 'oskemen', 'риддер', 'ridder'],
  'KZ-YUZ': ['туркестан', 'түркістан', 'turkestan', 'turkistan', 'кентау', 'сарыагаш'],
  'KZ-ZAP': ['уральск', 'орал', 'oral', 'uralsk', 'аксай', 'aksay'],
  'KZ-ZHA': ['тараз', 'taraz'],
  'KZ-ZHT': ['талдыкорган', 'талдықорған', 'taldykorgan', 'текели', 'жаркент'],
};
/** Признак города перед названием или после него. */
const CITY_BEFORE = new Set(['г', 'гор', 'город', 'города', 'city']);
const CITY_AFTER = new Set(['қаласы', 'қ', 'city', 'г']);
/** Слово рядом с названием делает его улицей, районом или объектом, а не городом. */
const STREET_BEFORE = new Set([
  'ул',
  'улица',
  'улицы',
  'пр',
  'просп',
  'проспект',
  'пр т',
  'мкр',
  'микрорайон',
  'мкрн',
  'пер',
  'переулок',
  'бул',
  'бульвар',
  'ш',
  'шоссе',
  'тр',
  'трасса',
  'пл',
  'площадь',
  'жк',
  'тц',
  'бц',
  'ст',
  'станция',
  'район',
  'р н',
  'рн',
  'с',
  'село',
  'п',
  'пос',
  'поселок',
  'аул',
  'street',
  'st',
  'avenue',
  'ave',
  'district',
  'microdistrict',
]);
const STREET_AFTER = new Set([
  'көшесі',
  'көш',
  'даңғылы',
  'даңғ',
  'ауданы',
  'аудан',
  'шағын',
  'ықшам',
  'street',
  'st',
  'avenue',
  'ave',
  'district',
  'район',
  'р н',
  'рн',
  'ул',
  'улица',
  'проспект',
  'мкр',
]);
/** Области, выделенные из прежних (2018 и 2022): город новой области побеждает прежнее название области в адресе. */
const SUCCESSORS: Partial<Record<RegionCode, RegionCode[]>> = {
  'KZ-VOS': ['KZ-ABA'],
  'KZ-ALM': ['KZ-ZHT', 'KZ-ALA'],
  'KZ-KAR': ['KZ-ULY'],
  'KZ-YUZ': ['KZ-SHY'],
};

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function oblastMatches(text: string): { codes: Set<RegionCode>; rest: string } {
  const codes = new Set<RegionCode>();
  let rest = ` ${text} `;
  const entries = Object.entries(OBLAST_STEMS) as [RegionCode, string[]][];
  // «Карагандинская обл., Абайский р-н» first takes the adjective with its marker; only then «область Абай», and
  // there the name is the whole next word, so a district adjective after «обл.» is not a region.
  const patterns = [
    ...entries.flatMap(([code, stems]) =>
      stems.map((stem) => [code, new RegExp(` ${escapeRegExp(stem)}\\p{L}* ${OBLAST_AFTER}(?= )`, 'gu')] as const),
    ),
    ...entries.flatMap(([code, stems]) =>
      stems.map((stem) => [code, new RegExp(` ${OBLAST_BEFORE} ${escapeRegExp(stem)}(?= )`, 'gu')] as const),
    ),
  ];
  for (const [code, pattern] of patterns)
    if (pattern.test(rest)) {
      codes.add(code);
      // The oblast phrase is not read again as a city: «Алматы облысы» is not Almaty city.
      rest = rest.replace(pattern, ' ');
    }
  for (const [abbreviation, code] of Object.entries(ABBREVIATIONS)) {
    const pattern = new RegExp(` ${abbreviation}(?= )`, 'gu');
    if (pattern.test(rest)) {
      codes.add(code);
      rest = rest.replace(pattern, ' ');
    }
  }
  return { codes, rest: rest.trim().replace(/\s+/g, ' ') };
}

function cityMatches(text: string): { marked: Set<RegionCode>; bare: Set<RegionCode> } {
  const marked = new Set<RegionCode>();
  const bare = new Set<RegionCode>();
  const words = text ? text.split(' ') : [];
  for (const [code, names] of Object.entries(CITIES) as [RegionCode, string[]][])
    for (const name of names) {
      const parts = name.split(' ');
      for (let i = 0; i + parts.length <= words.length; i++) {
        if (parts.some((part, k) => words[i + k] !== part)) continue;
        const before = words[i - 1];
        const before2 = i >= 2 ? `${words[i - 2]} ${words[i - 1]}` : undefined;
        const after = words[i + parts.length];
        const after2 = after !== undefined ? `${after} ${words[i + parts.length + 1] ?? ''}`.trim() : undefined;
        if ((before && CITY_BEFORE.has(before)) || (after && CITY_AFTER.has(after))) marked.add(code);
        else if (
          !(before && STREET_BEFORE.has(before)) &&
          !(before2 && STREET_BEFORE.has(before2)) &&
          !(after && STREET_AFTER.has(after)) &&
          !(after2 && STREET_AFTER.has(after2))
        )
          bare.add(code);
      }
    }
  return { marked, bare };
}

const sorted = (codes: Iterable<RegionCode>) => [...new Set(codes)].sort();

/** Регион одного текста: область, город или ничего. Неоднозначный текст не угадывается. */
export function matchRegion(text: string | null | undefined): RegionMatch {
  const normalized = normalizePlace(text ?? '');
  if (!normalized) return { state: 'unknown' };
  const { codes: oblasts, rest } = oblastMatches(normalized);
  const { marked, bare } = cityMatches(rest);
  const cities = marked.size ? marked : bare;
  if (oblasts.size > 1) {
    // «ВКО … область Абай»: a predecessor and its successor, settled by a city of one of them.
    const [city] = cities;
    if (cities.size === 1 && oblasts.has(city!)) return { state: 'matched', code: city! };
    return { state: 'ambiguous', codes: sorted([...oblasts, ...cities]) };
  }
  if (oblasts.size === 1) {
    const [oblast] = oblasts as Set<RegionCode>;
    const others = [...cities].filter((c) => c !== oblast);
    if (!others.length) return { state: 'matched', code: oblast! };
    const successors = SUCCESSORS[oblast!] ?? [];
    if (others.length === 1 && successors.includes(others[0]!)) return { state: 'matched', code: others[0]! };
    return { state: 'ambiguous', codes: sorted([oblast!, ...others]) };
  }
  if (cities.size === 1) return { state: 'matched', code: [...cities][0]! };
  if (cities.size > 1) return { state: 'ambiguous', codes: sorted(cities) };
  return { state: 'unknown' };
}

export type RegionDecision =
  { state: 'matched'; code: RegionCode; source: 'workbook' } | { state: 'ambiguous' | 'unknown' };

/** ABAY-OP-02: classify the workbook Region column independently of legal registration.
 * Used only to report missing/ambiguous source values; even a match is not a confirmed production site. */
export function classifyWorkbookRegion(workbookValues: readonly (string | null)[]): RegionDecision {
  const matches = workbookValues.filter((v): v is string => !!v?.trim()).map(matchRegion);
  const found = new Set(matches.flatMap((m) => (m.state === 'matched' ? [m.code] : [])));
  if (found.size > 1 || matches.some((m) => m.state === 'ambiguous')) return { state: 'ambiguous' };
  if (found.size === 1) return { state: 'matched', code: [...found][0]!, source: 'workbook' };
  return { state: 'unknown' };
}

export type RegionSource = 'workbook' | 'adata';
export type HistoricalRegionDecision =
  { state: 'matched'; code: RegionCode; source: RegionSource } | { state: 'ambiguous' | 'unknown' };

/**
 * ABAY-OP-02: только реконструкция старого запуска для проверки происхождения. Не использовать для заполнения площадки.
 * Старое правило: сначала столбец Region всех её строк книги аналитика, затем юридический адрес Adata.
 * Строки книги, которые указывают разные регионы, — неоднозначность: адрес Adata решает её, только если называет один
 * из этих регионов. Пустой столбец во всех строках — переход к адресу Adata.
 */
export function historicalImportRegion(
  workbookValues: readonly (string | null)[],
  legalAddress: string | null,
): HistoricalRegionDecision {
  const values = workbookValues.filter((v): v is string => Boolean(v && v.trim()));
  const matches = values.map(matchRegion);
  const found = new Set(matches.flatMap((m) => (m.state === 'matched' ? [m.code] : [])));
  const unclear = matches.some((m) => m.state !== 'matched');
  const adata = matchRegion(legalAddress);
  if (found.size === 1 && !unclear) return { state: 'matched', code: [...found][0]!, source: 'workbook' };
  if (values.length) {
    // The analyst named a region the matcher cannot place for sure: Adata may confirm one of the candidates.
    const candidates = new Set([...found, ...matches.flatMap((m) => (m.state === 'ambiguous' ? m.codes : []))]);
    if (adata.state === 'matched' && candidates.has(adata.code))
      return { state: 'matched', code: adata.code, source: 'adata' };
    if (found.size > 1 || matches.some((m) => m.state === 'ambiguous')) return { state: 'ambiguous' };
    if (found.size === 1) return { state: 'matched', code: [...found][0]!, source: 'workbook' };
  }
  if (adata.state === 'matched') return { state: 'matched', code: adata.code, source: 'adata' };
  return { state: adata.state === 'ambiguous' ? 'ambiguous' : 'unknown' };
}

export const COMMODITY_GROUP_CODES = ['A', 'B', 'C', 'D', 'E'] as const;
export type GroupCode = (typeof COMMODITY_GROUP_CODES)[number];

/** Группа из столбца Commodity group: только буква A–E; «OUT OF», «N/A» и пусто — без группы. */
export function commodityGroupOf(value: string | null | undefined): GroupCode | null {
  const v = (value ?? '').trim().toUpperCase();
  return (COMMODITY_GROUP_CODES as readonly string[]).includes(v) ? (v as GroupCode) : null;
}

/** Название типа для сравнения с английским названием значения справочника: регистр, пробелы и знаки не важны. */
export const comparableTypeName = (value: string | null | undefined) => normalizePlace(value ?? '').replace(/ /g, '');
