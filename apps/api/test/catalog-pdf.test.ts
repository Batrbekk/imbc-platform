// OPR-13: PDF-профиль компании — вёрстка прототипа (шапка, порядок и названия разделов, подвал) и состав по роли.
import { catalogObserverCompanySchema, catalogPublicCompanySchema, type CatalogPublicCompany } from '@imbc/contracts';
import { describe, expect, it } from 'vitest';
import { catalogCompanyPdf, catalogPdfSections, pdfDate } from '../src/modules/catalog/catalog-pdf.js';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const names = (en: string, ru: string | null = null) => ({ kk: null, ru, en });
const file = (n: number, over: Record<string, unknown> = {}) => ({
  fileId: uuid(100 + n), versionId: uuid(200 + n), versionNumber: n, originalName: `file-${n}.pdf`,
  byteSize: 2048, mediaType: 'application/pdf', contentAvailable: true, canDownload: true, ...over,
});
const line = (id: string, over: Record<string, unknown> = {}) => ({
  identityId: id, source: 'manual', nameEn: null, nameRu: null, commodityTypeId: null, tnVedCode: null, tnVedEntryId: null,
  kpved: [], capacityQuantity: null, capacityUnitId: null, capacityText: null, inCountryValueShare: null, enstruCode: null,
  enstruName: null, unifiedRegisterRegistrationNumber: null, unifiedRegisterActive: null, unifiedRegisterIncludedOn: null,
  productionSiteIdentityId: null, note: null, certificateIdentityIds: [], ...over,
});
const TYPE = { id: uuid(80), code: 'valves', names: names('Valves', 'Задвижки'), retired: false,
  group: { id: uuid(81), code: 'A', names: names('Group A', 'Группа A'), retired: false } };
const REGION = uuid(40), SITE = uuid(70), A = uuid(60);
const sections = () => ({
  main_information: {
    legalInformation: { legalName: 'ТОО «Синтетик»', alternativeName: 'Synthetic LLP', legalForm: 'ТОО', directorFullName: 'Руководитель Синтетический',
      stateRegisteredOn: '2015-05-06', legalAddress: 'ул. Тестовая, 1', founders: ['Учредитель'], oked: [{ code: '25.11', name: 'Металлоконструкции' }] },
    website: 'https://synthetic.example.org', companyPhone: '+7 700 000 00 01', contactEmail: 'info@synthetic.local',
    registry: { registered: true, firstInclusionOn: '2024-01-02' },
    regions: [{ id: REGION, code: 'KZ-ATY', names: names('Atyrau Region', 'Атырауская область') }],
    sites: [{ identityId: SITE, address: 'Заводская, 5', city: 'Атырау', regionId: REGION, regionCode: 'KZ-ATY' }],
  },
  contacts: { contacts: [{ fullName: 'Контакт Обычный', position: 'Менеджер', email: 'contact@synthetic.local', phone: '+7 701 000 00 02', roleId: null, role: null }] },
  personnel: { managersCount: 3, engineersCount: 20, productionWorkersCount: 100, nonresidentCount: 4, totalHeadcount: 123,
    organisationCharts: [file(1, { originalName: 'chart.pdf' })], cvs: [] },
  products: { lines: [line(A, { nameRu: 'Задвижка Альфа', nameEn: 'Alpha valve', commodityTypeId: TYPE.id, tnVedCode: '8481800000' })],
    selectedReferences: { commodityTypes: [TYPE], tnVed: [], kpved: [], units: [] }, extract: null },
  production: { areaSqm: '1234.5', workshopCount: 4, utilisationPercent: '77', processes: [], photos: [], equipment: [] },
  certificates: { certificates: [{ identityId: uuid(31), group: 'company', certificateType: null, customTypeName: 'ISO 9001', notHeld: false,
    number: 'C-1', issuingBody: 'Орган сертификации', issuedOn: '2025-01-02', expiresOn: '2027-11-12', verified: true, validity: 'valid',
    file: file(8, { originalName: 'iso.pdf' }) }] },
  documents: { documents: [] },
});
const base = () => ({
  profileId: uuid(1), bin: '900000000001', nameEn: 'Synthetic Works', nameRu: 'Синтетик Воркс', region: 'KZ-ATY', commodityGroups: ['A'],
  tnvedCodes: ['8481800000'], mainTnved: '8481800000', headcountTotal: 123, certificates: [], siteSurveyed: true, tier: 'tier_2',
  unifiedRegister: true, worksWithCount: 2, updateStatus: 'active', pendingChanges: false, verifiedAt: '2026-11-11T20:00:00Z',
  companyPhone: '+7 700 000 00 01', companyEmail: 'info@synthetic.local',
  focalPoint: { fullName: 'Главный Контакт', position: 'Коммерческий директор', email: 'focal@synthetic.local', phone: '+7 702 000 00 00' },
  diligence: { checkedOn: '2026-10-01', enhancedDone: true }, siteSurvey: null,
  tier3Products: [{ productLineIdentityId: A, nameEn: 'Alpha valve', nameRu: 'Задвижка Альфа' }],
  contractVersion: 2, view: 'public', legalName: 'ТОО «Синтетик»', suppliedNameEn: 'Synthetic LLP',
  profileRegisteredAt: '2026-11-01T00:00:00.000Z', regions: ['KZ-ATY'], verifiedSections: sections(),
});
const operator = (): CatalogPublicCompany => catalogPublicCompanySchema.parse(base());
const observer = (): CatalogPublicCompany => {
  const { focalPoint: _focal, tier3Products: _tier3, ...rest } = base();
  return catalogObserverCompanySchema.parse(rest) as CatalogPublicCompany;
};

async function pdfText(bytes: Buffer) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false });
  const pdf = await task.promise;
  const pages: string[] = [];
  try {
    for (let n = 1; n <= pdf.numPages; n++) {
      const content = await (await pdf.getPage(n)).getTextContent();
      pages.push(content.items.flatMap((i) => ('str' in i ? [i.str] : [])).join(' ').replace(/\s+/g, ' '));
    }
  } finally { await task.destroy(); }
  return pages;
}

describe('PDF-профиль компании по макету (OPR-13)', () => {
  it('разделы и их порядок — как в прототипе: сведения, производство, продукция, документы, контакты', () => {
    expect(catalogPdfSections(operator(), 'ru').map((s) => s.label)).toEqual(['general', 'production', 'products', 'documents', 'contacts']);
  });

  it('шапка «IMBC · Профиль производителя», дата формирования и подвал «Страница N из M» на каждой странице', async () => {
    const pages = await pdfText(await catalogCompanyPdf(operator(), 'ru', new Date('2026-11-30T10:00:00Z')));
    const all = pages.join(' ');
    for (const [n, page] of pages.entries()) {
      expect(page).toContain('IMBC');
      expect(page).toContain('Профиль производителя');
      expect(page).toContain(`Страница ${n + 1} из ${pages.length}`);
    }
    expect(all).toContain('Синтетик Воркс');
    expect(all).toContain('Дата формирования 30.11.2026');
    const order = ['Сведения о компании', 'Производство', 'Продукция', 'Документы', 'Контакты'].map((title) => all.indexOf(title));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(all).toContain('Название на английском');
    expect(all).toContain('Synthetic LLP');
    expect(all).toContain('ОКЭД');
    expect(all).toContain('Срок действия');
    expect(all).toContain('12.11.2027');
    expect(all).not.toMatch(/\b[0-9a-f]{8,}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i);
  });

  it('оператор: основное контактное лицо и продукты уровня 3 есть', async () => {
    const all = (await pdfText(await catalogCompanyPdf(operator(), 'ru'))).join(' ');
    expect(all).toContain('Основное контактное лицо');
    expect(all).toContain('Главный Контакт');
    expect(all).toContain('focal@synthetic.local');
    expect(all).toContain('Продукция уровня Tier 3');
    expect(all).toContain('Контакт Обычный');
  });

  it('наблюдатель: без основного контактного лица и без продуктов уровня 3, остальное то же', async () => {
    const all = (await pdfText(await catalogCompanyPdf(observer(), 'ru'))).join(' ');
    expect(all).not.toContain('Основное контактное лицо');
    expect(all).not.toContain('Главный Контакт');
    expect(all).not.toContain('focal@synthetic.local');
    expect(all).not.toContain('Tier 3');
    expect(all).toContain('Контакт Обычный');
    expect(all).toContain('Задвижка Альфа');
    expect(all).toContain('ISO 9001');
  });

  it('в шаблон не попадает ничего сверх DTO роли: заметки оператора отклоняются строгой схемой', async () => {
    const withNotes = { ...operator(), privateWork: { notes: [{ body: 'Заметка оператора' }] } } as unknown as CatalogPublicCompany;
    await expect(catalogCompanyPdf(withNotes, 'ru')).rejects.toThrow();
  });

  it('подписи на трёх языках', async () => {
    const kk = (await pdfText(await catalogCompanyPdf(observer(), 'kk'))).join(' ');
    const en = (await pdfText(await catalogCompanyPdf(observer(), 'en'))).join(' ');
    expect(kk).toContain('Өндіруші профилі');
    expect(kk).toContain('Компания туралы мәліметтер');
    expect(en).toContain('Manufacturer profile');
    expect(en).toContain('Company information');
    expect(en).toContain('Synthetic Works');
  });

  it('даты — ДД.ММ.ГГГГ, дата-время по Алматы', () => {
    expect(pdfDate('2026-01-02')).toBe('02.01.2026');
    expect(pdfDate('2026-11-11T20:00:00Z')).toBe('12.11.2026');
    expect(pdfDate(null)).toBeNull();
  });
});
