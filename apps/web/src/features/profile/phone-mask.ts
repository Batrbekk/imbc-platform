/**
 * P2-13, MAN-15: маска телефона Казахстана `+7 (___) ___-__-__` при вводе и вставке.
 *
 * Хранимый формат не меняется: контракт (`normalizeProfilePhone`, `@imbc/contracts`) убирает пробелы, скобки и
 * дефисы и сохраняет E.164 (`+77001234567`). Маска только помогает ввести номер:
 * - `8…` (внутренний префикс) и `7…` приводятся к `+7`; 10 цифр без кода при вставке считаются номером после `+7`;
 * - номер другой страны (`+` и код не 7, или `00…`) остаётся как введён — MAN-15 принимает любой код страны;
 * - скобка и дефис добавляются только вместе со следующей цифрой, поэтому стирание назад не «застревает».
 * Вид сохранённого номера в режиме чтения — `formatPhone` из `@/portal/ui/validate` (перенос из прототипа).
 * Функция идемпотентна: сохранённый `+77001234567` и уже размеченный номер дают одну и ту же маску.
 */
export const PHONE_MASK_PLACEHOLDER = "+7 (___) ___-__-__";

function isForeign(raw: string): boolean {
  return raw.startsWith("00") || (raw.startsWith("+") && raw.length > 1 && !/^\+[\s(]*7/.test(raw));
}

function formatNational(national: string): string {
  const n = national.slice(0, 10);
  let out = "+7";
  if (n.length) out += " (" + n.slice(0, 3);
  if (n.length > 3) out += ") " + n.slice(3, 6);
  if (n.length > 6) out += "-" + n.slice(6, 8);
  if (n.length > 8) out += "-" + n.slice(8, 10);
  return out;
}

/** Значение поля после ввода или вставки `input`. */
export function maskPhone(input: string): string {
  const raw = input.trim();
  if (!raw || raw === "+") return raw;
  if (isForeign(raw)) return input;
  const digits = raw.replace(/\D/g, "");
  if (!digits) return raw.startsWith("+") ? "+" : "";
  // Вставка 10 цифр без кода страны (`7001234567`) — номер после +7.
  if (!raw.startsWith("+") && digits.length === 10) return formatNational(digits);
  const national = digits[0] === "7" || digits[0] === "8" ? digits.slice(1) : digits;
  return formatNational(national);
}

/** QA-04: leave invalid pastes visible so the draft validator can reject them rather than save a truncated number. */
export function maskCompanyPhone(input: string): string {
  const raw = input.trim();
  const digits = raw.replace(/\D/g, "");
  if (!/^\+?[\d ().-]*$/.test(raw) || digits.length > 11 ||
      (digits.length === 11 && !/^[78]/.test(digits))) return input;
  return maskPhone(input);
}
