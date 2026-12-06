// Показ контактов профиля (OPR-09, A-11, P1-№7). Исходные записи IMBC не меняются: здесь только то, как их
// выводит карточка. Старый импорт склеивал в `fullName` несколько человек и остатки разметки источника
// («phone:», «ext:133», «Mob.», «Email», «Madina, mob»); номера телефонов при этом ушли в отдельные записи
// с тем же склеенным именем. Проверенного соответствия «телефон — человек» нет, поэтому такие записи
// показываются одной карточкой: люди отдельно, телефоны отдельно, с пометкой, что они не привязаны к человеку.

export type ContactRecord = {
  fullName: string | null;
  position: string | null;
  role: string | null;
  email: string | null;
  phone: string | null;
};

export type ContactPerson = { name: string; role: string | null };

export type ContactCardModel = {
  key: string;
  people: ContactPerson[];
  emails: string[];
  phones: string[];
  primary: boolean;
  /** Несколько людей или телефонов из одной склеенной строки источника: связь телефона с человеком не известна. */
  merged: boolean;
};

// Служебные слова, с которых в старом импорте начинался хвост с каналами связи. Граница — не буква
// (`\b` в JavaScript не знает кириллицы).
const TAIL = /(?<!\p{L})(?:phone|tel|telephone|ext|mob|mobile|cell|e-?mail|fax|whatsapp|тел|телефон|моб|мобильный|сот|сотовый|факс|почта|эл\.?\s*почта|ұялы)(?!\p{L})\.?\s*:?/iu;
const EDGE = /^[\s,;:.·/\-–—]+|[\s,;:·/\-–—]+$/gu;

/** Имя без хвоста разметки источника и лишних запятых по краям: «Madina, mob» → «Madina». */
export function cleanContactText(value: string | null | undefined): string {
  let text = String(value ?? "").replace(/\s+/g, " ");
  const tail = TAIL.exec(text);
  if (tail) text = text.slice(0, tail.index);
  return text.replace(EDGE, "").trim();
}

/**
 * Люди из строки имени. Пустое поле между запятыми («Name1, Role1, , Name2, Role2») или «;» разделяют людей;
 * внутри одного человека первая часть — имя, остальное — должность, если у записи нет своей должности.
 */
export function contactPeople(fullName: string | null, ownRole: string | null): ContactPerson[] {
  const text = cleanContactText(fullName);
  if (!text) return [];
  const chunks = text
    .split(/\s*,\s*(?:,\s*)+|\s*;\s*|\n+/u)
    .map((chunk) => chunk.replace(EDGE, "").trim())
    .filter(Boolean);
  if (chunks.length < 2) {
    const [name, ...rest] = text.split(/\s*,\s*/u).filter(Boolean);
    const role = ownRole ?? (rest.length ? rest.join(", ") : null);
    return [{ name: ownRole ? text : (name ?? text), role }];
  }
  return chunks.map((chunk) => {
    const [name, ...rest] = chunk.split(/\s*,\s*/u).filter(Boolean);
    return { name: name ?? chunk, role: rest.length ? rest.join(", ") : null };
  });
}

const groupKey = (record: ContactRecord) =>
  [String(record.fullName ?? "").replace(/\s+/g, " ").trim().toLowerCase(), record.position ?? "", record.role ?? ""].join("\u0000");

/**
 * Карточки контактов: записи с одинаковым непустым именем и должностью, у которых в имени склеено несколько
 * людей, сводятся в одну карточку (строка источника не копируется в каждую). Порядок — порядок записей.
 */
export function contactCards(records: readonly ContactRecord[]): ContactCardModel[] {
  const cards: ContactCardModel[] = [];
  const byKey = new Map<string, ContactCardModel>();
  records.forEach((record, index) => {
    const people = contactPeople(record.fullName, joinRole(record));
    const email = record.email?.trim() || null;
    const phone = record.phone?.trim() || null;
    const key = groupKey(record);
    const existing = people.length > 1 && String(record.fullName ?? "").trim() ? byKey.get(key) : undefined;
    if (existing) {
      if (email && !existing.emails.includes(email)) existing.emails.push(email);
      if (phone && !existing.phones.includes(phone)) existing.phones.push(phone);
      existing.merged = true;
      return;
    }
    const card: ContactCardModel = {
      key: `contact-${index}`,
      people,
      emails: email ? [email] : [],
      phones: phone ? [phone] : [],
      primary: false,
      merged: people.length > 1,
    };
    if (people.length > 1) byKey.set(key, card);
    cards.push(card);
  });
  return cards;
}

function joinRole(record: ContactRecord): string | null {
  return [record.position, record.role].filter(Boolean).join(" · ") || null;
}
