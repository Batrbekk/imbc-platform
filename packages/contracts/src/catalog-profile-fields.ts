import { COMMODITY_GROUPS, type CommodityGroup } from './enums.js';
import { splitCompanyName, type LegalFormCode } from './legal-form.js';
import { normalizeCompanyName } from './normalize.js';

/**
 * MAN-06: until source confirmation, use the registered organisation label used by the staff register.
 * Delta v1.4 (analyst, 01.12.2026): the displayed name is the Adata legal name without its legal form and outer
 * quotes; the short form is a separate column. The full legal name stays in the legal information and the PDF.
 */
export function catalogCompanyNames(
  bin: string, organization: string, legal: string | null | undefined, alternate: string | null | undefined,
  legalFormSource?: string | null,
): { nameRu: string; nameEn: string; legalForm: LegalFormCode | null; nameNormalized: string } {
  const known = (name: string | null | undefined) => {
    const value = name?.trim();
    return value && value !== bin ? value : undefined;
  };
  const fullRu = known(legal) ?? known(organization);
  const ru = fullRu ? splitCompanyName(fullRu, legalFormSource) : null;
  const legalForm = ru?.legalForm ?? null;
  const fullEn = known(alternate);
  // The supplied English name loses only the same form (`KazStroy LLP` → `KazStroy`); an unknown form stays.
  const en = fullEn && legalForm ? splitCompanyName(fullEn, legalForm) : null;
  const nameRu = ru?.name || bin;
  const nameEn = en?.name || fullEn || nameRu;
  // OPR-07: the search finds a company both by the short and by the full name.
  const nameNormalized = [...new Set([nameRu, nameEn, fullRu, fullEn].filter((n): n is string => !!n).map(normalizeCompanyName))]
    .filter(Boolean).join(' ');
  return { nameRu, nameEn, legalForm, nameNormalized };
}

/** The groups of the product types in this revision / visible projection, in source order. */
export function catalogCommodityGroups(types: readonly { group?: { code: string } | null }[]): CommodityGroup[] {
  const codes = types.map((type) => type.group?.code);
  return [...new Set(codes.filter((code): code is CommodityGroup => COMMODITY_GROUPS.some((group) => group === code)))];
}
