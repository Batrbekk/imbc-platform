/** Подсказки для полей email и tel — `UI.contactPlaceholder` прототипа (js/ui.js); от языка не зависят. */
const PLACEHOLDERS: Record<string, string> = { tel: "+7 (700) 000-00-00", email: "name@company.kz" };

export const contactPlaceholder = (type: string): string | undefined => PLACEHOLDERS[type];
