import { useFormatter, useLocale } from "use-intl";

/** Часовой пояс всех дат интерфейса (DATA-08). */
export const TIME_ZONE = "Asia/Almaty";

/** Значение даты: момент, строка ISO или миллисекунды; `null` и `undefined` — даты нет. */
export type DateInput = Date | string | number | null | undefined;

/** Нет даты или она неверна: страница показывает прочерк вместо ошибки. */
export const NO_DATE = "—";

/** Даты и числа интерфейса. Все страницы форматируют только через `useFormat` (LANG-04). */
export interface AppFormat {
  /** Дата без времени: «15.10.2026» (kk), «15 окт. 2026 г.» (ru), «Oct 15, 2026» (en); неверная — «—». */
  date(value: DateInput): string;
  /** Дата цифрами, как `formatDate` прототипа: «15.10.2026» на kk, ru и en; «чистая» YYYY-MM-DD — тот же день; неверная — «—». */
  dateNumeric(value: DateInput): string;
  /** Время по часам Алматы в полях даты OP-06. */
  time(value: DateInput): string;
  /** Дата и время: «15.10.2026, 14:30» (kk, ru), «10/15/26, 2:30 PM» (en); неверная — «—». */
  dateTime(value: DateInput): string;
  /** Число: «1 234 567,5» (kk, ru), «1,234,567.5» (en). */
  number(value: number): string;
  /** Whole percentage of a fraction, including the locale’s space before the unit where applicable. */
  percent(fraction: number): string;
  /** Exact decimal from PostgreSQL numeric, without conversion to a floating-point number. */
  decimal(value: string | null | undefined): string;
}

/**
 * Даты и числа по языку интерфейса (LANG-04) в часовом поясе Алматы (DATA-08).
 *
 * Казахский форматируется здесь, без данных локали из ICU браузера: в Chrome их для kk нет,
 * и `Intl` с локалью kk отдаёт корневой шаблон («2026 M10 15», «1,234,567.5») при том, что
 * `supportedLocalesOf(['kk'])` отвечает `['kk']` (LANG-01, NFR-13). Правила — как у русского:
 * дата dd.MM.yyyy, время HH:mm, пробел между разрядами, запятая перед дробной частью.
 * Русский и английский — через use-intl. Неверная или отсутствующая дата на всех трёх языках —
 * «—»: `Intl` бросил бы RangeError, и страница ушла бы на экран ошибки.
 */
export function useFormat(): AppFormat {
  const locale = useLocale();
  const format = useFormatter();
  if (locale === "kk") return KAZAKH;
  return {
    date: (value) => withDate(value, (date) => format.dateTime(date, { dateStyle: "medium" })),
    dateNumeric,
    time: (value) => withDate(value, (date) => almatyFields(date).time),
    dateTime: (value) => withDate(value, (date) => format.dateTime(date, { dateStyle: "short", timeStyle: "short" })),
    number: (value) => format.number(value),
    percent: (fraction) => format.number(fraction, { style: "percent", maximumFractionDigits: 0 }),
    decimal: (value) => exactDecimal(value, locale),
  };
}

/** Форматирует верную дату; для отсутствующей или неверной — «—». */
function withDate(value: DateInput, render: (date: Date) => string): string {
  if (value === null || value === undefined) return NO_DATE;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? NO_DATE : render(date);
}

/**
 * Дата dd.MM.yyyy на любом языке (прототип: `formatDate(value)` без параметров собирает день, месяц и год
 * через точку). Момент — по часам Алматы; строка YYYY-MM-DD — календарный день без сдвига пояса.
 */
function dateNumeric(value: DateInput): string {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const day = new Date(`${value}T00:00:00Z`);
    if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value) return NO_DATE;
    const [year, month, date] = value.split("-");
    return `${date}.${month}.${year}`;
  }
  return withDate(value, (date) => almatyFields(date).date);
}

const DAY_MS = 86_400_000;
const almatyCalendar = new Intl.DateTimeFormat("en-US", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function almatyIsoDate(instant: number): string {
  const parts = almatyCalendar.formatToParts(instant);
  const year = parts.find(part => part.type === "year")?.value.padStart(4, "0");
  const month = parts.find(part => part.type === "month")?.value;
  const day = parts.find(part => part.type === "day")?.value;
  return `${year}-${month}-${day}`;
}

/** Use the next local midnight for a through date. A day can include a repeated local hour. */
export function almatyDateBoundary(date: string, end: boolean): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const utc = new Date(date + "T00:00:00Z");
  if (!Number.isFinite(utc.getTime()) || utc.toISOString().slice(0, 10) !== date) return date;
  const target = utc.getTime() + (end ? DAY_MS : 0);
  const localDate = new Date(target).toISOString().slice(0, 10);
  let low = target - DAY_MS, high = target + DAY_MS;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (almatyIsoDate(middle) < localDate) low = middle + 1;
    else high = middle;
  }
  if (!end) return new Date(low).toISOString();
  // ISO has milliseconds; add the final three digits for PostgreSQL's last microsecond.
  return new Date(low - 1).toISOString().replace(/Z$/, "999Z");
}

const pad = (value: number) => String(value).padStart(2, "0");

let almaty: Intl.DateTimeFormat | undefined;

/**
 * Поля даты по часам Алматы. `Intl` нужен только для правил часового пояса (база tz браузера):
 * локаль en-US есть в любом браузере, из её вывода берутся только числа по типам частей.
 */
function almatyFields(date: Date) {
  almaty ??= new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    numberingSystem: "latn",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  });
  const fields: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};
  for (const part of almaty.formatToParts(date)) {
    if (part.type !== "literal") fields[part.type] = Number(part.value);
  }
  return {
    date: `${pad(fields.day ?? 0)}.${pad(fields.month ?? 0)}.${fields.year}`,
    // Полночь — 00, а не 24 (h23).
    time: `${pad((fields.hour ?? 0) % 24)}:${pad(fields.minute ?? 0)}`,
  };
}

/** Неразрывный пробел (U+00A0) между разрядами, как в русской локали. */
const GROUP_SEPARATOR = "\u00a0";

/** Preserve every digit, including capacities above Number.MAX_SAFE_INTEGER. */
function exactDecimal(value: string | null | undefined, locale: string): string {
  if (value == null || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) return NO_DATE;
  const negative = value.startsWith("-");
  const [whole, fraction] = (negative ? value.slice(1) : value).split(".");
  const separator = locale === "en" ? "," : GROUP_SEPARATOR;
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, separator);
  const sign = negative && /[1-9]/.test(value) ? "-" : "";
  return `${sign}${grouped}${fraction === undefined ? "" : `${locale === "en" ? "." : ","}${fraction}`}`;
}

/** Число по правилам русской локали: до трёх знаков дроби, неразрывный пробел между разрядами. */
function kazakhNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  const [whole, fraction = ""] = Math.abs(value).toFixed(3).split(".");
  const digits = fraction.replace(/0+$/, "");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, GROUP_SEPARATOR);
  const sign = value < 0 && (whole !== "0" || digits) ? "-" : "";
  return `${sign}${grouped}${digits ? `,${digits}` : ""}`;
}

// The approved reference falls back to ru-KZ when Chromium lacks native Kazakh ICU data.
const kazakhPercentLocale =
  new Intl.DateTimeFormat("kk-KZ", { month: "long", timeZone: "UTC" }).format(new Date("2020-01-01T00:00:00Z")) === "қаңтар"
    ? "kk-KZ" : "ru-KZ";
const kazakhPercent = new Intl.NumberFormat(kazakhPercentLocale, { style: "percent", maximumFractionDigits: 0 });

const KAZAKH: AppFormat = {
  dateNumeric,
  time: (value) => withDate(value, (date) => almatyFields(date).time),
  date: (value) => withDate(value, (date) => almatyFields(date).date),
  dateTime: (value) =>
    withDate(value, (instant) => {
      const { date, time } = almatyFields(instant);
      return `${date}, ${time}`;
    }),
  number: kazakhNumber,
  percent: (fraction) => kazakhPercent.format(fraction),
  decimal: (value) => exactDecimal(value, "kk"),
};

const collators = new Map<string, (a: string, b: string) => number>();

/**
 * Сравнение подписей для сортировки списков (`F.sortedOptions` прототипа): числа как числа, регистр и
 * диакритика не учитываются. Сборщик строится один раз на язык: `localeCompare` с языком и параметрами
 * создавал бы его заново на каждое сравнение. Для kk набор данных ICU в браузере может отсутствовать
 * (см. `useFormat`), тогда порядок — корневой, как и у `Intl.Collator` прототипа.
 */
export function compareLabels(locale: string): (a: string, b: string) => number {
  let compare = collators.get(locale);
  if (!compare) {
    const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
    compare = (a, b) => collator.compare(a, b);
    collators.set(locale, compare);
  }
  return compare;
}
