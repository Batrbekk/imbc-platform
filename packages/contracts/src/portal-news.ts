import { z } from 'zod';
/** Opt-in list representation. Old tabs parse the default JSON with a strict schema. */
export const PORTAL_NEWS_FACETS_MEDIA = 'application/vnd.imbc.news-facets+json';
export const PORTAL_NEWS_CATEGORIES = ['audits', 'products', 'company'] as const;
export const PORTAL_NEWS_TRIGGERS = [
  'manual',
  'profile',
  'products',
  'site',
  'agar',
  'project',
  'forecast',
  'str',
] as const;
export const PORTAL_NEWS_TARGETS = ['about', 'products', 'docs'] as const;
const uuid = z.uuid(),
  category = z.enum(PORTAL_NEWS_CATEGORIES),
  state = z.enum(['published', 'hidden']),
  trigger = z.enum(PORTAL_NEWS_TRIGGERS);
const localized = (n: number) =>
  z.strictObject({
    kk: z.string().trim().min(1).max(n),
    ru: z.string().trim().min(1).max(n),
    en: z.string().trim().min(1).max(n),
  });
const values = <T extends z.ZodType<string>>(v: T) =>
  z
    .union([v, z.array(v).max(100)])
    .transform((x) => (Array.isArray(x) ? [...new Set(x)] : [x]))
    .optional()
    .default([]);
const cursor = z
  .string()
  .max(100)
  .refine((v) => {
    const p = v.split('~');
    return p.length === 2 && z.iso.datetime({ offset: true }).safeParse(p[0]).success && uuid.safeParse(p[1]).success;
  });
export const portalNewsQuery = z
  .strictObject({
    q: z.string().trim().max(256).default(''),
    language: z.enum(['kk', 'ru', 'en']).default('kk'),
    category: values(category),
    /** «Тип событий» ленты (сверка с прототипом 07.12.2026): варианты фильтра — типы, которые показывает лента. */
    trigger: values(trigger),
    company: values(uuid),
    cursor: cursor.optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    offset: z.coerce.number().int().min(0).max(2_000_000).default(0),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .refine((x) => (!x.from || !x.to || x.from <= x.to) && (!x.cursor || x.offset === 0));
/** B-24: a repeated query key is a list; absent means «any». */
const facet = <T extends readonly [string, ...string[]]>(values: T) =>
  z.preprocess((v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]), z.array(z.enum(values)).max(values.length));
export const portalNewsAdminQuery = z.strictObject({
  language: z.enum(['kk', 'ru', 'en']).default('kk'),
  q: z.string().trim().max(256).default(''),
  // B-24 (дизайнер, 06.12.2026): «Источник» and «Видимость» facets — AND between them, OR inside one.
  source: facet(['manual', 'auto'] as const),
  state: facet(['published', 'hidden'] as const),
  offset: z.coerce.number().int().min(0).max(2_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
const time = z.iso.datetime({ offset: true }),
  company = z.strictObject({ id: uuid, name: z.string() });
export const portalNewsEntry = z.strictObject({
  projectId: uuid.optional(),
  id: uuid,
  category,
  trigger,
  source: z.enum(['manual', 'auto']),
  company: company.nullable(),
  target: z.enum(PORTAL_NEWS_TARGETS).nullable(),
  title: z.string(),
  body: z.string(),
  publishedAt: time,
});
export const portalNewsList = z.strictObject({
  items: z.array(portalNewsEntry),
  total: z.int().min(0),
  offset: z.int().min(0),
  limit: z.int().positive(),
  nextCursor: cursor.nullable(),
  companies: z.array(company),
  categories: z.array(category),
  /** Типы событий доступной ленты — варианты фильтра «Тип события»; у прежнего сервера ключа нет. */
  triggers: z.array(trigger).optional(),
});
export const portalNewsWrite = z
  .strictObject({
    title: localized(240),
    body: localized(10000),
    category,
    state,
    profileId: uuid.nullable().default(null),
    target: z.enum(PORTAL_NEWS_TARGETS).nullable().default(null),
  })
  .refine((x) => !x.target || x.profileId !== null);
export const portalNewsEditorialEntry = z.strictObject({
  id: uuid,
  category,
  trigger,
  source: z.enum(['manual', 'auto']),
  state,
  profileId: uuid.nullable(),
  companyName: z.string().nullable(),
  target: z.enum(PORTAL_NEWS_TARGETS).nullable(),
  title: localized(240),
  body: localized(10000),
  publishedAt: time.nullable(),
  updatedAt: time,
  version: z.int().positive(),
});
export const portalNewsEditorialList = z.strictObject({
  items: z.array(portalNewsEditorialEntry),
  total: z.int().min(0),
  offset: z.int().min(0),
  limit: z.int().positive(),
});
export type PortalNewsEntry = z.infer<typeof portalNewsEntry>;
export type PortalNewsList = z.infer<typeof portalNewsList>;
export type PortalNewsEditorialEntry = z.infer<typeof portalNewsEditorialEntry>;
export type PortalNewsEditorialList = z.infer<typeof portalNewsEditorialList>;
export type PortalNewsWrite = z.infer<typeof portalNewsWrite>;
export type PortalNewsQuery = z.infer<typeof portalNewsQuery>;

/**
 * News digest of the operator (OP-07 prototype: «Дайджест новостей», «Сразу / Еженедельно / Ежемесячно»).
 * The page and email preferences are distinct. Mail requires an explicit opt-in.
 */
export const PORTAL_NEWS_DIGEST_FREQUENCIES = ['immediate', 'weekly', 'monthly'] as const;
const digestFrequency = z.enum(PORTAL_NEWS_DIGEST_FREQUENCIES);
export const portalNewsDigest = z.strictObject({
  emailEnabled: z.boolean().default(false),
  enabled: z.boolean(),
  frequency: digestFrequency,
  /** 0 — the default of the approved design (on, weekly), not saved yet. */
  version: z.int().nonnegative(),
  /** The previous calendar week (Monday–Sunday) or month in Asia/Almaty; null when off or «Сразу». */
  period: z.strictObject({ from: z.iso.date(), to: z.iso.date() }).nullable(),
});
export const portalNewsDigestWrite = z.strictObject({
  emailEnabled: z.boolean().optional(),
  enabled: z.boolean(),
  frequency: digestFrequency,
  expectedVersion: z.int().nonnegative(),
});
export type PortalNewsDigest = z.infer<typeof portalNewsDigest>;
export type PortalNewsDigestFrequency = (typeof PORTAL_NEWS_DIGEST_FREQUENCIES)[number];
