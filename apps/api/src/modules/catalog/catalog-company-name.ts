import { isLegalFormCode, legalFormLabel, normalizeCompanyName, splitCompanyName, type LegalFormCode } from '@imbc/contracts';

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

/** Pull API and exports: the short form in Russian, the language of the Adata legal name (ТОО, АО, ИП). */
export const legalFormShortRu = (code: LegalFormCode | null | undefined) => legalFormLabel(code, 'ru');
/** A stored `catalog_visible.legal_form` value; an unknown code is not passed on. */
export const knownLegalForm = (value: unknown): LegalFormCode | null => (isLegalFormCode(value) ? value : null);
/** Company page and pull API fields (delta v1.4). */
export function legalFormFields(value: unknown): { legalForm: LegalFormCode | null; legalFormShort: string | null } {
  const legalForm = knownLegalForm(value);
  return { legalForm, legalFormShort: legalFormShortRu(legalForm) };
}
