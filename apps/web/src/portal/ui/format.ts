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

/** Инициалы человека — `UI.personInitials` из js/ui.js: первые буквы двух первых слов. */
export function personInitials(name: string | null | undefined): string {
  return String(name ?? "")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    // Первая буква или цифра слова: «Производитель (демо)» даёт «ПД», а не «П(».
    .map((word) => word.match(/[\p{L}\p{N}]/u)?.[0] ?? "")
    .join("")
    .toLocaleUpperCase();
}
