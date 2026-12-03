import PDFDocument from 'pdfkit';
import { catalogPublicCompanySchema, companyNameWithForm, type CatalogPublicCompany } from '@imbc/contracts';
import { fileURLToPath } from 'node:url';
const font = fileURLToPath(new URL('../../../assets/NotoSans-Regular.ttf', import.meta.url));
export type CatalogPdfLocale = 'kk' | 'ru' | 'en';
/**
 * OPR-13: PDF-профиль компании в вёрстке прототипа (`js/company-profile-pdf.js` утверждённого дизайна 28.11.2026):
 * шапка «IMBC · Профиль производителя» на каждой странице, название и дата формирования, пять разделов —
 * «Сведения о компании», «Производство», «Продукция», «Документы», «Контакты» — строками «подпись — значение»,
 * подвал «Страница N из M». Подписи прототипа взяты из его словаря; поля ТЗ, которых в прототипе нет, добавлены
 * в подходящий раздел. Пустые значения и пустые разделы не печатаются, как в прототипе.
 * Содержимое — только то, что сервер уже отобрал для роли в публичном DTO (без заметок оператора; у наблюдателя
 * нет основного контактного лица и продуктов уровня 3: ключей нет в DTO).
 */
const labels = {
  pdfTitle: ['Өндіруші профилі', 'Профиль производителя', 'Manufacturer profile'],
  generated: ['Қалыптастырылған күні {date}', 'Дата формирования {date}', 'Generated on {date}'],
  pageOf: ['{total} беттің {page}-беті', 'Страница {page} из {total}', 'Page {page} of {total}'],
  general: ['Компания туралы мәліметтер', 'Сведения о компании', 'Company information'],
  production: ['Өндіріс', 'Производство', 'Production'],
  products: ['Өнім', 'Продукция', 'Products'],
  documents: ['Құжаттар', 'Документы', 'Documents'],
  contacts: ['Байланыс', 'Контакты', 'Contacts'],
  englishName: ['Ағылшын тіліндегі атауы', 'Название на английском', 'Name in English'],
  legalName: ['Заңды атауы', 'Юридическое наименование', 'Legal name'],
  bin: ['БСН', 'БИН', 'BIN'],
  region: ['Өңір', 'Регион', 'Region'],
  legalForm: ['Ұйымдық-құқықтық нысан', 'Организационно-правовая форма', 'Legal form'],
  address: ['Заңды мекенжайы', 'Юридический адрес', 'Registered address'],
  leader: ['Басшысы', 'Руководитель', 'Company head'],
  founders: ['Құрылтайшылар', 'Учредители', 'Founders'],
  registrationDate: ['Тіркелген күні', 'Дата регистрации', 'Registration date'],
  industryCode: ['ЭҚЖЖ', 'ОКЭД', 'Industry code'],
  verify: ['Растау күйі', 'Верификация', 'Verification'],
  verifiedImbc: ['IMBC тексерген', 'Проверено IMBC', 'Verified by IMBC'],
  pending: ['Өзгерістер тексерілуде', 'Правки на проверке', 'Changes Under Review'],
  registeredCaption: ['Соңғы расталған күні', 'Дата последней верификации', 'Last verification date'],
  profileRegisteredAt: ['Профильді тіркеу күні', 'Дата регистрации профиля', 'Profile registration date'],
  status: ['Деректердің өзектілігі', 'Актуальность', 'Data freshness'],
  'fresh.active': ['Деректер өзекті', 'Данные актуальны', 'Data is current'],
  'fresh.outdated': ['Жаңарту қажет', 'Требуется обновление', 'Update required'],
  'fresh.unresponsive': ['Деректердің өзектілігі расталмаған', 'Нет подтверждения актуальности', 'Freshness unconfirmed'],
  tier: ['Профиль деңгейі', 'Уровень профиля', 'Profile tier'],
  survey: ['Алаңды тексеру', 'Обследование площадки', 'Site Inspection'],
  surveyDone: ['Өткізілген', 'Проведено', 'Completed'],
  surveyMissing: ['Өткізілмеген', 'Не проведено', 'Not completed'],
  surveyDate: ['Тексеру күні', 'Дата обследования', 'Site Inspection date'],
  surveyExpires: ['Тексеру нәтижесі жарамды', 'Обследование действует до', 'Inspection valid until'],
  registryState: ['e-Ondiris жазбасының күйі', 'Состояние записи e-Ondiris', 'e-Ondiris entry status'],
  registryIn: ['Бірыңғай тізілімге енгізілген', 'Включена в Единый реестр', 'Included in the Unified Register'],
  registryOut: ['Бірыңғай тізілімге енгізілмеген', 'Не включена в Единый реестр', 'Not included in the Unified Register'],
  registryDate: ['Тізілімге енгізілген күні', 'Дата включения в реестр', 'Register entry date'],
  cooperation: ['Ынтымақтасатын операторлар', 'Сотрудничающих операторов', 'Partner operators'],
  cooperationOf: ['{count} / 3', '{count} из 3', '{count} of 3'],
  checkedOn: ['Соңғы кешенді тексеру күні', 'Дата последней комплексной проверки', 'Last due diligence date'],
  enhancedDone: ['Кеңейтілген кешенді тексеру жүргізілген', 'Расширенная комплексная проверка проведена', 'Enhanced due diligence completed'],
  site: ['Өндіріс алаңы', 'Производственная площадка', 'Production site'],
  areaSqm: ['Өндіріс алаңы, м²', 'Производственная площадь, м²', 'Production area, m²'],
  workshopCount: ['Цехтар саны', 'Количество цехов', 'Workshop count'],
  utilisationPercent: ['Қуаттың жүктелуі, %', 'Загрузка мощностей, %', 'Capacity utilisation, %'],
  processes: ['Өндірістік процестер', 'Производственные процессы', 'Production processes'],
  staffTotal: ['Қызметкерлер саны', 'Численность персонала', 'Total staff'],
  staffManagers: ['Басшылар саны', 'Численность руководителей', 'Managers'],
  staffEngineering: ['Инженерлік қызметкерлер', 'Инженерный персонал', 'Engineering staff'],
  staffProduction: ['Өндіріс қызметкерлері', 'Производственный персонал', 'Production staff'],
  nonresidentCount: ['ҚР азаматы емес қызметкерлер саны', 'Количество не-граждан РК', 'Number of non-Kazakhstani citizens'],
  citizenCount: ['ҚР азаматтарының саны', 'Число граждан РК', 'Kazakhstani citizens'],
  citizenSharePct: ['ҚР азаматтарының үлесі, %', 'Доля граждан РК, %', 'Share of Kazakhstani citizens, %'],
  photo: ['Профильдегі фотосурет', 'Фото в профиле', 'Profile photograph'],
  equipment: ['Жабдық', 'Оборудование', 'Equipment'],
  equipmentType: ['Жабдық түрі', 'Тип оборудования', 'Equipment type'],
  quantity: ['Саны', 'Количество', 'Quantity'],
  equipmentProducts: ['Өнім', 'Продукция', 'Products'],
  group: ['Тауар тобы', 'Товарная группа', 'Commodity group'],
  category: ['Тауар түрі', 'Товарный вид', 'Product type'],
  tnved: ['СЭҚ ТН', 'ТН ВЭД', 'TN VED'],
  kpved: ['ЭҚТ ӨЖ', 'КПВЭД', 'KPVED'],
  capacity: ['Өндірістік қуат', 'Мощность', 'Production capacity'],
  otherName: ['Басқа тілдегі атауы', 'Название на другом языке', 'Name in another language'],
  inCountryValueShare: ['Ел ішіндегі құндылық үлесі, %', 'Доля внутристрановой ценности, %', 'In-country value share, %'],
  enstru: ['ЕНСТРУ', 'ЕНСТРУ', 'ENSTRU'],
  registryNumber: ['Тізілімдегі тіркеу нөмірі', 'Номер записи в реестре', 'Register entry number'],
  registryActive: ['Тізілімдегі тіркеу белсенді', 'Запись в реестре действует', 'Register entry active'],
  productSite: ['Өндіріс алаңы', 'Площадка производства', 'Production site'],
  productCertificates: ['Сертификаттар', 'Сертификаты', 'Certificates'],
  note: ['Ескерту', 'Примечание', 'Note'],
  tier3Products: ['3-деңгейдегі өнімдер', 'Продукция уровня Tier 3', 'Tier 3 products'],
  validUntil: ['Жарамдылық мерзімі', 'Срок действия', 'Valid until'],
  validity: ['Күйі', 'Статус', 'Status'],
  number: ['Нөмірі', 'Номер', 'Number'],
  issuingBody: ['Берген орган', 'Выдавшая организация', 'Issuing body'],
  issuedOn: ['Берілген күні', 'Дата выдачи', 'Issue date'],
  certificateGroup: ['Сертификат тобы', 'Группа сертификата', 'Certificate group'],
  companyCategory: ['Компания', 'Компания', 'Company'], productCategory: ['Өнім', 'Продукт', 'Product'], otherCategory: ['Басқа', 'Прочее', 'Other'],
  verification: ['Тексеру', 'Проверка', 'Verification'],
  verified: ['Верификацияланған', 'Верифицирован', 'Verified'],
  unverified: ['Верификацияланбаған', 'Не верифицирован', 'Unverified'],
  valid: ['Жарамды', 'Действует', 'Valid'], expired: ['Мерзімі өткен', 'Срок истёк', 'Expired'],
  absence: ['Жоқ екені мәлімделген', 'Заявлено об отсутствии', 'Declared not held'],
  file: ['Файл', 'Файл', 'File'],
  downloadable: ['жүктеп алуға болады', 'доступен для скачивания', 'available to download'],
  unavailable: ['файл қолжетімсіз', 'файл недоступен', 'file unavailable'],
  unnamed: ['Атауы жоқ файл', 'Файл без названия', 'Unnamed file'],
  extract: ['Бірыңғай тізілімнен үзінді', 'Выписка из Единого реестра', 'Unified Register extract'],
  surveyReport: ['Алаңды тексеру есебі', 'Отчёт об обследовании площадки', 'Site Inspection report'],
  visit: ['Сапар күндері', 'Даты визита', 'Visit dates'],
  organisationCharts: ['Ұйымдық құрылым', 'Организационная структура', 'Organisation chart'],
  cvs: ['Түйіндеме', 'Резюме', 'CV'],
  phone: ['Телефон', 'Телефон', 'Phone'],
  email: ['Электрондық пошта', 'Электронная почта', 'Email'],
  website: ['Веб-сайт', 'Веб-сайт', 'Website'],
  contactRole: ['Лауазымы', 'Должность', 'Position'],
  role: ['Рөлі', 'Роль', 'Role'],
  focalPoint: ['Негізгі байланыс тұлғасы', 'Основное контактное лицо', 'Focal point'],
  yes: ['Иә', 'Да', 'Yes'], no: ['Жоқ', 'Нет', 'No'],
} as const;
type Key = keyof typeof labels;
type Value = string | number | boolean | null | undefined;
type Row = readonly [Key, Value];
type Item = { heading: string | null; rows: Row[] };
type Section = { label: Key; rows: Row[]; items: Item[] };
type Reference = { code: string; names: { kk: string | null; ru: string | null; en: string | null } };
type FileView = CatalogPublicCompany['verifiedSections']['personnel']['cvs'][number];

const A4 = { width: 595.28, height: 841.89 };
const MARGIN = 46, LABEL_WIDTH = 144, GAP = 18, BODY = 10.2, LINE = 15, BOTTOM = A4.height - 69;
const BODY_WIDTH = A4.width - MARGIN * 2, VALUE_WIDTH = BODY_WIDTH - LABEL_WIDTH - GAP;
/** Цвета токенов прототипа: `--primary-dark`, `--foreground`, `--muted-foreground`, `--border`. */
const COLOR = { brand: '#1d4ed8', text: '#0f172a', muted: '#64748b', border: '#e4e7ec' };
const UUID = /^[0-9a-f]{8,}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** ДД.ММ.ГГГГ во всех языках (как `useFormat` портала); дата-время — по времени Алматы. */
export function pdfDate(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value.split('-').reverse().join('.');
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Almaty', day: '2-digit', month: '2-digit', year: 'numeric' })
    .formatToParts(date).map((p) => [p.type, p.value]));
  return `${parts.day}.${parts.month}.${parts.year}`;
}

/** Разделы PDF по порядку прототипа; в разделы попадают только поля DTO роли. */
export function catalogPdfSections(input: CatalogPublicCompany, locale: CatalogPdfLocale = 'ru'): Section[] {
  const company = catalogPublicCompanySchema.parse(input), s = company.verifiedSections;
  const index = ({ kk: 0, ru: 1, en: 2 } as const)[locale], l = (key: Key) => labels[key][index];
  const ref = (value: Reference | null | undefined) => {
    const text = value?.names[locale] ?? value?.names.ru ?? value?.names.en ?? value?.names.kk ?? value?.code ?? null;
    return text && UUID.test(text) ? null : text;
  };
  const join = (values: readonly Value[], separator = ', ') => values.filter((v) => v !== null && v !== undefined && v !== '').join(separator) || null;
  const yesNo = (value: boolean | null | undefined) => (value === null || value === undefined ? null : l(value ? 'yes' : 'no'));
  const file = (value: FileView | null | undefined) =>
    value ? `${value.originalName ?? l('unnamed')} — ${l(value.canDownload && value.contentAvailable ? 'downloadable' : 'unavailable')}` : null;
  const main = s.main_information, legal = main.legalInformation;
  const localName = (p: { nameEn: string | null; nameRu: string | null }) => (locale === 'en' ? p.nameEn ?? p.nameRu : p.nameRu ?? p.nameEn);
  const regionName = (id: string | null, code: string | null) => ref(main.regions.find((r) => r.id === id)) ?? code;
  const siteName = (site: (typeof main.sites)[number]) => join([regionName(site.regionId, site.regionCode), site.city, site.address]);
  const productName = (id: string) => { const p = s.products.lines.find((p) => p.identityId === id); return p ? localName(p) : null; };
  const certificateName = (c: (typeof s.certificates.certificates)[number]) => join([ref(c.certificateType) ?? c.customTypeName, c.number], ' · ');
  const survey = company.siteSurvey ?? null;

  const general: Row[] = [
    ['englishName', company.suppliedNameEn],
    ['legalName', legal.legalName],
    ['bin', company.bin],
    ['region', join(main.regions.map((r) => ref(r))) ?? company.region],
    ['legalForm', legal.legalForm],
    ['address', legal.legalAddress],
    ['leader', legal.directorFullName],
    ['founders', join(legal.founders)],
    ['registrationDate', pdfDate(legal.stateRegisteredOn)],
    ['industryCode', join(legal.oked.map((v) => join([v.code, v.name], ' — ')), '; ')],
    ['verify', join([l('verifiedImbc'), company.pendingChanges ? l('pending') : null])],
    ['registeredCaption', pdfDate(company.verifiedAt)],
    ['profileRegisteredAt', pdfDate(company.profileRegisteredAt)],
    ['status', l(`fresh.${company.updateStatus}`)],
    ['tier', `Tier ${company.tier.replace('tier_', '')}`],
    ['survey', l(company.siteSurveyed ? 'surveyDone' : 'surveyMissing')],
    ['surveyDate', survey ? join([pdfDate(survey.visitStartedOn), pdfDate(survey.visitEndedOn)], ' — ') : null],
    ['surveyExpires', pdfDate(survey?.expiresOn)],
    ['registryState', main.registry.registered === null ? null : l(main.registry.registered ? 'registryIn' : 'registryOut')],
    ['registryDate', pdfDate(main.registry.firstInclusionOn)],
    ['cooperation', company.worksWithCount > 0 ? l('cooperationOf').replace('{count}', String(company.worksWithCount)) : null],
    ['checkedOn', pdfDate(company.diligence?.checkedOn)],
    ['enhancedDone', company.diligence?.checkedOn ? yesNo(company.diligence.enhancedDone) : null],
  ];
  const p = s.personnel, production = s.production;
  const productionRows: Row[] = [
    ...main.sites.map((site) => ['site', siteName(site)] as const),
    ['areaSqm', production.areaSqm],
    ['workshopCount', production.workshopCount],
    ['utilisationPercent', production.utilisationPercent],
    ['processes', join(production.processes.map(ref))],
    ['staffTotal', p.totalHeadcount],
    ['staffManagers', p.managersCount],
    ['staffEngineering', p.engineersCount],
    ['staffProduction', p.productionWorkersCount],
    ['nonresidentCount', p.nonresidentCount],
    ['citizenCount', p.citizenCount],
    ['citizenSharePct', p.citizenSharePct],
    // Прототип встраивает снимки; при недоступном изображении он печатает строку «Фото в профиле» — так и здесь.
    ...production.photos.map((photo) => ['photo', file(photo)] as const),
  ];
  const equipment: Item[] = production.equipment.map((e) => ({ heading: e.name || l('equipment'), rows: [
    ['equipmentType', ref(e.type)], ['quantity', e.quantity], ['photo', file(e.photo)],
    ['equipmentProducts', join(e.productIdentityIds.map(productName))],
  ] }));
  const products: Item[] = s.products.lines.map((product) => {
    const type = s.products.selectedReferences.commodityTypes.find((t) => t.id === product.commodityTypeId);
    const unit = s.products.selectedReferences.units.find((u) => u.id === product.capacityUnitId);
    const site = main.sites.find((x) => x.identityId === product.productionSiteIdentityId);
    return { heading: localName(product), rows: [
      ['otherName', locale === 'en' ? product.nameRu : product.nameEn],
      ['group', ref(type?.group)],
      ['category', ref(type)],
      ['tnved', product.tnVedCode],
      ['kpved', join(product.kpved.map((v) => join([v.code, v.sourceName], ' — ')), '; ')],
      ['capacity', product.capacityQuantity === null ? product.capacityText : join([product.capacityQuantity, ref(unit)], ' ')],
      ['inCountryValueShare', product.inCountryValueShare],
      ['enstru', join([product.enstruCode, product.enstruName], ' — ')],
      ['registryNumber', product.unifiedRegisterRegistrationNumber],
      ['registryActive', yesNo(product.unifiedRegisterActive)],
      ['registryDate', pdfDate(product.unifiedRegisterIncludedOn)],
      ['productSite', site ? siteName(site) : null],
      ['productCertificates', join(product.certificateIdentityIds.map((id) => {
        const c = s.certificates.certificates.find((c) => c.identityId === id);
        return c ? certificateName(c) : null;
      }), '; ')],
      ['note', product.note],
    ] };
  });
  // OPR-13: продукты уровня 3 — только если сервер положил их в DTO роли (у наблюдателя ключа нет).
  const productRows: Row[] = company.tier3Products?.length
    ? [['tier3Products', join(company.tier3Products.map((x) => (locale === 'en' ? x.nameEn ?? x.nameRu : x.nameRu ?? x.nameEn)), '; ')]]
    : [];
  const fileItem = (label: Key, value: FileView): Item => ({ heading: l(label), rows: [['file', file(value)]] });
  const documents: Item[] = [
    ...s.certificates.certificates.map((c): Item => ({ heading: certificateName(c), rows: [
      ['validUntil', pdfDate(c.expiresOn)],
      ['validity', l(c.validity)],
      ['issuingBody', c.issuingBody],
      ['issuedOn', pdfDate(c.issuedOn)],
      ['certificateGroup', c.group ? l(c.group === 'company' ? 'companyCategory' : c.group === 'product' ? 'productCategory' : 'otherCategory') : null],
      ['verification', l(c.verified ? 'verified' : 'unverified')],
      ['file', file(c.file)],
    ] })),
    ...s.documents.documents.map((d): Item => ({ heading: ref(d.documentType) ?? d.customName, rows: [
      ['verification', l(d.verified ? 'verified' : 'unverified')], ['file', file(d.file)],
    ] })),
    ...(s.products.extract ? [fileItem('extract', s.products.extract)] : []),
    ...(survey ? [{ heading: l('surveyReport'), rows: [
      ['visit', join([pdfDate(survey.visitStartedOn), pdfDate(survey.visitEndedOn)], ' — ')],
      ['validUntil', pdfDate(survey.expiresOn)], ['file', file(survey.report)],
    ] } satisfies Item] : []),
    ...p.organisationCharts.map((f) => fileItem('organisationCharts', f)),
    ...p.cvs.map((f) => fileItem('cvs', f)),
  ];
  const contacts: Item[] = [
    // OPR-13: основное контактное лицо — только когда сервер отдал его роли (`focal_point.read`).
    ...(company.focalPoint ? [{ heading: `${l('focalPoint')}: ${company.focalPoint.fullName}`, rows: [
      ['contactRole', company.focalPoint.position], ['phone', company.focalPoint.phone], ['email', company.focalPoint.email],
    ] } satisfies Item] : []),
    ...s.contacts.contacts.map((c): Item => ({ heading: c.fullName, rows: [
      ['contactRole', c.position], ['role', ref(c.role)], ['phone', c.phone], ['email', c.email],
    ] })),
  ];
  const sections: Section[] = [
    { label: 'general', rows: general, items: [] },
    { label: 'production', rows: productionRows, items: equipment },
    { label: 'products', rows: productRows, items: products },
    { label: 'documents', rows: [], items: documents },
    { label: 'contacts', rows: [['phone', main.companyPhone ?? company.companyPhone], ['email', main.contactEmail ?? company.companyEmail], ['website', main.website]], items: contacts },
  ];
  const filled = ([, value]: Row) => value !== null && value !== undefined && value !== '';
  return sections
    .map(({ label, rows, items }) => ({
      label,
      rows: rows.filter(filled),
      items: items.map(({ heading, rows }) => ({ heading, rows: rows.filter(filled) })).filter(({ heading, rows }) => heading || rows.length),
    }))
    .filter(({ rows, items }) => rows.length || items.length);
}

/** Only an authorized strict public DTO enters the template; every displayed business field is explicitly selected. */
export async function catalogCompanyPdf(input: CatalogPublicCompany, locale: CatalogPdfLocale = 'ru', now = new Date()): Promise<Buffer> {
  const sections = catalogPdfSections(input, locale);
  const company = catalogPublicCompanySchema.parse(input);
  const index = ({ kk: 0, ru: 1, en: 2 } as const)[locale], l = (key: Key) => labels[key][index];
  const text = (value: Value) => (typeof value === 'boolean' ? l(value ? 'yes' : 'no') : String(value ?? '')).normalize('NFC');
  // Delta v1.4: the title is the short name with the short form («КазСтрой · ТОО»); the full legal name and ОПФ stay in
  // the legal information below.
  const companyName = companyNameWithForm(locale === 'en' ? company.nameEn : company.nameRu, company.legalForm, locale);
  return new Promise((resolve, reject) => {
    // Разрывы страниц ставит сам макет (как в прототипе), поэтому нижнее поле pdfkit — только запас.
    const pdf = new PDFDocument({ size: 'A4', autoFirstPage: false, margins: { top: 0, bottom: 0, left: MARGIN, right: MARGIN }, bufferPages: true,
      info: { Title: companyName, Author: 'IMBC' } });
    const chunks: Buffer[] = []; pdf.on('data', (b) => chunks.push(Buffer.from(b))); pdf.once('error', reject); pdf.once('end', () => resolve(Buffer.concat(chunks)));
    pdf.font(font);
    let y = 0, activeSection = '';
    const put = (value: string, x: number, top: number, size: number, color: string, width: number) =>
      pdf.fontSize(size).fillColor(color).text(value, x, top, { width, lineGap: 0, lineBreak: true });
    const height = (value: string, size: number, width: number) => pdf.fontSize(size).heightOfString(value, { width, lineGap: 0 });
    const rule = (top: number) => pdf.save().strokeColor(COLOR.border).lineWidth(0.7).moveTo(MARGIN, top).lineTo(A4.width - MARGIN, top).stroke().restore();
    const nextPage = () => {
      pdf.addPage();
      put('IMBC', MARGIN, 36, 18, COLOR.brand, 60);
      put(l('pdfTitle'), MARGIN + 58, 41, 10.5, COLOR.muted, BODY_WIDTH - 58);
      rule(69);
      y = 92;
      if (activeSection) { put(activeSection, MARGIN, y, 14, COLOR.brand, BODY_WIDTH); y += 24; }
    };
    const reserve = (h: number) => { if (y + h > BOTTOM) nextPage(); };
    const heading = (value: string, size: number, color: string, gap: number) => {
      const h = height(value, size, BODY_WIDTH); reserve(h + gap); put(value, MARGIN, y, size, color, BODY_WIDTH); y += h + gap;
    };
    const row = ([key, value]: Row) => {
      const label = l(key), shown = text(value);
      const h = Math.max(height(label, BODY, LABEL_WIDTH), height(shown, BODY, VALUE_WIDTH), LINE);
      reserve(h + 4);
      put(label, MARGIN, y, BODY, COLOR.muted, LABEL_WIDTH);
      put(shown, MARGIN + LABEL_WIDTH + GAP, y, BODY, COLOR.text, VALUE_WIDTH);
      y += Math.max(h, LINE) + 4;
    };

    nextPage();
    heading(companyName, 21, COLOR.text, 8);
    heading(l('generated').replace('{date}', pdfDate(now) ?? ''), BODY, COLOR.muted, 18);
    for (const section of sections) {
      activeSection = '';
      reserve(69);
      activeSection = l(section.label);
      rule(y);
      y += 10;
      heading(activeSection, 14, COLOR.brand, 10);
      section.rows.forEach(row);
      for (const item of section.items) {
        if (item.heading) { y += 4; heading(item.heading, 11.5, COLOR.text, 6); }
        item.rows.forEach(row);
      }
      y += 14;
    }
    const pages = pdf.bufferedPageRange();
    for (let page = pages.start; page < pages.start + pages.count; page++) {
      pdf.switchToPage(page);
      rule(A4.height - 53);
      put(l('pageOf').replace('{page}', String(page + 1)).replace('{total}', String(pages.count)), MARGIN, A4.height - 44, 9, COLOR.muted, BODY_WIDTH);
    }
    pdf.end();
  });
}
