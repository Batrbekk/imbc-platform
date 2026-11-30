import PDFDocument from 'pdfkit';
import { catalogPublicCompanySchema, type CatalogPublicCompany } from '@imbc/contracts';
import { fileURLToPath } from 'node:url';
const font = fileURLToPath(new URL('../../../assets/NotoSans-Regular.ttf', import.meta.url));
export type CatalogPdfLocale = 'kk' | 'ru' | 'en';
const labels = {
  main_information: ['Негізгі ақпарат', 'Основная информация', 'Main information'],
  contacts: ['Байланыс тұлғалары', 'Контактные лица', 'Contacts'],
  personnel: ['Персонал', 'Персонал', 'Personnel'],
  products: ['Өнімдер', 'Продукты', 'Products'],
  production: ['Өндіріс', 'Производство', 'Production'],
  certificates: ['Сертификаттар', 'Сертификаты', 'Certificates'],
  documents: ['Құжаттар', 'Документы', 'Documents'],
  legalName: ['Заңды атауы', 'Юридическое наименование', 'Legal name'],
  englishName: ['Ағылшын тіліндегі атауы', 'Наименование на английском', 'English name'],
  nameRu: ['Орыс тіліндегі атауы', 'Наименование на русском', 'Russian name'],
  legalForm: ['Құқықтық нысаны', 'Правовая форма', 'Legal form'],
  directorFullName: ['Басшы', 'Руководитель', 'Director'],
  founders: ['Құрылтайшылар', 'Учредители', 'Founders'],
  stateRegisteredOn: ['Мемлекеттік тіркеу күні', 'Дата государственной регистрации', 'State registration date'],
  legalAddress: ['Заңды мекенжайы', 'Юридический адрес', 'Legal address'],
  website: ['Веб-сайт', 'Сайт', 'Website'],
  contactEmail: ['Электрондық пошта', 'Электронная почта', 'Email'],
  companyPhone: ['Телефон', 'Телефон', 'Phone'],
  registered: ['Бірыңғай тізілімге енгізілген', 'Включена в Единый реестр', 'Included in the Unified Register'],
  firstInclusionOn: ['Тізілімге алғаш енгізілген күн', 'Дата первого включения в реестр', 'First register inclusion date'],
  site: ['Өндірістік алаң', 'Производственная площадка', 'Production site'],
  region: ['Өндіріс өңірі', 'Регион производства', 'Production region'],
  city: ['Қала', 'Город', 'City'],
  address: ['Мекенжай', 'Адрес', 'Address'],
  fullName: ['Аты-жөні', 'ФИО', 'Full name'],
  position: ['Лауазымы', 'Должность', 'Position'],
  role: ['Рөлі', 'Роль', 'Role'],
  profileRegisteredAt: ['Профильді тіркеу күні', 'Дата регистрации профиля', 'Profile registration date'],
  verifiedAt: ['Верификация күні', 'Дата верификации', 'Verification date'],
  updateStatus: ['Деректердің өзектілігі', 'Актуальность данных', 'Data freshness'],
  pendingChanges: ['Өзгерістер верификацияны күтуде', 'Изменения ожидают верификации', 'Changes awaiting verification'],
  tier: ['Компания деңгейі', 'Уровень компании', 'Company tier'],
  siteSurveyed: ['Алаң зерттелген', 'Обследование площадки проведено', 'Site surveyed'],
  visitStartedOn: ['Сапардың басталу күні', 'Дата начала визита', 'Visit start date'],
  visitEndedOn: ['Сапардың аяқталу күні', 'Дата окончания визита', 'Visit end date'],
  expiresOn: ['Жарамдылық мерзімі', 'Действует до', 'Valid until'],
  surveyReport: ['Алаңды зерттеу есебі', 'Отчёт об обследовании площадки', 'Site survey report'],
  checkedOn: ['Соңғы кешенді тексеру күні', 'Дата последней комплексной проверки', 'Last due diligence date'],
  enhancedDone: ['Кеңейтілген кешенді тексеру жүргізілген', 'Расширенная комплексная проверка проведена', 'Enhanced due diligence completed'],
  worksWithCount: ['Ынтымақтасатын негізгі операторлар саны (үштен)', 'Количество сотрудничающих основных операторов из трёх', 'Cooperating major operators out of three'],
  focalPoint: ['Негізгі байланыс тұлғасы', 'Основное контактное лицо', 'Focal point'],
  tier3Products: ['3-деңгейдегі өнімдер', 'Продукты уровня 3', 'Tier 3 products'],
  managersCount: ['Басшылар саны', 'Численность руководителей', 'Managers'],
  engineersCount: ['Инженерлер саны', 'Численность инженеров', 'Engineers'],
  productionWorkersCount: ['Өндірістік жұмысшылар саны', 'Численность производственных работников', 'Production workers'],
  citizenCount: ['ҚР азаматтарының саны','Число граждан РК','Kazakhstani citizens'],
  citizenSharePct: ['ҚР азаматтарының үлесі, %','Доля граждан РК, %','Share of Kazakhstani citizens, %'],
  nonresidentCount: ['Бейрезиденттер саны', 'Численность нерезидентов', 'Nonresidents'],
  totalHeadcount: ['Жалпы персонал саны', 'Общая численность персонала', 'Total headcount'],
  organisationCharts: ['Ұйымдық құрылым', 'Организационная структура', 'Organisation charts'],
  cvs: ['Түйіндемелер', 'Резюме', 'CVs'],
  product: ['Өнім', 'Продукт', 'Product'],
  group: ['Тауар тобы', 'Товарная группа', 'Commodity group'],
  type: ['Тауар түрі', 'Товарный тип', 'Commodity type'],
  capacity: ['Өндірістік қуат', 'Производственная мощность', 'Production capacity'],
  inCountryValueShare: ['Ел ішіндегі құндылық үлесі, %', 'Доля внутристрановой ценности, %', 'In-country value share, %'],
  enstruName: ['ЕНСТРУ атауы', 'Наименование ЕНСТРУ', 'ENSTRU name'],
  unifiedRegisterRegistrationNumber: ['Тізілімдегі тіркеу нөмірі', 'Регистрационный номер в реестре', 'Register registration number'],
  unifiedRegisterActive: ['Тізілімдегі тіркеу белсенді', 'Регистрация в реестре активна', 'Register registration active'],
  unifiedRegisterIncludedOn: ['Тізілімге енгізілген күн', 'Дата включения в реестр', 'Register inclusion date'],
  note: ['Ескерту', 'Примечание', 'Note'],
  extract: ['Бірыңғай тізілімнен үзінді', 'Выписка из Единого реестра', 'Unified Register extract'],
  areaSqm: ['Өндіріс алаңы, м²', 'Производственная площадь, м²', 'Production area, m²'],
  workshopCount: ['Цехтар саны', 'Количество цехов', 'Workshop count'],
  utilisationPercent: ['Қуаттың жүктелуі, %', 'Загрузка мощностей, %', 'Capacity utilisation, %'],
  processes: ['Өндірістік процестер', 'Производственные процессы', 'Production processes'],
  photos: ['Өндіріс фотосуреттері', 'Фотографии производства', 'Production photos'],
  equipment: ['Жабдық', 'Оборудование', 'Equipment'],
  name: ['Атауы', 'Наименование', 'Name'],
  quantity: ['Саны', 'Количество', 'Quantity'],
  photo: ['Фотосурет', 'Фотография', 'Photo'],
  number: ['Нөмірі', 'Номер', 'Number'],
  issuingBody: ['Берген орган', 'Выдавшая организация', 'Issuing body'],
  issuedOn: ['Берілген күні', 'Дата выдачи', 'Issue date'],
  validity: ['Күйі', 'Статус', 'Status'],
  file: ['Файл', 'Файл', 'File'],
  yes: ['Иә', 'Да', 'Yes'], no: ['Жоқ', 'Нет', 'No'],
  unspecified: ['Көрсетілмеген', 'Не указано', 'Not supplied'],
  empty: ['Жазбалар жоқ', 'Записей нет', 'No entries'],
  downloadable: ['Жүктеп алуға болады', 'Доступен для скачивания', 'Available to download'],
  unavailable: ['Файл қолжетімсіз', 'Файл недоступен', 'File unavailable'],
  active: ['Өзекті', 'Актуальные', 'Current'], outdated: ['Ескірген', 'Устаревшие', 'Outdated'],
  unresponsive: ['Жауап жоқ', 'Без ответа', 'Unresponsive'],
  valid: ['Жарамды', 'Действует', 'Valid'], expired: ['Мерзімі өткен', 'Срок истёк', 'Expired'],
  absence: ['Жоқ екені мәлімделген', 'Заявлено об отсутствии', 'Declared not held'],
  unverified: ['Верификацияланбаған', 'Не верифицирован', 'Unverified'],
  verified: ['Верификацияланған', 'Верифицирован', 'Verified'],
  companyCategory: ['Компания', 'Компания', 'Company'], productCategory: ['Өнім', 'Продукт', 'Product'], otherCategory: ['Басқа', 'Прочее', 'Other'],
  category: ['Санат', 'Категория', 'Category'], page: ['Бет', 'Страница', 'Page'],
} as const;
type Key = keyof typeof labels;
type Reference = { code: string; names: { kk: string | null; ru: string | null; en: string | null } };
type FileView = CatalogPublicCompany['verifiedSections']['personnel']['cvs'][number];
/** Only an authorized strict public DTO enters the template; every displayed business field is explicitly selected. */
export async function catalogCompanyPdf(input: CatalogPublicCompany, locale: CatalogPdfLocale = 'ru'): Promise<Buffer> {
  const company = catalogPublicCompanySchema.parse(input), s = company.verifiedSections;
  const index = { kk: 0, ru: 1, en: 2 }[locale], l = (key: Key) => labels[key][index];
  const ref = (value: Reference | null | undefined) => {const text=value?.names[locale] ?? value?.names.ru ?? value?.names.en ?? value?.names.kk ?? value?.code ?? null;return text&&/^[0-9a-f]{8,}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text)?null:text;};
  const companyName=locale==='en'?company.nameEn:company.nameRu;
  const productName = (id: string) => { const p=s.products.lines.find(p=>p.identityId===id);return p ? (locale==='en'?p.nameEn??p.nameRu:p.nameRu??p.nameEn) : null; };
  const certificateName = (id: string) => { const c=s.certificates.certificates.find(c=>c.identityId===id);return c?[ref(c.certificateType)??c.customTypeName,c.number].filter(Boolean).join(' - '):null; };
  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({size:'A4',margins:{top:42,bottom:48,left:42,right:42},bufferPages:true,info:{Title:companyName,Author:'IMBC'}});
    const chunks:Buffer[]=[];pdf.on('data',b=>chunks.push(Buffer.from(b)));pdf.once('error',reject);pdf.once('end',()=>resolve(Buffer.concat(chunks)));
    pdf.font(font).fillColor('#263D4A');
    const heading=(key:Key,number?:number)=>{if(pdf.y+70>pdf.page.height-48)pdf.addPage();pdf.moveDown(0.7).fontSize(13).fillColor('#132D3C').text(`${number?`${number}. `:''}${l(key)}`).moveDown(0.25).fontSize(9.5).fillColor('#263D4A');};
    const row=(key:Key|'BIN'|'OKED'|'TN VED'|'KPVED'|'ENSTRU',value:string|number|boolean|null|undefined)=>{const text=value===null||value===undefined||value===''?l('unspecified'):typeof value==='boolean'?l(value?'yes':'no'):String(value);pdf.text(`${key in labels?l(key as Key):key}: ${text}`,{lineGap:2});};
    const list=(key:Key|'OKED'|'KPVED',values:readonly(string|null|undefined)[])=>row(key,values.filter(v=>v!==null&&v!==undefined&&v!=='').join(' | ')||null);
    const file=(key:Key,value:FileView|null|undefined)=>row(key,value?`${value.originalName??l('unspecified')}${value.byteSize===null?'':` (${value.byteSize} B)`} - ${l(value.canDownload&&value.contentAvailable?'downloadable':'unavailable')}`:null);
    const files=(key:Key,values:readonly FileView[])=>{if(!values.length)row(key,l('empty'));else values.forEach(value=>file(key,value));};
    const contact=(value:{fullName:string|null;position:string|null;email:string|null;phone:string|null})=>{row('fullName',value.fullName);row('position',value.position);row('contactEmail',value.email);row('companyPhone',value.phone);};
    const siteName=(id:string|null)=>{const site=s.main_information.sites.find(site=>site.identityId===id);return site?[ref(s.main_information.regions.find(r=>r.id===site.regionId))??site.regionCode,site.city,site.address].filter(Boolean).join(' | '):null;};
    pdf.fontSize(19).text(companyName,{lineGap:4}).moveDown(0.6).fontSize(9.5);
    row('BIN',company.bin);row('profileRegisteredAt',company.profileRegisteredAt);row('verifiedAt',company.verifiedAt);row('updateStatus',l(company.updateStatus));
    row('pendingChanges',company.pendingChanges);row('tier',company.tier.replace('tier_',''));row('siteSurveyed',company.siteSurveyed);row('worksWithCount',company.worksWithCount);
    if(company.diligence){row('checkedOn',company.diligence.checkedOn);row('enhancedDone',company.diligence.enhancedDone);}
    if(company.siteSurvey){row('visitStartedOn',company.siteSurvey.visitStartedOn);row('visitEndedOn',company.siteSurvey.visitEndedOn);row('expiresOn',company.siteSurvey.expiresOn);file('surveyReport',company.siteSurvey.report);}
    if(company.focalPoint){heading('focalPoint');contact(company.focalPoint);}
    if(company.tier3Products!==undefined){heading('tier3Products');list('products',company.tier3Products.map(p=>locale==='en'?p.nameEn??p.nameRu:p.nameRu??p.nameEn));}
    heading('main_information',1);const main=s.main_information,legal=main.legalInformation;
    row('legalName',legal.legalName);row('englishName',company.suppliedNameEn);
    for(const key of ['legalForm','directorFullName','stateRegisteredOn','legalAddress'] as const)row(key,legal[key]);
    list('founders',legal.founders);list('OKED',legal.oked.map(v=>[v.code,v.name].filter(Boolean).join(' - ')));
    row('website',main.website);row('contactEmail',main.contactEmail);row('companyPhone',main.companyPhone);row('registered',main.registry.registered);row('firstInclusionOn',main.registry.firstInclusionOn);
    if(!main.sites.length)row('site',l('empty'));main.sites.forEach((site,i)=>{row('site',i+1);row('region',ref(main.regions.find(r=>r.id===site.regionId))??site.regionCode);row('city',site.city);row('address',site.address);});
    heading('contacts',2);if(!s.contacts.contacts.length)row('contacts',l('empty'));s.contacts.contacts.forEach(value=>{contact(value);row('role',ref(value.role));pdf.moveDown(0.3);});
    heading('personnel',3);for(const key of ['managersCount','engineersCount','productionWorkersCount','nonresidentCount','totalHeadcount'] as const)row(key,s.personnel[key]);
    if(s.personnel.citizenCount!=null)row('citizenCount',s.personnel.citizenCount);
    if(s.personnel.citizenSharePct!=null)row('citizenSharePct',s.personnel.citizenSharePct);
    files('organisationCharts',s.personnel.organisationCharts);files('cvs',s.personnel.cvs);
    heading('products',4);if(!s.products.lines.length)row('products',l('empty'));
    s.products.lines.forEach((product,i)=>{row('product',i+1);row('englishName',product.nameEn);row('nameRu',product.nameRu);const type=s.products.selectedReferences.commodityTypes.find(t=>t.id===product.commodityTypeId);row('group',ref(type?.group));row('type',ref(type));row('TN VED',product.tnVedCode);list('KPVED',product.kpved.map(v=>[v.code,v.sourceName].filter(Boolean).join(' - ')));const unit=s.products.selectedReferences.units.find(u=>u.id===product.capacityUnitId);row('capacity',product.capacityQuantity===null?product.capacityText:[product.capacityQuantity,ref(unit)].filter(Boolean).join(' '));row('inCountryValueShare',product.inCountryValueShare);row('ENSTRU',product.enstruCode);row('enstruName',product.enstruName);row('unifiedRegisterRegistrationNumber',product.unifiedRegisterRegistrationNumber);row('unifiedRegisterActive',product.unifiedRegisterActive);row('unifiedRegisterIncludedOn',product.unifiedRegisterIncludedOn);row('site',siteName(product.productionSiteIdentityId));list('certificates',product.certificateIdentityIds.map(certificateName));row('note',product.note);pdf.moveDown(0.4);});file('extract',s.products.extract);
    heading('production',5);row('areaSqm',s.production.areaSqm);row('workshopCount',s.production.workshopCount);row('utilisationPercent',s.production.utilisationPercent);list('processes',s.production.processes.map(ref));files('photos',s.production.photos);if(!s.production.equipment.length)row('equipment',l('empty'));s.production.equipment.forEach(e=>{row('equipment',e.name);row('type',ref(e.type));row('quantity',e.quantity);file('photo',e.photo);list('products',e.productIdentityIds.map(productName));});
    heading('certificates',6);if(!s.certificates.certificates.length)row('certificates',l('empty'));s.certificates.certificates.forEach(c=>{row('certificates',ref(c.certificateType)??c.customTypeName);row('category',c.group?l(c.group==='company'?'companyCategory':c.group==='product'?'productCategory':'otherCategory'):null);row('number',c.number);row('issuingBody',c.issuingBody);row('issuedOn',c.issuedOn);row('expiresOn',c.expiresOn);row('validity',l(c.validity));row('verified',l(c.verified?'verified':'unverified'));file('file',c.file);pdf.moveDown(0.4);});
    heading('documents',7);if(!s.documents.documents.length)row('documents',l('empty'));s.documents.documents.forEach(d=>{row('documents',ref(d.documentType)??d.customName);row('verified',l(d.verified?'verified':'unverified'));file('file',d.file);});
    const pages=pdf.bufferedPageRange();for(let page=pages.start;page<pages.start+pages.count;page++){pdf.switchToPage(page);const bottom=pdf.page.margins.bottom;pdf.page.margins.bottom=0;pdf.fontSize(8).fillColor('#5A6D78').text(`IMBC | ${l('page')} ${page+1} / ${pages.count}`,42,pdf.page.height-30,{width:pdf.page.width-84,lineBreak:false,align:'right'});pdf.page.margins.bottom=bottom;}pdf.end();
  });
}
