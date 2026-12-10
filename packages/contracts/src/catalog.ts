import { z } from 'zod';
import { COMMODITY_GROUPS, PROFILE_TIERS, UPDATE_STATUSES, type OrganizationType, type Role } from './enums.js';
import { legalFormFieldSchema } from './legal-form.js';
import { IMBC_ASSESSMENT_BAND_KEYS, imbcAssessmentDistributionSchema } from './imbc-assessment.js';

/** OP-01: opt-in response metadata for clients with the new strict catalogue schema. */
export const CATALOG_TIER_MATCH_HEADER = 'x-imbc-tier-match';
export const CATALOG_AGAR_ROSTER_HEADER = 'x-imbc-agar-roster';
/** OPR-31…34: the overview omits its filter-independent AGAR summary (`agar`) when this header is `omit`. */
export const CATALOG_OVERVIEW_ROSTER_HEADER = 'x-imbc-overview-roster';
/** OPR-04: are the group and type selected on a single product or anywhere on the same producer? */
export const catalogProductMatchSchema = z.enum(['independent','same-product']);
export type CatalogProductMatch = z.infer<typeof catalogProductMatchSchema>;

export const CATALOG_DOWNLOAD_CONTEXT_HEADER = 'x-imbc-catalog-context';
/** A request precondition, never a credential or a substitute for the persisted policy. */
export const catalogDownloadContext = (user: {
  id: string;
  organizationId: string;
  role: Role;
  organizationType: OrganizationType;
}) => [user.id, user.organizationId, user.role, user.organizationType].join(':');

/**
 * Фильтры каталога (OPR-02, OPR-03). Значения живут в адресе страницы (OPR-05, D-21):
 * один и тот же объект парсится в web (React + Vite SPA, nuqs) и в API (query string).
 * Между фильтрами — AND, внутри одного фильтра — OR (OPR-04).
 */
export const csv = <T extends z.ZodType>(item: T) =>
  z.preprocess((value) => {
    if (value === undefined || value === null || value === '') return undefined;
    if (Array.isArray(value)) return value.flatMap((v) => String(v).split(','));
    return String(value).split(',');
  }, z.array(item).optional());

const boolish = z.preprocess((value) => {
  if (value === undefined || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  return value;
}, z.boolean().optional());

export const AGAR_PROGRAM_STATUSES = [
  'under_assessment', 'recommendations_issued', 'in_implementation', 'ceased',
] as const;

export const CATALOG_PRIVATE_WORK = ['cooperation', 'visits', 'notes'] as const;
/**
 * «Регион не указан» в фильтре «Регион» каталога (прототип: значение региона компании без области, `shared-views.js`).
 * Значение фильтра, а не код справочника: отбирает видимые профили без региона площадки (OPR-02, OPR-04).
 */
export const CATALOG_REGION_UNSPECIFIED = 'none';
/** ABAY-OP-03b: query value for visible lines outside A–E. Never a stored dictionary group. */
export const CATALOG_GROUP_VALUES = [...COMMODITY_GROUPS, 'none'] as const;
export type CatalogGroupValue = (typeof CATALOG_GROUP_VALUES)[number];
/** OPR-04: one catalogue filter; older entries used Latin CT or Cyrillic СТ under Other. */
export const ST_KZ_CERTIFICATE = 'ST-KZ';
export const ST_KZ_CODES: readonly string[] = [ST_KZ_CERTIFICATE, 'CT-KZ', 'СТ-KZ', 'СТ-КЗ'];
export const isStKzCertificate = (code: string) => ST_KZ_CODES.includes(code.trim().toUpperCase());
/**
 * OP-02 (решение владельца 06.12.2026, сортировка как в прототипе `catalogueSortFields`): «Рекомендуемые» и шесть
 * столбцов таблицы. `verified_at` — прежнее значение старых ссылок и сохранённых подписок (NFR-06), в интерфейсе его нет.
 * Порядок считает сервер по проекции видимых профилей; unresponsive всегда ниже (UPD-04).
 */
export const CATALOG_SORTS = ['recommended', 'name', 'region', 'product', 'tier', 'certificates', 'fresh', 'verified_at'] as const;
export type CatalogSort = (typeof CATALOG_SORTS)[number];
export const CATALOG_SORT_DIRECTIONS = ['asc', 'desc'] as const;
/**
 * REV-04, таблица прав v1.4 (SME — все профили): «Статус профиля» в каталоге сотрудника IMBC, значения прототипа
 * (`moderation`). Только для ролей, читающих все профили; оператору и наблюдателю сервер отвечает 403 (GEN-08).
 */
export const CATALOG_PROFILE_STATUSES = ['under_review', 'pending_changes', 'returned', 'verified', 'draft'] as const;
export type CatalogProfileStatus = (typeof CATALOG_PROFILE_STATUSES)[number];

export const catalogFilterFields = {
    /** Operator-only selection. No private field is included in catalogue rows or exports. */
    work: csv(z.enum(CATALOG_PRIVATE_WORK)),
    /** Explicitly narrow a staff catalogue to the same published facts as its dashboard. */
    register: z.enum(['published','unpublished']).optional(),
    profileStatus: csv(z.enum(CATALOG_PROFILE_STATUSES)),
    // Обычные фильтры
    q: z.string().trim().max(200).optional(),
    region: csv(z.string().max(32)),
    group: csv(z.enum(CATALOG_GROUP_VALUES)),
    type: csv(z.string().max(64)),
    cert: csv(z.string().max(64)),
    surveyed: boolish,
    tier: csv(z.enum(PROFILE_TIERS)),
    /** Tier 3 is an exact verified product qualification, outside PROFILE_TIERS. */
    productTier3: boolish,
    agarYear: z.coerce.number().int().min(2000).max(9999).optional(),
    agarStatus: z.enum(AGAR_PROGRAM_STATUSES).optional(),
    // Расширенные фильтры
    tnved: z
      .string()
      .regex(/^\d{1,10}$/)
      .optional(),
    kpved: z
      .string()
      .regex(/^[\d.]{1,12}$/)
      .optional(),
    oked: csv(z.string().max(16)),
    worksWith: csv(z.coerce.number().int().min(0).max(3)),
    headcountMin: z.coerce.number().int().min(0).optional(),
    headcountMax: z.coerce.number().int().min(0).optional(),
    certValidUntil: z.iso.date().optional(),
    certAnyStatus: boolish,
    unifiedRegister: boolish,
    verifiedFrom: z.iso.date().optional(),
    verifiedTo: z.iso.date().optional(),
    updateStatus: csv(z.enum(UPDATE_STATUSES)),
    /**
     * «Проверка Adata» прототипа (`catalogueAdata`): есть ли у компании опубликованный отчёт Due Diligence (Adata).
     * Решение владельца 30.11.2026 (delta v1.4, вместо IMBC-09/OPR-12): фильтр по результату проверки открыт всем
     * читателям каталога. Pull API и плановые выгрузки его не принимают (в прототипе этих каналов нет).
     */
    adata: z.enum(['yes', 'no']).optional(),
    /**
     * «e-Ondiris» прототипа (`subKeys` подписки, `catalogueExtraConditions` каталога): «Есть данные» / «Нет данных».
     * Условие — отметка реестра e-Ondiris в проекции видимых профилей (`catalog_visible.unified_register`), та же, что
     * плашка «Данные e-Ondiris» на странице компании. Открыто всем читателям каталога, как «Единый реестр» (OPR-03, OPR-15).
     */
    eondiris: z.enum(['yes', 'no']).optional(),
    /**
     * «Оценка IMBC» (просьба IMBC 03.12.2026, B12): диапазон текущей оценки завода. Отбор раскрывает, у кого какая оценка,
     * поэтому его принимают только роли с `imbc_assessment.filter` (GEN-08); Pull API и плановые выгрузки — никогда.
     */
    assessment: csv(z.enum(IMBC_ASSESSMENT_BAND_KEYS)),
    // Выдача
    /** Умолчание API прежнее (`name`, Pull API и подписки — NFR-06); каталог в интерфейсе передаёт `recommended` явно. */
    sort: z.enum(CATALOG_SORTS).default('name'),
    /** Направление выбранной сортировки; без него — по возрастанию (`verified_at` — по убыванию, как раньше). */
    dir: z.enum(CATALOG_SORT_DIRECTIONS).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
};

const catalogFilterObject = z.object(catalogFilterFields);
export const validateCatalogRanges = (
  filter: z.infer<typeof catalogFilterObject>,
  context: z.RefinementCtx,
) => {
    if (filter.work && new Set(filter.work).size !== filter.work.length)
      context.addIssue({code:'custom',path:['work'],message:'Duplicate private work selection'});
    if (filter.agarStatus && filter.agarYear === undefined)
      context.addIssue({ code: 'custom', path: ['agarYear'], message: 'agarYear is required with agarStatus' });
    if (
      filter.headcountMin !== undefined &&
      filter.headcountMax !== undefined &&
      filter.headcountMin > filter.headcountMax
    )
      context.addIssue({
        code: 'custom',
        path: ['headcountMax'],
        message: 'Maximum headcount must not be below minimum',
      });
    if (filter.verifiedFrom && filter.verifiedTo && filter.verifiedFrom > filter.verifiedTo)
      context.addIssue({ code: 'custom', path: ['verifiedTo'], message: 'End date must not precede start date' });
};

export const catalogFilterSchema = catalogFilterObject.superRefine(validateCatalogRanges);

export type CatalogFilter = z.infer<typeof catalogFilterSchema>;

/** Строка результата поиска (OPR-06). */
export const catalogItemSchema = z.object({
  profileId: z.uuid(),
  bin: z.string(),
  nameEn: z.string(),
  nameRu: z.string(),
  /** Delta v1.4: короткая форма собственности (код), отдельной колонкой рядом с названием. */
  legalForm: legalFormFieldSchema,
  region: z.string(),
  regions: z.array(z.string()).optional(),
  profileStatus: z.string().optional(),
  view: z.enum(['public','internal']).optional(),
  commodityGroups: z.array(z.enum(COMMODITY_GROUPS)),
  tier3Match: z.object({nameRu:z.string().nullable(),nameEn:z.string().nullable()}).nullable().optional(),
  mainTnved: z.string().nullable(),
  certificateTypes: z.array(z.string()),
  siteSurveyed: z.boolean(),
  tier: z.enum(PROFILE_TIERS),
  verifiedAt: z.string().nullable(),
  updateStatus: z.enum(UPDATE_STATUSES),
  pendingChanges: z.boolean(),
  worksWithCount: z.number().int().min(0).max(3),
});
export type CatalogItem = z.infer<typeof catalogItemSchema>;

const agarRoster = z.strictObject({ year: z.number().int().min(2000).max(9999), loaded: z.boolean() }).optional();
export const catalogPageSchema = z.object({
  agarRoster,
  items: z.array(catalogItemSchema),
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
});
export type CatalogPage = z.infer<typeof catalogPageSchema>;
export const internalCatalogItemSchema = catalogItemSchema.extend({view:z.literal('internal'),profileStatus:z.string(),regions:z.array(z.string()),
  tier:z.enum(PROFILE_TIERS).nullable(),siteSurveyed:z.boolean().nullable(),nameEn:z.string().nullable(),updateStatus:z.enum(UPDATE_STATUSES).nullable(),verifiedAt:z.iso.datetime().nullable(),published:z.boolean()}).strict();
export const internalCatalogPageSchema=z.strictObject({agarRoster,contractVersion:z.literal(2),view:z.literal('internal'),items:z.array(internalCatalogItemSchema),total:z.number().int().nonnegative(),
  page:z.number().int().positive(),pageSize:z.number().int().positive()});
export type InternalCatalogPage=z.infer<typeof internalCatalogPageSchema>;
/** Сводка продукции в строке публичной выдачи (OPR-06): первая верифицированная линия, её тип товара и число линий. Читается из проекции. */
export const catalogProductSummarySchema = z.strictObject({
  count: z.number().int().nonnegative(),
  first: z.strictObject({
    nameRu: z.string().nullable(),
    nameEn: z.string().nullable(),
    commodityType: z.strictObject({
      code: z.string(),
      names: z.strictObject({ kk: z.string().nullable(), ru: z.string().nullable(), en: z.string().nullable() }),
    }).nullable(),
  }).nullable(),
});
export type CatalogProductSummary = z.infer<typeof catalogProductSummarySchema>;
export const catalogPublicItemSchema=catalogItemSchema.extend({view:z.literal('public'),regions:z.array(z.string()),verifiedAt:z.iso.datetime(),productSummary:catalogProductSummarySchema.optional()}).strict();
export const catalogPublicPageSchema=z.strictObject({agarRoster,contractVersion:z.literal(2),view:z.literal('public'),items:z.array(catalogPublicItemSchema),total:z.number().int().nonnegative(),page:z.number().int().positive(),pageSize:z.number().int().positive()});
/** Current responses are discriminated before parsing historical fixtures; old reads cannot infer internal capability. */
export const catalogSearchReadSchema=z.discriminatedUnion('view',[catalogPublicPageSchema,internalCatalogPageSchema]);
export const catalogLegacyFixtureSchema=catalogPageSchema.omit({agarRoster:true}).strict();


const count = z.number().int().min(0);

/**
 * Дашборд видимых верифицированных производителей (OPR-31…35). Счётчики по статусу
 * актуальности включают все три статуса, unresponsive тоже остаётся на карте (OPR-33, UPD-06).
 * Счётчики по тиру — уровень компании (OPR-32, IMBC-22); tier_3 — выбор эксперта (решение владельца 30.11.2026),
 * у прежнего кеша и прежнего сервера ключа нет.
 */
export const dashboardSchema = z.object({
  total: count,
  byRegion: z.array(z.object({ region: z.string(), count })),
  byCommodityGroup: z.array(z.object({ group: z.enum(COMMODITY_GROUPS), count })),
  siteSurveyed: count,
  unifiedRegister: count,
  updateStatus: z.object({ active: count, outdated: count, unresponsive: count }),
  tier: z.object({ tier_1: count, tier_2: count, tier_3: count.optional() }),
  /** Профили без региона площадки (вариант «Регион не указан» фильтра каталога); у прежнего сервера и кеша ключа нет. */
  unknownRegionCount: count.optional(),
  generatedAt: z.iso.datetime(),
});
export type Dashboard = z.infer<typeof dashboardSchema>;

export const catalogOverviewSchema = dashboardSchema.extend({
  // Absent on older servers; never infer this from memberships of multi-region profiles.
  production: z.object({
    products: count,
    groups: z.array(z.object({ group: z.enum(COMMODITY_GROUPS), count })),
    // A type counts distinct manufacturers; group and product totals count verified product positions.
    types: z.array(z.object({
      code: z.string(),
      group: z.enum(COMMODITY_GROUPS).nullable(),
      label: z.string(),
      count,
    })),
  }),
  tier3Manufacturers: count.optional(),
  /** «Оценка IMBC»: заводы выборки по пяти диапазонам; у прежнего сервера ключа нет. */
  assessment: imbcAssessmentDistributionSchema.optional(),
  agar: z.object({
    year: z.number().int(),
    total: count,
    counts: z.object({
      under_assessment: count,
      recommendations_issued: count,
      in_implementation: count,
      ceased: count,
    }),
  }).optional(),
});
export type CatalogOverview = z.infer<typeof catalogOverviewSchema>;

/**
 * Commodity types offered by at least one current catalogue profile (OPR-02): filter choices follow the prototype rule
 * `unique(companies.flatMap(products.type))` — a dictionary value without a published product is not a choice, and a
 * retired dictionary value never is (DATA-04).
 */
export const catalogCommodityTypesSchema = z.object({ codes: z.array(z.string()) });
export type CatalogCommodityTypes = z.infer<typeof catalogCommodityTypesSchema>;

/** Сериализация фильтров в query string (для API-клиента и ссылок в письмах). */
export function catalogFilterToSearchParams(filter: Partial<CatalogFilter>): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filter)) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) {
      if (value.length > 0) params.set(key, value.join(','));
    } else {
      params.set(key, String(value));
    }
  }
  return params;
}
