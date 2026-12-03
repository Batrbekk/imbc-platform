// Инициалы — перенос `F.initials` и `UI.personInitials` из js/ui.js. Даты и числа — в `use-portal-format.ts`.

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

/** Письменность буквы: инициалы аватара не смешивают кириллицу и латиницу. */
function script(letter: string): "cyrillic" | "latin" | "other" {
  return /\p{Script=Cyrillic}/u.test(letter) ? "cyrillic" : /\p{Script=Latin}/u.test(letter) ? "latin" : "other";
}

/**
 * Инициалы человека — `UI.personInitials` из js/ui.js: первые буквы двух первых слов ФИО («фамилия, имя»).
 * P2-10: вторая буква берётся из ближайшего слова той же письменности, что и первая: «Администратор IMBC» даёт «А»,
 * а не смешанное «АI», похожее на латинское «AI»; казахские буквы (Ә, Ұ, Қ…) — кириллица.
 */
export function personInitials(name: string | null | undefined): string {
  // Первая буква или цифра слова: «Производитель (демо)» даёт «ПД», а не «П(».
  const firsts = String(name ?? "")
    .trim()
    .split(/\s+/)
    .map((word) => word.match(/[\p{L}\p{N}]/u)?.[0] ?? "")
    .filter(Boolean);
  const [first] = firsts;
  if (!first) return "";
  const second = firsts.slice(1).find((letter) => script(letter) === script(first));
  return (first + (second ?? "")).toLocaleUpperCase();
}
