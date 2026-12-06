// Проверка и маска контактов — перенос из конца js/ui.js прототипа (formatPhone, isValidPhone, isValidEmail).

const phoneDigits = (value: string) => value.replace(/\D/g, "");

/** Маска телефона: `+7 (701) 123-45-67`; номера других стран — группами по три цифры после кода страны. */
export function formatPhone(value: string | null | undefined): string {
  const text = String(value ?? "");
  let digits = phoneDigits(text);
  const plus = text.trimStart().startsWith("+");
  if (!digits) return plus ? "+" : "";
  if (plus && !digits.startsWith("7")) {
    const prefixLength = /^[1]/.test(digits) ? 1 : /^(2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58])/.test(digits) ? 2 : 3;
    return "+" + [digits.slice(0, prefixLength), ...(digits.slice(prefixLength).match(/.{1,3}/g) || [])].join(" ");
  }
  if (plus || digits.startsWith("8") || (digits.startsWith("7") && digits.length === 11)) digits = digits.slice(1);
  let result = "+7";
  if (digits) result += " (" + digits.slice(0, 3);
  if (digits.length >= 3) result += ")";
  if (digits.length > 3) result += " " + digits.slice(3, 6);
  if (digits.length > 6) result += "-" + digits.slice(6, 8);
  if (digits.length > 8) result += "-" + digits.slice(8);
  return result;
}

/** Телефон обязан начинаться с «+»; для +7 — ровно 11 цифр, для остальных — 7–15. */
export function isValidPhone(value: string | null | undefined): boolean {
  const number = String(value || "").trim();
  if (!/^\+[\d ()-]+$/.test(number)) return false;
  const digits = phoneDigits(number);
  return digits.startsWith("7") ? digits.length === 11 : /^[1-9]\d{6,14}$/.test(digits);
}

/** E-mail только на латинице (LANG: см. `portal.ui.emailError`). */
export function isValidEmail(value: string | null | undefined): boolean {
  const address = String(value || "").trim();
  const [local, domain, extra] = address.split("@");
  if (extra !== undefined || !domain || !local || address.length > 254 || local.length > 64) return false;
  const atom = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+$/i;
  const labels = domain.split(".");
  return (
    local.split(".").every((part) => atom.test(part)) &&
    labels.length > 1 &&
    labels.every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part)) &&
    /^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/i.test(labels[labels.length - 1])
  );
}

/** SYS-06: пустое значение формы — `null`, пустая строка или только пробелы (сервер приводит их к `null`). */
export function isBlank(value: string | null | undefined): boolean {
  return !String(value ?? "").trim();
}

const FOCUSABLE_INSIDE = 'input:not([disabled]):not([type="hidden"]),textarea:not([disabled]),select:not([disabled]),button:not([disabled]),[tabindex]:not([tabindex="-1"])';

/**
 * SYS-06: фокус на первом ошибочном поле (`[aria-invalid="true"]`) внутри `scope`. Если отмечен контейнер
 * (группа переключателей), фокус получает отмеченный или первый доступный элемент внутри него.
 * Возвращает `true`, если фокус перенесён.
 */
export function focusFirstInvalid(scope: ParentNode | null | undefined): boolean {
  const invalid = scope?.querySelector<HTMLElement>('[aria-invalid="true"]');
  if (!invalid) return false;
  const target =
    invalid.matches(FOCUSABLE_INSIDE) || invalid.tabIndex >= 0
      ? invalid
      : (invalid.querySelector<HTMLElement>('[aria-checked="true"],[data-checked]') ??
        invalid.querySelector<HTMLElement>(FOCUSABLE_INSIDE));
  if (!target) return false;
  target.focus();
  target.scrollIntoView?.({ block: "nearest" });
  return document.activeElement === target;
}
