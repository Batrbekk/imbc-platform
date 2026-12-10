import type { Locale } from "@imbc/contracts";
import labels from "./scope-labels.json";

// QA-08: the approved prototype's 48 scope labels (data.js / locales/operator.js).
// English import variants are exact, manually compared equivalents. Never infer a scope from
// the company, the row's position, or a partial match inside a more detailed project description.
const key = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();
const glossary = new Map<string,{names:typeof labels[number];originalLanguage: Locale}>();
for (const names of labels) {
  for (const language of ["ru","kk","en"] as const) glossary.set(key(names[language]),{names,originalLanguage:language});
  for (const alias of names.englishAliases ?? []) glossary.set(key(alias),{names,originalLanguage:"en"});
}

type Classified = {scopeDescription:string;commodityTypes?: ReadonlyArray<{names: Partial<Record<Locale,string|null>>}>};
export function projectScopeName({scopeDescription,commodityTypes}: Classified, locale:string): string {
  if (locale !== "ru" && locale !== "kk" && locale !== "en") return scopeDescription;
  const value = key(scopeDescription);
  // A named catalogue type has priority only when the original scope is precisely that type.
  const matching = (commodityTypes ?? []).filter(type => Object.values(type.names).some(name => name && key(name) === value));
  const localized = new Set(matching.map(type => type.names[locale]).filter(Boolean));
  if (localized.size === 1) return [...localized][0]!;
  if (matching.length) return scopeDescription;
  const label = glossary.get(value);
  return label && label.originalLanguage !== locale ? label.names[locale] : scopeDescription;
}
