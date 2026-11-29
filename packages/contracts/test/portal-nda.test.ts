import { describe, expect, it } from 'vitest';
import { portalNdaDraftInput, portalNdaEditionTexts } from '../src/portal-nda.js';
const draft = {
  revision: 0,
  label: 'QA 1.2',
  texts: { ru: 'Изменённый текст', kk: '', en: '' },
  notes: '',
  requireReacceptance: true,
  validFrom: '2026-11-01',
  validUntil: null,
};
describe('ADM-10/FC-03: legal editor', () => {
  it('allows unfinished translations only on a draft; publication requires real nonblank text in all three languages', () => {
    expect(portalNdaDraftInput.parse(draft)).toEqual(draft);
    expect(portalNdaEditionTexts.safeParse(draft.texts).success).toBe(false);
    expect(portalNdaEditionTexts.safeParse({ ...draft.texts, kk: 'Мәтін', en: 'English terms' }).success).toBe(true);
    expect(portalNdaEditionTexts.safeParse({ ...draft.texts, kk: ' \t', en: 'English terms' }).success).toBe(false);
  });
  it('rejects a backwards legal interval and invalid calendar dates without changing the original legal copy', () => {
    expect(portalNdaDraftInput.safeParse({ ...draft, validUntil: '2026-10-31' }).success).toBe(false);
    expect(portalNdaDraftInput.safeParse({ ...draft, validFrom: '2026-02-30' }).success).toBe(false);
    const exact = '  Текст\n\nПараграф  ';
    expect(portalNdaDraftInput.parse({ ...draft, texts: { ...draft.texts, ru: exact } }).texts.ru).toBe(exact);
  });
});
