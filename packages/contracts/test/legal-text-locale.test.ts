import { describe, expect, it } from 'vitest';
import { legalTextForLocale } from '../src/registration.js';

// P1-№5, B-01: the trilingual temporary NDA of the test stand is read in the reader's language only.
const kk = 'УАҚЫТША МӘТІН — ЗАҢДЫҚ ҚҰЖАТ ЕМЕС. Мәтінді IMBC ұсынады.';
const ru = 'ВРЕМЕННЫЙ ТЕКСТ — НЕ ЮРИДИЧЕСКИЙ ДОКУМЕНТ. Текст предоставит IMBC.';
const en = 'PLACEHOLDER — NOT A LEGAL TEXT. IMBC will provide the text.';
describe('legalTextForLocale', () => {
  it('keeps only the paragraph of the locale in the trilingual placeholder', () => {
    const body = [kk, ru, en].join('\n\n');
    expect(legalTextForLocale(body, 'ru')).toBe(ru);
    expect(legalTextForLocale(body, 'kk')).toBe(kk);
    expect(legalTextForLocale(body, 'en')).toBe(en);
  });
  it('keeps the paragraphs that follow a marker with their language', () => {
    const body = [kk, 'Қосымша.', ru, 'Дополнение.', en].join('\n\n');
    expect(legalTextForLocale(body, 'ru')).toBe(ru + '\n\nДополнение.');
  });
  it('never cuts a real legal text or a single-language placeholder', () => {
    const legal = 'Соглашение о неразглашении.\n\nPLACEHOLDER — внутри текста.';
    expect(legalTextForLocale(legal, 'en')).toBe(legal);
    expect(legalTextForLocale(ru + '\n\nВторой абзац.', 'en')).toBe(ru + '\n\nВторой абзац.');
  });
});
