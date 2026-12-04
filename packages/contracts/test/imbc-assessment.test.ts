import { describe, expect, it } from 'vitest';
import { catalogFilterSchema } from '../src/catalog.js';
import { ROLES } from '../src/enums.js';
import {
  IMBC_ASSESSMENT_BAND_KEYS,
  IMBC_ASSESSMENT_BOUNDARY,
  imbcAssessmentBand,
  imbcAssessmentPercentSchema,
} from '../src/imbc-assessment.js';
import { can } from '../src/policy.js';
import { smePlannedSurveyInputSchema } from '../src/sme-survey-field.js';

// «Оценка IMBC» (просьба IMBC 03.12.2026, B12; решение команды 05.12.2026).
describe('«Оценка IMBC»: значение, диапазоны, права', () => {
  it('целое или с одной десятой, от 0 до 100', () => {
    for (const ok of [0, 12, 12.3, 99.9, 100]) expect(imbcAssessmentPercentSchema.parse(ok)).toBe(ok);
    for (const bad of [-0.1, 100.1, 12.34, Number.NaN, '50']) expect(imbcAssessmentPercentSchema.safeParse(bad).success).toBe(false);
  });

  it('пять диапазонов; граница по умолчанию — к верхнему диапазону, 100 — в последнем', () => {
    expect(IMBC_ASSESSMENT_BAND_KEYS).toEqual(['0-20', '20-40', '40-60', '60-80', '80-100']);
    expect(IMBC_ASSESSMENT_BOUNDARY).toBe('lower');
    expect([0, 19.9, 20, 59.9, 60, 80, 100].map((v) => imbcAssessmentBand(v))).toEqual(['0-20', '0-20', '20-40', '40-60', '60-80', '80-100', '80-100']);
  });

  it('оценка в записи обследования необязательна; прежний запрос без неё проходит', () => {
    const visit = {
      site: { siteId: '00000000-0000-4000-8000-000000000001', revisionId: '00000000-0000-4000-8000-000000000002' },
      visitStartedOn: '2025-01-01',
      visitEndedOn: null,
      result: 'no',
      expiresOn: null,
      comment: null,
      reportFileId: null,
    };
    expect(smePlannedSurveyInputSchema.parse(visit)).not.toHaveProperty('assessmentPercent');
    expect(smePlannedSurveyInputSchema.parse({ ...visit, assessmentPercent: 87.5 }).assessmentPercent).toBe(87.5);
    expect(smePlannedSurveyInputSchema.safeParse({ ...visit, assessmentPercent: 87.55 }).success).toBe(false);
  });

  it('отбор по диапазону в адресе каталога и «Обзора»', () => {
    expect(catalogFilterSchema.parse({ assessment: '20-40,80-100' }).assessment).toEqual(['20-40', '80-100']);
    expect(catalogFilterSchema.safeParse({ assessment: '10-30' }).success).toBe(false);
  });

  it('пишет только SME; процент и отбор — SME, ГД, Администратор IMBC; Оператор, Наблюдатель, производитель — нет', () => {
    for (const role of ROLES) {
      expect(can(role, 'imbc_assessment.write'), role).toBe(role === 'expert' ? 'all' : null);
      for (const action of ['imbc_assessment.read', 'imbc_assessment.filter'] as const)
        expect(can(role, action), role + ' ' + action).toBe(['expert', 'director', 'administrator'].includes(role) ? 'all' : null);
    }
  });
});
