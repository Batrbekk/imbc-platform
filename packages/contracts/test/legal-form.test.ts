import { describe, expect, it } from 'vitest';
import {
  companyNameWithForm,
  legalFormFromSource,
  legalFormLabel,
  splitCompanyName,
  stripOuterQuotes,
} from '../src/legal-form.js';

// Synthetic names only (delta v1.4, MAN-06, OPR-06): no register or Adata values.
describe('legal form source (Adata ОПФ)', () => {
  it('maps full names in three languages, dictionary entries, abbreviations and codes', () => {
    expect(legalFormFromSource('Товарищество с ограниченной ответственностью')).toBe('LLP');
    expect(legalFormFromSource('ТОВАРИЩЕСТВО  С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ')).toBe('LLP');
    expect(legalFormFromSource('Жауапкершілігі шектеулі серіктестік')).toBe('LLP');
    expect(legalFormFromSource('Товарищество с ограниченной ответственностью (ТОО)')).toBe('LLP');
    expect(legalFormFromSource('LLP')).toBe('LLP');
    expect(legalFormFromSource('Акционерное общество')).toBe('JSC');
    expect(legalFormFromSource('Некоммерческое акционерное общество')).toBe('NJSC');
    expect(legalFormFromSource('Общественное объединение')).toBe('PA');
    expect(legalFormFromSource('Учреждение')).toBe('INSTITUTION');
    expect(legalFormFromSource('Частное учреждение')).toBe('PRIVATE_INSTITUTION');
    expect(legalFormFromSource('Производственный кооператив')).toBe('PC');
    expect(legalFormFromSource('Крестьянское (фермерское) хозяйство')).toBe('FARM');
    expect(legalFormFromSource('Государственное коммунальное предприятие на праве хозяйственного ведения')).toBe('SCE');
    expect(legalFormFromSource('Республиканское государственное предприятие')).toBe('RSE');
    expect(legalFormFromSource('Индивидуальный предприниматель')).toBe('IE');
    expect(legalFormFromSource('Физическое лицо')).toBe('INDIVIDUAL');
    expect(legalFormFromSource('Филиал')).toBe('BRANCH');
  });
  it('does not guess an unknown form', () => {
    expect(legalFormFromSource('Частная компания')).toBeNull();
    expect(legalFormFromSource('Коммандитное товарищество')).toBeNull();
    expect(legalFormFromSource('')).toBeNull();
    expect(legalFormFromSource(null)).toBeNull();
  });
});

describe('short company name', () => {
  it('drops the declared full form and the outer quotes', () => {
    expect(splitCompanyName('ТОВАРИЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ «КазСтрой»', 'Товарищество с ограниченной ответственностью'))
      .toEqual({ name: 'КазСтрой', legalForm: 'LLP', source: 'legal_form' });
    expect(splitCompanyName('ТОВАРИЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ "СИНТЕТИКА ПЛЮС"', 'Товарищество с ограниченной ответственностью').name)
      .toBe('СИНТЕТИКА ПЛЮС');
    expect(splitCompanyName('АКЦИОНЕРНОЕ ОБЩЕСТВО "ТЕСТ ЗАВОД"', 'Акционерное общество')).toEqual({ name: 'ТЕСТ ЗАВОД', legalForm: 'JSC', source: 'legal_form' });
    expect(splitCompanyName('ОБЩЕСТВЕННОЕ ОБЪЕДИНЕНИЕ "ПРИМЕР"', 'Общественное объединение').legalForm).toBe('PA');
    expect(splitCompanyName('УЧРЕЖДЕНИЕ "ОБРАЗЕЦ"', 'Учреждение')).toEqual({ name: 'ОБРАЗЕЦ', legalForm: 'INSTITUTION', source: 'legal_form' });
  });
  it('keeps the case and the inner quotes', () => {
    expect(splitCompanyName('Товарищество с ограниченной ответственностью «Альфа «Бета»»', 'LLP').name).toBe('Альфа «Бета»');
    expect(splitCompanyName('ТОВАРИЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ "АЛЬФА" АСТАНА', 'LLP').name).toBe('"АЛЬФА" АСТАНА');
    expect(splitCompanyName('ТОВАРИЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ "А" "Б"', 'LLP').name).toBe('"А" "Б"');
    expect(splitCompanyName('ТОВАРИЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ АЛЬФА-СЕРВИС', 'LLP').name).toBe('АЛЬФА-СЕРВИС');
  });
  it('tolerates a one-letter typo in a long declared form, not a missing word', () => {
    expect(splitCompanyName('ТОВАРИЩЕСТВО С ОГРАНИЧЕНОЙ ОТВЕТСТВЕННОСТЬЮ "АЛЬФА"', 'LLP').name).toBe('АЛЬФА');
    expect(splitCompanyName('ТОВАРИЩЕСТВА С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ "АЛЬФА"', 'LLP').name).toBe('АЛЬФА');
    expect(splitCompanyName('ТОВАРИЩЕСТВО С ОГРАНИЧЕННОЙ АЛЬФА', 'LLP')).toEqual({ name: 'ТОВАРИЩЕСТВО С ОГРАНИЧЕННОЙ АЛЬФА', legalForm: 'LLP', source: 'legal_form' });
  });
  it('drops a short form or a duplicate trailing form of the same kind', () => {
    expect(splitCompanyName('ТОО АЛЬФА ОБЩЕСТВО', 'LLP').name).toBe('АЛЬФА ОБЩЕСТВО');
    expect(splitCompanyName('ТОВАРИЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ «АЛЬФА» LLP', 'LLP').name).toBe('АЛЬФА');
  });
  it('reads the form from the name when Adata has no ОПФ', () => {
    expect(splitCompanyName('ТОО «Альфа»')).toEqual({ name: 'Альфа', legalForm: 'LLP', source: 'name' });
    expect(splitCompanyName('Товарищество с ограниченной ответственностью "Альфа"', '')).toEqual({ name: 'Альфа', legalForm: 'LLP', source: 'name' });
    expect(splitCompanyName('ИП Тестов Т.Т.')).toEqual({ name: 'Тестов Т.Т.', legalForm: 'IE', source: 'name' });
    expect(splitCompanyName('ип Тестов')).toEqual({ name: 'Тестов', legalForm: 'IE', source: 'name' });
    expect(splitCompanyName('ИП "ОБРАЗЕЦ"').name).toBe('ОБРАЗЕЦ');
    expect(splitCompanyName('Alfa Systems LLP')).toEqual({ name: 'Alfa Systems', legalForm: 'LLP', source: 'name' });
    expect(splitCompanyName('Alfa Ltd.')).toEqual({ name: 'Alfa', legalForm: 'LTD', source: 'name' });
    expect(splitCompanyName('Альфа ТОО')).toEqual({ name: 'Альфа', legalForm: 'LLP', source: 'name' });
    expect(splitCompanyName('АҚ «Альфа»')).toEqual({ name: 'Альфа', legalForm: 'JSC', source: 'name' });
    expect(splitCompanyName('ЖШС «Альфа»').legalForm).toBe('LLP');
    expect(splitCompanyName('КХ "Нива"').legalForm).toBe('FARM');
    expect(splitCompanyName('ГКП на ПХВ "Тест"')).toEqual({ name: 'Тест', legalForm: 'SCE', source: 'name' });
  });
  it('reads a branch with its parent form', () => {
    expect(splitCompanyName('ФИЛИАЛ ТОВАРИЩЕСТВА С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ "АЛЬФА" В ГОРОДЕ БЕТА'))
      .toEqual({ name: '"АЛЬФА" В ГОРОДЕ БЕТА', legalForm: 'BRANCH', source: 'name' });
    expect(splitCompanyName('ФИЛИАЛ "АЛЬФА"')).toEqual({ name: 'АЛЬФА', legalForm: 'BRANCH', source: 'name' });
  });
  it('leaves an unknown or ambiguous form alone', () => {
    expect(splitCompanyName('Ақ Бұлақ')).toEqual({ name: 'Ақ Бұлақ', legalForm: null, source: null });
    expect(splitCompanyName('АҚ ЖОЛ')).toEqual({ name: 'АҚ ЖОЛ', legalForm: null, source: null });
    expect(splitCompanyName('Тоостан')).toEqual({ name: 'Тоостан', legalForm: null, source: null });
    expect(splitCompanyName('Альфа Бета')).toEqual({ name: 'Альфа Бета', legalForm: null, source: null });
    expect(splitCompanyName('ЧАСТНАЯ КОМПАНИЯ АЛЬФА LTD.', 'Частная компания')).toEqual({ name: 'ЧАСТНАЯ КОМПАНИЯ АЛЬФА LTD.', legalForm: null, source: null });
    // Only the declared form is removed: a different one stays in the name.
    expect(splitCompanyName('АО «Альфа»', 'LLP')).toEqual({ name: 'АО «Альфа»', legalForm: 'LLP', source: 'legal_form' });
  });
  it('keeps the original name when nothing remains', () => {
    expect(splitCompanyName('ТОО', 'LLP')).toEqual({ name: 'ТОО', legalForm: 'LLP', source: 'legal_form' });
    expect(splitCompanyName('ТОО ""', null).name).toBe('ТОО ""');
    expect(splitCompanyName(null, 'LLP')).toEqual({ name: '', legalForm: 'LLP', source: 'legal_form' });
  });
});

describe('labels', () => {
  it('shows the short form in each language', () => {
    expect([legalFormLabel('LLP', 'ru'), legalFormLabel('LLP', 'kk'), legalFormLabel('LLP', 'en')]).toEqual(['ТОО', 'ЖШС', 'LLP']);
    expect([legalFormLabel('JSC', 'ru'), legalFormLabel('JSC', 'kk'), legalFormLabel('JSC', 'en')]).toEqual(['АО', 'АҚ', 'JSC']);
    expect(legalFormLabel(null, 'ru')).toBeNull();
    expect(companyNameWithForm('КазСтрой', 'LLP', 'ru')).toBe('КазСтрой · ТОО');
    expect(companyNameWithForm('КазСтрой', null, 'ru')).toBe('КазСтрой');
  });
  it('strips only one enclosing pair of quotes', () => {
    expect(stripOuterQuotes('"Альфа"')).toBe('Альфа');
    expect(stripOuterQuotes('«Альфа» и «Бета»')).toBe('«Альфа» и «Бета»');
    expect(stripOuterQuotes('“Альфа”')).toBe('Альфа');
    expect(stripOuterQuotes('Альфа')).toBe('Альфа');
  });
});
