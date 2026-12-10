import type { Locale } from '@imbc/contracts';
import type { CATALOG_EXPORT_COLUMNS } from './catalog-export.js';

type Column = typeof CATALOG_EXPORT_COLUMNS[number];
type Copy = readonly [ru: string, kk: string, en: string];
const index = { ru: 0, kk: 1, en: 2 } as const;
const labels: Record<Column, Copy> = {
  bin: ['БИН','БСН','BIN'],
  company_name_en: ['Название компании на английском','Компанияның ағылшынша атауы','Company name in English'],
  company_legal_name: ['Основное наименование компании','Компанияның негізгі атауы','Registered company name'],
  legal_form: ['Организационно-правовая форма','Ұйымдық-құқықтық нысаны','Legal form'],
  production_region: ['Регион производства','Өндіріс өңірі','Production region'],
  production_city: ['Город производства','Өндіріс қаласы','Production city'],
  legal_address: ['Юридический адрес','Заңды мекенжайы','Registered address'],
  production_address: ['Адрес производства','Өндіріс мекенжайы','Production address'],
  website: ['Сайт','Веб-сайт','Website'],
  company_contact_email: ['Электронная почта компании','Компанияның электрондық поштасы','Company email'],
  company_phone: ['Телефон компании','Компанияның телефоны','Company phone'],
  focal_point_name: ['Контактное лицо','Байланыс тұлғасы','Contact person'],
  focal_point_position: ['Должность контактного лица','Байланыс тұлғасының лауазымы','Contact position'],
  focal_point_email: ['Электронная почта контактного лица','Байланыс тұлғасының электрондық поштасы','Contact email'],
  focal_point_phone: ['Телефон контактного лица','Байланыс тұлғасының телефоны','Contact phone'],
  oked_codes: ['Коды ОКЭД','ЭҚЖЖ кодтары','Economic activity codes (OKED)'],
  commodity_group: ['Товарная группа','Тауар тобы','Commodity group'],
  commodity_type: ['Вид продукции','Өнім түрі','Commodity type'],
  product_name_en: ['Название продукции на английском','Өнімнің ағылшынша атауы','Product name in English'],
  product_name_ru: ['Название продукции на русском','Өнімнің орысша атауы','Product name in Russian'],
  tn_ved_code: ['Код ТН ВЭД','СЭҚ ТН коды','Commodity code (TN VED)'],
  kpved_codes: ['Коды КПВЭД','ЭҚТӨЖ кодтары','Product classification codes (KPVED)'],
  production_capacity: ['Производственная мощность','Өндірістік қуат','Production capacity'],
  workshop_count: ['Количество цехов','Цех саны','Workshops'],
  utilisation_percent: ['Загрузка мощностей, %','Қуатты пайдалану, %','Capacity utilisation, %'],
  total_headcount: ['Численность персонала','Қызметкерлер саны','Total employees'],
  certificates: ['Сертификаты','Сертификаттар','Certificates'],
  site_surveyed: ['Площадка обследована IMBC','Алаңды IMBC тексерді','Site surveyed by IMBC'],
  last_site_visit_on: ['Дата последнего обследования','Соңғы тексеру күні','Last site survey date'],
  profile_tier: ['Уровень компании','Компания деңгейі','Company tier'],
  product_tier_3: ['Продукция уровня Tier 3','Tier 3 деңгейіндегі өнім','Tier 3 product'],
  unified_register_registered: ['В едином реестре','Бірыңғай тізілімде','In unified register'],
  works_with_major_count: ['Количество крупных операторов-партнёров','Серіктес ірі операторлар саны','Major operator partners'],
  verified_at: ['Дата проверки IMBC','IMBC тексеру күні','Verified by IMBC on'],
  due_diligence_checked_on: ['Дата Due Diligence','Due Diligence күні','Due diligence date'],
  pending_changes: ['Есть изменения на проверке','Тексерістегі өзгерістер бар','Changes pending review'],
};
export const exportColumnLabel = (column: Column, locale: Locale) => labels[column][index[locale]];
export const exportBoolean = (value: boolean, locale: Locale) => (value ? ['Да','Иә','Yes'] as const : ['Нет','Жоқ','No'] as const)[index[locale]];
export const exportTierLabel = (value: string, locale: Locale) => {
  const level = { tier_1: '1', tier_2: '2', tier_3: '3' }[value];
  return level ? { ru: 'Тир '+level, kk: level+'-тир', en: 'Tier '+level }[locale] : value;
};
