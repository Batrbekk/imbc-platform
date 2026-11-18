import {
  catalogFilterSchema,
  catalogItemSchema,
  companyPageSchema,
  computeBinCheckDigit,
  dashboardSchema,
  normalizeCompanyName,
  ROLES,
  type UpdateStatus,
} from '@imbc/contracts';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProblemException } from '../src/common/problem.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import { CatalogService } from '../src/modules/catalog/catalog.service.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

/** Контактное лицо «Альфы» в card: его видят роли с focal_point.read, наблюдатель — нет (GEN-13). */
const FOCAL_POINT = {
  fullName: 'Айгерим Сапарова',
  position: 'Коммерческий директор',
  email: 'focal@alfa.demo.local',
  phone: '+7 701 000 00 01',
};

/**
 * Семь видимых профилей проекции. Названия и даты подобраны так, что без правила UPD-04 unresponsive шли бы первыми.
 * Две «Дельты» совпадают по названию, дате верификации, региону и статусу: при любой сортировке их разделяет
 * только profile_id (OPR-01). Вторая вставляется позже, но её profile_id меньше: без ключа profile_id
 * порядок вставки поставил бы их наоборот.
 */
const DELTA = { first: '00000000-0000-4000-8000-000000000002', second: '00000000-0000-4000-8000-000000000001' };

const COMPANIES: {
  name: string;
  region: string;
  status: UpdateStatus;
  surveyed: boolean;
  daysAgo: number;
  id?: string;
}[] = [
  { name: 'Альфа', region: 'KZ-ATY', status: 'active', surveyed: true, daysAgo: 30 },
  { name: 'Бета', region: 'KZ-MAN', status: 'outdated', surveyed: false, daysAgo: 20 },
  { name: 'Гамма', region: 'KZ-ATY', status: 'active', surveyed: false, daysAgo: 10 },
  { name: 'Дельта', region: 'KZ-ATY', status: 'active', surveyed: false, daysAgo: 15, id: DELTA.first },
  { name: 'Дельта', region: 'KZ-ATY', status: 'active', surveyed: false, daysAgo: 15, id: DELTA.second },
  { name: 'Аааа Первая', region: 'KZ-AKM', status: 'unresponsive', surveyed: true, daysAgo: 1 },
  { name: 'Яяя', region: 'KZ-ZAP', status: 'unresponsive', surveyed: false, daysAgo: 40 },
];

function bin(seed: number): string {
  for (let i = 0; i < 100; i++) {
    const head = `2511${String(seed * 100 + i).padStart(7, '0')}`;
    const digit = computeBinCheckDigit(head);
    if (digit !== null) return `${head}${digit}`;
  }
  throw new Error('не удалось подобрать БИН');
}

describe.skipIf(!process.env.TEST_DATABASE_URL)('каталог и дашборд на проекции catalog_visible', () => {
  vi.setConfig({ testTimeout: 30000 });
  let pool: pg.Pool;
  let db: Database;
  const valkey = { get: vi.fn(), set: vi.fn() };
  let catalog: CatalogService;
  let workflow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>;
  const verifiedRevisionIds = new Map<string, Record<string, string>>();
  /** profile_id каждой строки COMPANIES, в том же порядке. */
  const profileIds: string[] = [];
  /** Верифицированный профиль, которого нет в проекции. */
  let outsideId: string;

  async function manufacturer(seed: number, name: string, status: UpdateStatus, verifiedAt: Date, id?: string) {
    const [org] = await db
      .insert(schema.organizations)
      .values({ type: 'manufacturer', name, bin: bin(seed) })
      .returning();
    const [profile] = await db
      .insert(schema.manufacturerProfiles)
      .values({
        id,
        organizationId: org!.id,
        status: 'draft',
        updateStatus: status,
        verifiedAt,
        completenessPct: 100,
      })
      .returning();
    return { org: org!, profile: profile! };
  }

  beforeAll(async () => {
    pool = openTestPool();
    await resetDatabase(pool);
    await migrateThrough(pool);
    db = drizzle(pool, { schema, casing: 'snake_case' });
    workflow = await createVerifiedFixtureWorkflow(pool);

    // Одна точка отсчёта: у одинаковых daysAgo одинаковый verified_at.
    const now = Date.now();
    for (const [i, c] of COMPANIES.entries()) {
      const verifiedAt = new Date(now - c.daysAgo * 86_400_000);
      const { org, profile } = await manufacturer(i + 1, c.name, c.status, verifiedAt, c.id);
      profileIds.push(profile.id);
      const graph = await seedSubmissionProfile(pool, { profile: profile.id, org: org.id });
      await workflow.verify(graph);
      await workflow.green(graph);
      if (c.surveyed) await workflow.addSurvey(graph);
      verifiedRevisionIds.set(profile.id, graph.revisions);
      // Query metadata keeps deliberate ties/counts; all seven companies have real publication proof.
      await db
        .update(schema.manufacturerProfiles)
        .set({ updateStatus: c.status, verifiedAt })
        .where(eq(schema.manufacturerProfiles.id, profile.id));
      await db
        .update(schema.catalogVisible)
        .set({
          bin: org.bin!,
          nameEn: c.name,
          nameRu: c.name,
          nameNormalized: normalizeCompanyName(c.name),
          region: c.region,
          commodityGroups: ['A'],
          commodityTypes: [],
          tnvedCodes: [],
          kpvedCodes: [],
          okedCodes: [],
          certificateTypes: [],
          certificatesValidUntil: {},
          siteSurveyed: c.surveyed,
          updateStatus: c.status,
          verifiedAt,
          card: { verifiedRevisionIds: graph.revisions },
        })
        .where(eq(schema.catalogVisible.profileId, profile.id));
    }
    // Верифицированный unresponsive-профиль, которого нет в проекции: каталог и дашборд его не видят.
    const outside = await manufacturer(COMPANIES.length + 1, 'Вне проекции', 'unresponsive', new Date());
    outsideId = outside.profile.id;
    await workflow.verify(await seedSubmissionProfile(pool, { profile: outsideId, org: outside.org.id }));
    await db
      .update(schema.manufacturerProfiles)
      .set({ updateStatus: 'unresponsive' })
      .where(eq(schema.manufacturerProfiles.id, outsideId));
    // Страница компании: у «Альфы» card нынешней формы и сертификаты, у «Гаммы» card прежней формы
    // ({ demo: true }), у остальных — без контактов. Точные revision pins сохранены во всех card.
    await db
      .update(schema.catalogVisible)
      .set({
        card: {
          verifiedRevisionIds: verifiedRevisionIds.get(idOf('Альфа'))!,
          companyPhone: '+7 700 000 00 01',
          companyEmail: 'info@alfa.demo.local',
          focalPoint: FOCAL_POINT,
        },
        certificateTypes: ['ISO 9001', 'API 6D'],
        certificatesValidUntil: { 'ISO 9001': '2027-11-12' },
        tnvedCodes: ['7308909809'],
        mainTnved: '7308909809',
        headcountTotal: 240,
      })
      .where(eq(schema.catalogVisible.profileId, idOf('Альфа')));
    await db
      .update(schema.catalogVisible)
      .set({ card: { demo: true, verifiedRevisionIds: verifiedRevisionIds.get(idOf('Гамма'))! } })
      .where(eq(schema.catalogVisible.profileId, idOf('Гамма')));
  }, 60000);

  beforeEach(() => {
    valkey.get.mockReset().mockResolvedValue(null);
    valkey.set.mockReset().mockResolvedValue('OK');
    catalog = new CatalogService(db, valkey as never);
  });

  afterAll(async () => {
    await workflow?.close();
    await pool?.end();
  });

  const names = (page: { items: { nameRu: string }[] }) => page.items.map((i) => i.nameRu);
  const tail = ['Аааа Первая', 'Яяя'];
  /** profile_id компании с единственным в фикстуре названием. */
  const idOf = (name: string) => profileIds[COMPANIES.findIndex((c) => c.name === name)]!;

  it.each(['name', 'verified_at', 'region'] as const)(
    'unresponsive остаётся в выдаче и идёт ниже active и outdated при сортировке %s (UPD-04, OPR-01, OPR-33)',
    async (sort) => {
      const page = await catalog.search(catalogFilterSchema.parse({ sort }), 'visible');
      expect(page.total).toBe(7);
      expect(page.items.map((i) => i.updateStatus).slice(5)).toEqual(['unresponsive', 'unresponsive']);
      expect(page.items.slice(0, 5).some((i) => i.updateStatus === 'unresponsive')).toBe(false);
    },
  );

  it('по названию: Альфа, Бета, Гамма, Дельта, Дельта, затем Аааа Первая, Яяя', async () => {
    const page = await catalog.search(catalogFilterSchema.parse({ sort: 'name' }), 'visible');
    expect(names(page)).toEqual(['Альфа', 'Бета', 'Гамма', 'Дельта', 'Дельта', ...tail]);
  });

  it.each([
    ['verified_at', ['Гамма', 'Дельта', 'Дельта', 'Бета', 'Альфа', ...tail]],
    ['region', ['Альфа', 'Гамма', 'Дельта', 'Дельта', 'Бета', ...tail]],
  ] as const)('сортировка %s внутри каждой группы сохраняет прежние ключи', async (sort, expected) => {
    const page = await catalog.search(catalogFilterSchema.parse({ sort }), 'visible');
    expect(names(page)).toEqual(expected);
  });

  it.each(['name', 'verified_at', 'region'] as const)(
    'при сортировке %s равные по всем ключам строки идут по возрастанию profile_id (OPR-01)',
    async (sort) => {
      const page = await catalog.search(catalogFilterSchema.parse({ sort }), 'visible');
      const deltas = page.items.filter((i) => i.nameRu === 'Дельта').map((i) => i.profileId);
      expect(deltas).toEqual([DELTA.second, DELTA.first]);
    },
  );

  it('порядок сохраняется между страницами; «Дельты» на границе страниц различаются по profile_id', async () => {
    const pages = [];
    for (const page of [1, 2, 3, 4]) {
      const result = await catalog.search(catalogFilterSchema.parse({ sort: 'name', page, pageSize: 2 }), 'visible');
      pages.push(result.items.map((i) => i.profileId));
    }
    expect(pages).toEqual([
      [idOf('Альфа'), idOf('Бета')],
      [idOf('Гамма'), DELTA.second],
      [DELTA.first, idOf('Аааа Первая')],
      [idOf('Яяя')],
    ]);
  });

  it.each(['name', 'verified_at', 'region'] as const)(
    'обход всех страниц при сортировке %s возвращает каждую компанию ровно один раз, ничья тоже (OPR-01)',
    async (sort) => {
      const seen: string[] = [];
      for (const page of [1, 2, 3, 4, 5]) {
        const result = await catalog.search(catalogFilterSchema.parse({ sort, page, pageSize: 2 }), 'visible');
        seen.push(...result.items.map((i) => i.profileId));
      }
      expect(seen).toHaveLength(COMPANIES.length);
      expect([...seen].sort()).toEqual([...profileIds].sort());
    },
  );

  it('дашборд считает все три статуса и оставляет unresponsive на карте (OPR-32, OPR-33)', async () => {
    const d = dashboardSchema.parse(await catalog.dashboard());
    expect(d.total).toBe(7);
    expect(d.updateStatus).toEqual({ active: 4, outdated: 1, unresponsive: 2 });
    expect(d.byRegion).toContainEqual({ region: 'KZ-AKM', count: 1 }); // регион только с unresponsive
    expect(d.byRegion).toHaveLength(4);
    expect(d.siteSurveyed).toBe(2);
    expect(d.byCommodityGroup).toEqual([{ group: 'A', count: 7 }]);
    expect(valkey.set).toHaveBeenCalledWith('dashboard:v2', expect.any(String), 'EX', 60);
  });

  it('фильтр tier_2 — только компании с обследованием; оба значения — все (OPR-02, OPR-04)', async () => {
    const byTier = async (tier: string) =>
      names(await catalog.search(catalogFilterSchema.parse({ tier, sort: 'name' }), 'visible'));
    expect(await byTier('tier_2')).toEqual(['Альфа', 'Аааа Первая']);
    expect(await byTier('tier_1')).toEqual(['Бета', 'Гамма', 'Дельта', 'Дельта', 'Яяя']);
    expect(await byTier('tier_1,tier_2')).toHaveLength(COMPANIES.length);
  });

  it('фильтр тира и региона сочетаются через AND (OPR-04)', async () => {
    // KZ-ATY в фикстуре: Альфа (обследована, tier_2), Гамма и две «Дельты» (tier_1).
    const page = await catalog.search(
      catalogFilterSchema.parse({ tier: 'tier_1', region: 'KZ-ATY', sort: 'name' }),
      'visible',
    );
    expect(page.items.map((i) => i.profileId)).toEqual([idOf('Гамма'), DELTA.second, DELTA.first]);
    expect(page.total).toBe(3);
  });

  it('тир не зависит от статуса актуальности', async () => {
    const page = await catalog.search(catalogFilterSchema.parse({ q: 'Аааа Первая' }), 'visible');
    expect(page.items.map(({ nameRu, updateStatus, tier }) => ({ nameRu, updateStatus, tier }))).toEqual([
      { nameRu: 'Аааа Первая', updateStatus: 'unresponsive', tier: 'tier_2' },
    ]);
  });

  it('тир есть в каждой строке результата (OPR-06)', async () => {
    const page = await catalog.search(catalogFilterSchema.parse({}), 'visible');
    expect(page.items).toHaveLength(COMPANIES.length);
    const tiers = Object.fromEntries(page.items.map((i) => [i.profileId, catalogItemSchema.parse(i).tier]));
    expect(tiers).toEqual(
      Object.fromEntries(COMPANIES.map((c, i) => [profileIds[i], c.surveyed ? 'tier_2' : 'tier_1'])),
    );
  });

  it('дашборд: счётчики по тирам (OPR-32)', async () => {
    const d = dashboardSchema.parse(await catalog.dashboard());
    expect(d.tier).toEqual({ tier_1: 5, tier_2: 2 });
  });

  it('кеш dashboard:v1 прежней формы не отдаётся', async () => {
    const legacy = JSON.stringify({
      total: 99,
      byRegion: [],
      byCommodityGroup: [],
      siteSurveyed: 0,
      unifiedRegister: 0,
      updateStatus: { active: 99, outdated: 0, inactive: 0 },
      generatedAt: new Date().toISOString(),
    });
    valkey.get.mockImplementation(async (key: string) => (key === 'dashboard:v1' ? legacy : null));

    const d = dashboardSchema.parse(await catalog.dashboard());

    expect(d.total).toBe(7);
    expect(d.updateStatus).toEqual({ active: 4, outdated: 1, unresponsive: 2 });
    expect(valkey.get.mock.calls).toEqual([['dashboard:v2']]);
  });

  it.each([
    ['не той формы (без tier)', JSON.stringify({ ...staleDashboard(), tier: undefined })],
    ['не JSON', '{"total": 99'],
  ])('кеш dashboard:v2 %s не отдаётся: счётчики из базы, запись кеша заменяется (OPR-32)', async (_case, payload) => {
    valkey.get.mockImplementation(async (key: string) => (key === 'dashboard:v2' ? payload : null));

    const d = dashboardSchema.parse(await catalog.dashboard());

    expect(d.total).toBe(7);
    expect(d.updateStatus).toEqual({ active: 4, outdated: 1, unresponsive: 2 });
    expect(d.tier).toEqual({ tier_1: 5, tier_2: 2 });
    expect(valkey.set).toHaveBeenCalledTimes(1);
    const [key, value, ...ttl] = valkey.set.mock.calls[0]!;
    expect([key, ...ttl]).toEqual(['dashboard:v2', 'EX', 60]);
    expect(JSON.parse(value as string)).toEqual(d);
  });

  /** Код ошибки страницы компании или 'ok'. */
  const companyError = async (profileId: string, role: (typeof ROLES)[number]) => {
    try {
      await catalog.company(profileId, role);
      return 'ok';
    } catch (error) {
      return error instanceof ProblemException
        ? { status: error.getStatus(), code: error.code, title: error.title }
        : error;
    }
  };

  it('страница компании читает проекцию: профиль вне catalog_visible — 404, unresponsive — 200 (UPD-04)', async () => {
    const missing = { status: 404, code: 'not_found', title: 'Компания не найдена' };
    for (const role of ROLES) {
      // Тот же ответ, что и для несуществующего id: о профиле вне проекции ничего не сказано.
      const expected =
        role === 'manufacturer' || role === 'administrator'
          ? { status: 403, code: 'forbidden', title: 'Нет прав на это действие' }
          : missing;
      expect(await companyError(outsideId, role), role).toEqual(expected);
      expect(await companyError('00000000-0000-4000-8000-0000000000ff', role), role).toEqual(expected);
    }
    const page = companyPageSchema.parse(await catalog.company(idOf('Яяя'), 'observer'));
    expect(page).toMatchObject({ profileId: idOf('Яяя'), nameRu: 'Яяя', updateStatus: 'unresponsive', tier: 'tier_1' });
  });

  it('наблюдателю сервис не отдаёт focalPoint, оператору отдаёт', async () => {
    const observer = await catalog.company(idOf('Альфа'), 'observer');
    expect(Object.keys(observer)).not.toContain('focalPoint');
    expect(JSON.stringify(observer)).not.toContain(FOCAL_POINT.email);
    expect(observer).toMatchObject({ companyPhone: '+7 700 000 00 01', companyEmail: 'info@alfa.demo.local' });

    for (const role of ['operator', 'expert', 'director'] as const)
      expect(companyPageSchema.parse(await catalog.company(idOf('Альфа'), role)).focalPoint, role).toEqual(FOCAL_POINT);

    const operator = companyPageSchema.parse(await catalog.company(idOf('Альфа'), 'operator'));
    expect(operator).toMatchObject({
      tier: 'tier_2',
      tnvedCodes: ['7308909809'],
      mainTnved: '7308909809',
      headcountTotal: 240,
      // Дата — из certificates_valid_until по типу; без даты — null.
      certificates: [
        { type: 'ISO 9001', validUntil: '2027-11-12' },
        { type: 'API 6D', validUntil: null },
      ],
    });
  });

  it('card старой формы — контакты null, ответ проходит companyPageSchema', async () => {
    for (const name of ['Гамма', 'Бета']) {
      const page = companyPageSchema.parse(await catalog.company(idOf(name), 'operator'));
      expect(page, name).toMatchObject({ companyPhone: null, companyEmail: null, focalPoint: null });
    }
  });

  it.each(['missing', 'stale'] as const)(
    'старая проекция с %s verifiedRevisionIds не даёт доступ к странице компании',
    async (kind) => {
      const id = idOf('Бета');
      const [before] = await db.select().from(schema.catalogVisible).where(eq(schema.catalogVisible.profileId, id));
      try {
        const card =
          kind === 'missing'
            ? {}
            : {
                verifiedRevisionIds: {
                  ...verifiedRevisionIds.get(id)!,
                  main_information: verifiedRevisionIds.get(idOf('Гамма'))!.main_information,
                },
              };
        await db.update(schema.catalogVisible).set({ card }).where(eq(schema.catalogVisible.profileId, id));
        for (const role of ['operator', 'observer', 'expert', 'director'] as const)
          expect(await companyError(id, role), role).toMatchObject({ status: 404, code: 'not_found' });
      } finally {
        await db
          .update(schema.catalogVisible)
          .set({ card: before!.card })
          .where(eq(schema.catalogVisible.profileId, id));
      }
    },
  );

  it('кеш dashboard:v2 верной формы отдаётся без запроса к базе', async () => {
    const cached = { ...staleDashboard(), tier: { tier_1: 98, tier_2: 1 } };
    valkey.get.mockResolvedValue(JSON.stringify(cached));
    const database = { select: vi.fn(), execute: vi.fn() };

    expect(await new CatalogService(database as never, valkey as never).dashboard()).toEqual(cached);
    expect(database.select).not.toHaveBeenCalled();
    expect(database.execute).not.toHaveBeenCalled();
    expect(valkey.set).not.toHaveBeenCalled();
  });
});

/** Значения, которых нет в базе: по ним видно, что ответ взят из кеша. */
function staleDashboard() {
  return {
    total: 99,
    byRegion: [],
    byCommodityGroup: [],
    siteSurveyed: 0,
    unifiedRegister: 0,
    updateStatus: { active: 99, outdated: 0, unresponsive: 0 },
    generatedAt: new Date().toISOString(),
  };
}
