import { entryDisplayName, type ProductReference } from "@imbc/contracts";

type Locale = "en" | "ru" | "kk";
type Names = ProductReference["names"];

/**
 * MAN-23: a commodity type is shown as its group code and its name in the interface language,
 * e.g. "D · Metal structures", instead of the internal type code.
 */
export function commodityTypeLabel(
  type: { code: string; names: Names; group?: { code: string } | null },
  locale: Locale,
  groupCode = type.group?.code ?? null,
) {
  const name = entryDisplayName(type.names, locale, type.code);
  return groupCode ? `${groupCode} · ${name}` : name;
}

/**
 * MAN-23: the server refuses a type outside the groups A–E with `reference_invalid`; for the type
 * field that means the type is not linked to a group, which the manufacturer cannot fix alone.
 */
export function commodityTypeErrors(errors: Record<string, string>, path: string) {
  return errors[path] === "reference_invalid" ? { ...errors, [path]: "commodity_type_ungrouped" } : errors;
}
