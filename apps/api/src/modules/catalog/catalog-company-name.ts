import { isLegalFormCode, legalFormLabel, type LegalFormCode } from '@imbc/contracts';
export { catalogCompanyNames } from '@imbc/contracts';

/** Pull API and exports: the short form in Russian, the language of the Adata legal name (ТОО, АО, ИП). */
export const legalFormShortRu = (code: LegalFormCode | null | undefined) => legalFormLabel(code, 'ru');
/** A stored `catalog_visible.legal_form` value; an unknown code is not passed on. */
export const knownLegalForm = (value: unknown): LegalFormCode | null => (isLegalFormCode(value) ? value : null);
/** Company page and pull API fields (delta v1.4). */
export function legalFormFields(value: unknown): { legalForm: LegalFormCode | null; legalFormShort: string | null } {
  const legalForm = knownLegalForm(value);
  return { legalForm, legalFormShort: legalFormShortRu(legalForm) };
}
