/* eslint-disable no-restricted-syntax -- перенос `I18N.formatNumber/formatDate` прототипа по заданию: Intl нужен здесь напрямую (правило useFormat — про остальной код). */
// Форматирование портала — перенос `F.num`, `F.date`, `F.initials` из js/ui.js и
// `formatNumber`, `formatDate` из js/i18n.js прототипа.
import type { Locale } from "@imbc/contracts";

/** Региональные коды прототипа (`locales` в js/i18n.js). */
const LOCALES: Record<Locale, string> = { kk: "kk-KZ", ru: "ru-KZ", en: "en-GB" };

const KAZAKH_MONTHS = ["қаңтар", "ақпан", "наурыз", "сәуір", "мамыр", "маусым", "шілде", "тамыз", "қыркүйек", "қазан", "қараша", "желтоқсан"];
const KAZAKH_SHORT_MONTHS = ["қаң.", "ақп.", "наур.", "сәу.", "мам.", "маус.", "шіл.", "там.", "қыр.", "қаз.", "қар.", "желт."];
const KAZAKH_WEEKDAYS: Record<string, string> = {
  Sun: "жексенбі",
  Mon: "дүйсенбі",
  Tue: "сейсенбі",
  Wed: "сәрсенбі",
  Thu: "бейсенбі",
  Fri: "жұма",
  Sat: "сенбі",
};

/** Chromium заявляет казахский, но может отдавать заглушки месяцев — тогда названия берутся из таблиц выше. */
let nativeKazakh: boolean | undefined;
function hasNativeKazakh(): boolean {
  // Проверка отложена до первого казахского форматирования: при импорте модуль Intl не трогает.
  nativeKazakh ??=
    new Intl.DateTimeFormat(LOCALES.kk, { month: "long", timeZone: "UTC" }).format(new Date("2026-01-01")) === KAZAKH_MONTHS[0];
  return nativeKazakh;
}

/** `I18N.formatNumber`: число по языку интерфейса. */
export function formatNumber(value: number | bigint, locale: Locale, options?: Intl.NumberFormatOptions): string {
  const region = locale === "kk" && !hasNativeKazakh() ? LOCALES.ru : LOCALES[locale];
  return new Intl.NumberFormat(region, options).format(value);
}

/** `I18N.formatDate`: дата `ДД.ММ.ГГГГ` или по `options`; пустое значение — «—», нечитаемое — как есть. */
export function formatDate(value: string | number | Date | null | undefined, locale: Locale, options: Intl.DateTimeFormatOptions = {}): string {
  if (value == null || value === "") return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return String(value);
  const dateOnly = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const settings: Intl.DateTimeFormatOptions =
    options.dateStyle || options.timeStyle ? { ...options } : { year: "numeric", month: "2-digit", day: "2-digit", ...options };
  if (dateOnly && !settings.timeZone) settings.timeZone = "UTC";

  const formatter = new Intl.DateTimeFormat(LOCALES[locale], settings);
  if (settings.year && settings.month === "2-digit" && settings.day === "2-digit" && !settings.hour && !settings.weekday) {
    const parts = Object.fromEntries(formatter.formatToParts(date).map((part) => [part.type, part.value]));
    return [parts.day, parts.month, parts.year].join(".");
  }
  if (locale !== "kk" || hasNativeKazakh()) return formatter.format(date);

  const { month, dateStyle } = settings;
  const namedMonth = (month !== undefined && ["long", "short", "narrow"].includes(month)) || (dateStyle !== undefined && ["full", "long", "medium"].includes(dateStyle));
  if (!namedMonth && !settings.weekday) return new Intl.DateTimeFormat(LOCALES.ru, settings).format(date);

  const parts = formatter.formatToParts(date);
  const field = (type: string) => parts.find((part) => part.type === type)?.value;
  const monthIndex = Number(field("month")?.replace(/^M/u, "")) - 1;
  const weekday = KAZAKH_WEEKDAYS[field("weekday")?.slice(0, 3) ?? ""];
  const monthName =
    month === "narrow"
      ? KAZAKH_MONTHS[monthIndex]?.[0]
      : (month === "short" || dateStyle === "medium" ? KAZAKH_SHORT_MONTHS : KAZAKH_MONTHS)[monthIndex];
  const day = field("day");
  const year = field("year");
  const dateLabel = namedMonth
    ? [year && `${year} жылғы`, day, monthName].filter(Boolean).join(" ")
    : [day, field("month"), year].filter(Boolean).join(".");
  const timeIndex = parts.findIndex((part) => part.type === "hour");
  const timeLabel =
    timeIndex < 0
      ? ""
      : parts
          .slice(timeIndex)
          .filter((part) => part.type !== "weekday")
          .map((part) => part.value)
          .join("")
          .trim();
  return [dateLabel, weekday, timeLabel].filter(Boolean).join(", ");
}

/**
 * `F.date`: дата или подпись «Не указано». Подпись берётся из `portal.ui.notSpecified`
 * (ей место в вызывающем коде, где есть переводы), поэтому приходит аргументом.
 */
export function dateOrNotSpecified(value: string | number | Date | null | undefined, locale: Locale, notSpecified: string): string {
  return value ? formatDate(value, locale) : notSpecified;
}

/** `F.initials`: инициалы компании без кавычек и организационно-правовой формы (ТОО, АО, LLP…). */
export function initials(name: string | null | undefined): string {
  return String(name || "")
    .replace(/[«»"“”„‟]/g, " ")
    .replace(/(^|[\s,])(ТОО|АО|LLP|LLC|TOO)(?=$|[\s,])/gi, " ")
    .trim()
    .split(/[\s-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => [...word][0])
    .join("")
    .toUpperCase();
}

/** Инициалы человека — `UI.personInitials` из js/ui.js: первые буквы двух первых слов. */
export function personInitials(name: string | null | undefined): string {
  return String(name ?? "")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? "")
    .join("")
    .toLocaleUpperCase();
}
