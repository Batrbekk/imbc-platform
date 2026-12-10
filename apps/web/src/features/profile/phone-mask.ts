// QA-04: +7 belongs to the mask; stored and imported numbers are never rewritten on render.
export const PHONE_MASK_PLACEHOLDER = "+7 (___) ___-__-__";

export function formatNational(n: string): string {
  return "+7" + (n ? " (" + n.slice(0, 3) : "") + (n.length > 3 ? ") " + n.slice(3, 6) : "") +
    (n.length > 6 ? "-" + n.slice(6, 8) : "") + (n.length > 8 ? "-" + n.slice(8, 10) : "");
}

/** A whole number from paste/autofill. Never truncate an invalid paste into a different valid number. */
export function nationalDigits(input: string): string | null {
  const raw = input.trim();
  if (!/^\+?[\d\s().-]*$/.test(raw)) return null;
  const digits = raw.replace(/\D/g, "");
  if (raw.startsWith("+")) return /^7\d{0,10}$/.test(digits) ? digits.slice(1) : null;
  if (digits.startsWith("00")) return /^007\d{10}$/.test(digits) ? digits.slice(3) : null;
  if (digits.length === 11 && /^[78]/.test(digits)) return digits.slice(1);
  return digits.length <= 10 ? digits : null;
}
