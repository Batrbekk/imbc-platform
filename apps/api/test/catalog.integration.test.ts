import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import {
  catalogFilterSchema,
  catalogInternalCompanySchema,
  catalogObserverCompanySchema,
  catalogPublicCompanySchema,
  catalogPublicPageSchema,
  companyPageSchema,
  computeBinCheckDigit,
  dashboardSchema,
  type Role,
  type UpdateStatus,
} from '@imbc/contracts';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import { ProblemException } from '../src/common/problem.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { CatalogService } from '../src/modules/catalog/catalog.service.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { setFreshnessFixtureState } from './support/freshness-fixture-state.js';
import { createPreFreshnessFixtureWorkflow } from './support/pre-freshness-verified-fixture.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

/** Контактное лицо «Альфы» в проверенной редакции: его видят роли с focal_point.read, наблюдатель — нет (GEN-13). */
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

const ALFA_PHONE = '+7 700 000 00 01';
const ALFA_EMAIL = 'info@alfa.demo.local';
const UNKNOWN_PROFILE = '00000000-0000-4000-8000-0000000000ff';

type Fixture = Awaited<ReturnType<typeof seedSubmissionProfile>>;
const createCacheDouble = () => ({ get: vi.fn().mockResolvedValue(null), set: vi.fn().mockResolvedValue('OK') });

async function manufacturer(pool: pg.Pool, seed: number, name: string, id?: string) {
  const org = (await pool.query<{ id: string }>(
    "insert into organizations(type,name,bin) values('manufacturer',$1,$2) returning id", [name, bin(seed)],
  )).rows[0]!.id;
  const profile = (await pool.query<{ id: string }>(
    "insert into manufacturer_profile(id,organization_id) values(coalesce($1,uuidv7()),$2) returning id", [id ?? null, org],
  )).rows[0]!.id;
  return seedSubmissionProfile(pool, { profile, org });
}

async function dictionaryEntry(pool: pg.Pool, dictionary: string, code: string) {
  await pool.query(
    'insert into dictionary_entry(dictionary_id,code) select id,$2 from dictionary where code=$1 on conflict do nothing',
    [dictionary, code],
  );
  return (await pool.query<{ id: string }>(
    'select e.id from dictionary_entry e join dictionary d on d.id=e.dictionary_id where d.code=$1 and e.code=$2',
    [dictionary, code],
  )).rows[0]!.id;
}

async function seedPublicationContent(pool: pg.Pool, graph: Fixture, name: string, region: string) {
  const alpha = name === 'Альфа';
  const regionId = await dictionaryEntry(pool, 'region', region);
  await pool.query("update main_information set legal_name=$1,name_en=$1,company_phone=coalesce($2,company_phone),contact_email=$3 where id=$4",
    [name, alpha ? ALFA_PHONE : null, alpha ? ALFA_EMAIL : null, graph.rows.main_information!.id]);
  await pool.query('update production_site set region_id=$1 where id=$2', [regionId, graph.rows.production_site!.id]);
  if (!alpha) return;
  await pool.query("update contact set full_name=$1,position=$2,email=$3,phone=$4 where id=$5",
    [FOCAL_POINT.fullName, FOCAL_POINT.position, FOCAL_POINT.email, FOCAL_POINT.phone, graph.rows.contact!.id]);
  await pool.query('update personnel set managers_count=40,engineers_count=80,production_workers_count=120 where id=$1',
    [graph.rows.personnel!.id]);
  const tnVed = await dictionaryEntry(pool, 'tn_ved', '7308909809');
  await pool.query('update product_line set tn_ved_entry_id=$1,tn_ved_code=$2 where id=$3',
    [tnVed, '7308909809', graph.rows.product_line!.id]);

  const qmsType = await dictionaryEntry(pool, 'certificate_type', 'QMS-9001');
  const valveType = await dictionaryEntry(pool, 'certificate_type', 'API-6D');
  await pool.query("update certificate set certificate_type_id=$1,custom_type_name=null,expires_on='2099-11-12' where id=$2",
    [qmsType, graph.rows.certificate!.id]);
  const second = (await pool.query<{ id: string }>('insert into certificate_identity(profile_id,organization_id) values($1,$2) returning id',
    [graph.profile, graph.org])).rows[0]!.id;
  await pool.query(`insert into certificate(section_revision_id,organization_id,identity_id,"group",certificate_type_id,
      number,issuing_body,issued_on,file_object_id,position_in_list)
    values($1,$2,$3,'product',$4,'API-2','Fixture certification body','2025-01-05',$5,20)`,
    [graph.revisions.certificates, graph.org, second, valveType, graph.rows.certificate!.file_object_id]);
}

async function catalogActor(pool: pg.Pool, role: 'operator' | 'observer' | 'director' | 'administrator'): Promise<AuthUser> {
  const organizationType = role === 'operator' || role === 'observer' ? role : 'imbc';
  const organizationId = organizationType === 'imbc'
    ? (await pool.query<{ id: string }>("select id from organizations where type='imbc'")).rows[0]!.id
    : (await pool.query<{ id: string }>('insert into organizations(type,name) values($1,$2) returning id',
      [organizationType, 'Catalogue test ' + role])).rows[0]!.id;
  const email = `${role}@catalogue.local`;
  const id = (await pool.query<{ id: string }>(
    "insert into user_accounts(organization_id,role,state,email) values($1,$2,'active',$3) returning id",
    [organizationId, role, email],
  )).rows[0]!.id;
  return { id, organizationId, organizationType, role, email, fullName: null, locale: 'ru' };
}

async function companyError(catalog: CatalogService, profileId: string, role: Role, actor?: AuthUser) {
  try {
    await catalog.company(profileId, role, actor);
    return 'ok';
  } catch (error) {
    if (!(error instanceof ProblemException)) throw error;
    return { status: error.getStatus(), code: error.code, title: error.title };
  }
}

describe.skipIf(!process.env.TEST_DATABASE_URL)('каталог и дашборд на опубликованном контракте 0043', () => {
  vi.setConfig({ hookTimeout: 90_000, testTimeout: 30_000 });
  let pool: pg.Pool;
  let runtime: pg.Pool;
  let roleCreated = false;
  let catalog: CatalogService;
  let workflow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>;
  let outside: Fixture;
  const valkey = createCacheDouble();
  const profileIds: string[] = [];
  const actors = {} as Record<Role, AuthUser>;
  const dbRole = 'catalog_join_' + randomUUID().replaceAll('-', '');
  const idOf = (name: string) => profileIds[COMPANIES.findIndex((c) => c.name === name)]!;
  const names = (page: { items: { nameRu: string }[] }) => page.items.map((i) => i.nameRu);
  const tail = ['Аааа Первая', 'Яяя'];
  const filter = (fields: Record<string, unknown> = {}) => catalogFilterSchema.parse(fields);
  const search = async (fields: Record<string, unknown> = {}, actor = actors.operator) =>
    catalogPublicPageSchema.parse(await catalog.search(filter(fields), 'visible', actor));
  const dashboard = async (fields: Record<string, unknown> = {}, actor = actors.observer) =>
    dashboardSchema.parse(await catalog.dashboard(filter(fields), actor));
  const company = (id: string, role: Role) => catalog.company(id, role, actors[role]);

  beforeAll(async () => {
    pool = openTestPool();
    await resetDatabase(pool);
    await migrateThrough(pool);
    workflow = await createVerifiedFixtureWorkflow(pool);
    actors.expert = workflow.expert;
    for (const role of ['operator', 'observer', 'director', 'administrator'] as const) actors[role] = await catalogActor(pool, role);
    const now = Date.now();
    for (const [i, c] of COMPANIES.entries()) {
      const graph = await manufacturer(pool, i + 1, c.name, c.id);
      await seedPublicationContent(pool, graph, c.name, c.region);
      await workflow.verify(graph);
      // Pin synthetic dates before actual publication so the sorting/tie fixture is deterministic.
      await pool.query('update manufacturer_profile set verified_at=$1 where id=$2',
        [new Date(now - c.daysAgo * 86_400_000), graph.profile]);
      if (c.status !== 'active') await setFreshnessFixtureState(pool, graph.profile, { state: c.status });
      await workflow.green(graph);
      if (c.surveyed) await workflow.addSurvey(graph);
      profileIds.push(graph.profile);
    }
    outside = await manufacturer(pool, COMPANIES.length + 1, 'Вне проекции');
    await workflow.verify(outside); // No green/amber DD -> no public projection, still an internal profile.
    actors.manufacturer = outside.actor;
    const runtimeUrl = new URL(process.env.TEST_DATABASE_URL!);
    runtimeUrl.username = dbRole;
    runtimeUrl.password = randomUUID();
    await pool.query(`create role ${pg.escapeIdentifier(dbRole)} login password ${pg.escapeLiteral(runtimeUrl.password)}`);
    roleCreated = true;
    await applyAppRoleGrants(pool, dbRole);
    runtime = new pg.Pool({ connectionString: runtimeUrl.href, max: 3 });
    const db = drizzle(runtime, { schema, casing: 'snake_case' }) as Database;
    catalog = new CatalogService(db, valkey as never, new AuditService(db));
  });

  beforeEach(() => {
    valkey.get.mockClear();
    valkey.set.mockClear();
  });

  afterAll(async () => {
    await runtime?.end();
    await workflow?.close();
    if (roleCreated) await pool.query(`drop owned by ${pg.escapeIdentifier(dbRole)}; drop role ${pg.escapeIdentifier(dbRole)}`);
    await pool?.end();
  });

  it.each(['name', 'verified_at', 'region'] as const)(
    'unresponsive остаётся в выдаче и идёт ниже active и outdated при сортировке %s (UPD-04, OPR-01, OPR-33)',
    async (sort) => {
      const page = await search({ sort });
      expect(page.total).toBe(7);
      expect(page.items.map((i) => i.updateStatus).slice(5)).toEqual(['unresponsive', 'unresponsive']);
      expect(page.items.slice(0, 5).some((i) => i.updateStatus === 'unresponsive')).toBe(false);
    },
  );

  it('по названию: Альфа, Бета, Гамма, Дельта, Дельта, затем Аааа Первая, Яяя', async () => {
    const page = await search({ sort: 'name' });
    expect(names(page)).toEqual(['Альфа', 'Бета', 'Гамма', 'Дельта', 'Дельта', ...tail]);
  });

  it.each([
    ['verified_at', ['Гамма', 'Дельта', 'Дельта', 'Бета', 'Альфа', ...tail]],
    ['region', ['Альфа', 'Гамма', 'Дельта', 'Дельта', 'Бета', ...tail]],
  ] as const)('сортировка %s внутри каждой группы сохраняет прежние ключи', async (sort, expected) => {
    const page = await search({ sort });
    expect(names(page)).toEqual(expected);
  });

  it.each(['name', 'verified_at', 'region'] as const)(
    'при сортировке %s равные по всем ключам строки идут по возрастанию profile_id (OPR-01)',
    async (sort) => {
      const page = await search({ sort });
      const deltas = page.items.filter((i) => i.nameRu === 'Дельта').map((i) => i.profileId);
      expect(deltas).toEqual([DELTA.second, DELTA.first]);
    },
  );

  it('порядок сохраняется между страницами; «Дельты» на границе страниц различаются по profile_id', async () => {
    const pages = [];
    for (const page of [1, 2, 3, 4]) {
      const result = await search({ sort: 'name', page, pageSize: 2 });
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
        const result = await search({ sort, page, pageSize: 2 });
        seen.push(...result.items.map((i) => i.profileId));
      }
      expect(seen).toHaveLength(COMPANIES.length);
      expect([...seen].sort()).toEqual([...profileIds].sort());
    },
  );

  // OP-02 (решение владельца 06.12.2026): семь сортировок прототипа на сервере, в обе стороны.
  const PROTOTYPE_SORTS = ['recommended', 'name', 'region', 'product', 'tier', 'certificates', 'fresh'] as const;
  const TIER_RANK: Record<string, number> = { tier_1: 1, tier_2: 2, tier_3: 3 };
  it.each(PROTOTYPE_SORTS.flatMap((sort) => (['asc', 'desc'] as const).map((dir) => [sort, dir] as const)))(
    'сортировка %s %s: unresponsive ниже, обход страниц даёт каждую компанию один раз (UPD-04, OPR-01)',
    async (sort, dir) => {
      const page = await search({ sort, dir });
      expect(page.total).toBe(7);
      expect(page.items.map((i) => i.updateStatus).slice(5)).toEqual(['unresponsive', 'unresponsive']);
      const seen: string[] = [];
      for (const n of [1, 2, 3, 4]) seen.push(...(await search({ sort, dir, page: n, pageSize: 2 })).items.map((i) => i.profileId));
      expect([...seen].sort()).toEqual([...profileIds].sort());
      expect(seen).toEqual(page.items.map((i) => i.profileId));
    },
  );

  it('«Актуальность»: active выше outdated, по убыванию — наоборот; «Проверка и Tier» — по уровню (OP-02)', async () => {
    const fresh = (await search({ sort: 'fresh' })).items.slice(0, 5).map((i) => (i.updateStatus === 'active' ? 0 : 1));
    expect(fresh).toEqual([...fresh].sort((a, b) => a - b));
    expect((await search({ sort: 'fresh', dir: 'desc' })).items[0]!.updateStatus).toBe('outdated');
    const tiers = (await search({ sort: 'tier' })).items.slice(0, 5).map((i) => TIER_RANK[i.tier ?? ''] ?? 9);
    expect(tiers).toEqual([...tiers].sort((a, b) => a - b));
    const recommended = (await search({ sort: 'recommended' })).items.slice(0, 5).map((i) => TIER_RANK[i.tier ?? ''] ?? 0);
    expect(recommended).toEqual([...recommended].sort((a, b) => b - a));
  });

  it('дашборд считает все три статуса и оставляет unresponsive на карте (OPR-32, OPR-33)', async () => {
    const d = await dashboard();
    expect(d.total).toBe(7);
    expect(d.updateStatus).toEqual({ active: 4, outdated: 1, unresponsive: 2 });
    expect(d.byRegion).toContainEqual({ region: 'KZ-AKM', count: 1 }); // регион только с unresponsive
    expect(d.byRegion).toHaveLength(4);
    expect(d.siteSurveyed).toBe(2);
    expect(d.byCommodityGroup).toEqual([{ group: 'A', count: 7 }]);
    expect(valkey.get).not.toHaveBeenCalled();
    expect(valkey.set).not.toHaveBeenCalled();
  });

  it('фильтр tier_2 — только компании с обследованием; оба значения — все (OPR-02, OPR-04)', async () => {
    const byTier = async (tier: string) =>
      names(await search({ tier, sort: 'name' }));
    expect(await byTier('tier_2')).toEqual(['Альфа', 'Аааа Первая']);
    expect(await byTier('tier_1')).toEqual(['Бета', 'Гамма', 'Дельта', 'Дельта', 'Яяя']);
    expect(await byTier('tier_1,tier_2')).toHaveLength(COMPANIES.length);
  });

  it('фильтр тира и региона сочетаются через AND (OPR-04)', async () => {
    // KZ-ATY в фикстуре: Альфа (обследована, tier_2), Гамма и две «Дельты» (tier_1).
    const page = await search({ tier: 'tier_1', region: 'KZ-ATY', sort: 'name' });
    expect(page.items.map((i) => i.profileId)).toEqual([idOf('Гамма'), DELTA.second, DELTA.first]);
    expect(page.total).toBe(3);
  });

  it('тир не зависит от статуса актуальности', async () => {
    const page = await search({ q: 'Аааа Первая' });
    expect(page.items.map(({ nameRu, updateStatus, tier }) => ({ nameRu, updateStatus, tier }))).toEqual([
      { nameRu: 'Аааа Первая', updateStatus: 'unresponsive', tier: 'tier_2' },
    ]);
  });

  it('тир есть в каждой строке результата (OPR-06)', async () => {
    const page = await search();
    expect(page.items).toHaveLength(COMPANIES.length);
    const tiers = Object.fromEntries(page.items.map((i) => [i.profileId, i.tier]));
    expect(tiers).toEqual(
      Object.fromEntries(COMPANIES.map((c, i) => [profileIds[i], c.surveyed ? 'tier_2' : 'tier_1'])),
    );
  });

  it('дашборд: счётчики по тирам (OPR-32)', async () => {
    const d = await dashboard();
    expect(d.tier).toEqual({ tier_1: 5, tier_2: 2, tier_3: 0 });
  });

  it('0043 applies filters and current actor authority without using the archived dashboard cache', async () => {
    valkey.get.mockResolvedValueOnce(JSON.stringify({ ...staleDashboard(), tier: { tier_1: 0, tier_2: 99 } }));
    expect(await dashboard({ region: 'KZ-AKM', updateStatus: 'unresponsive' }, actors.director)).toMatchObject({
      total: 1, updateStatus: { active: 0, outdated: 0, unresponsive: 1 }, tier: { tier_1: 0, tier_2: 1 },
      byRegion: [{ region: 'KZ-AKM', count: 1 }],
    });
    expect(names(await search({ updateStatus: 'unresponsive' }, actors.observer))).toEqual(tail);
    expect(valkey.get).not.toHaveBeenCalled();
    expect(valkey.set).not.toHaveBeenCalled();
    await expect(catalog.dashboard(filter())).rejects.toMatchObject({ status: 401 });
  });

  it('pack 1, item 1 (P2-09): «Показать неактивные» changes the selection when an unresponsive profile exists — search and overview, Operator and Observer', async () => {
    // The stand had 324 → 324 because none of its published profiles is unresponsive; this fixture has two (UPD-04).
    for (const actor of [actors.operator, actors.observer]) {
      const off = await search({ updateStatus: 'active,outdated', pageSize: 100 }, actor);
      const on = await search({ pageSize: 100 }, actor);
      expect(on.total).toBe(COMPANIES.length);
      expect(off.total).toBe(COMPANIES.length - tail.length);
      expect(names(off)).not.toEqual(expect.arrayContaining(tail));
      expect(names(on)).toEqual(expect.arrayContaining(tail));
      const overviewOff = await catalog.overview(filter({ updateStatus: 'active,outdated' }), actor, 'ru');
      const overviewOn = await catalog.overview(filter(), actor, 'ru');
      expect(overviewOn.total - overviewOff.total).toBe(tail.length);
      expect(overviewOff.updateStatus.unresponsive).toBe(0);
      expect(overviewOn.updateStatus.unresponsive).toBe(tail.length);
    }
  });

  it('public company routes hide unpublished profiles and retain a published unresponsive profile (UPD-04)', async () => {
    for (const role of ['operator', 'observer'] as const) {
      const missing = { status: 404, code: 'not_found', title: 'Компания не найдена' };
      expect(await companyError(catalog, outside.profile, role, actors[role])).toEqual(missing);
      expect(await companyError(catalog, UNKNOWN_PROFILE, role, actors[role])).toEqual(missing);
    }
    const page = catalogObserverCompanySchema.parse(await company(idOf('Яяя'), 'observer'));
    expect(page).toMatchObject({ profileId: idOf('Яяя'), nameRu: 'Яяя', updateStatus: 'unresponsive', tier: 'tier_1' });
    // Delta v1.4 (owner decision 30.11.2026, instead of ADM-06): the administrator reads the internal card too.
    for (const role of ['expert', 'director', 'administrator'] as const) {
      expect(catalogInternalCompanySchema.parse(await company(outside.profile, role))).toMatchObject({
        profileId: outside.profile, profileStatus: 'verified', published: null,
      });
      expect(await companyError(catalog, UNKNOWN_PROFILE, role, actors[role])).toMatchObject({ status: 404 });
    }
    for (const role of ['manufacturer'] as const)
      expect(await companyError(catalog, outside.profile, role, actors[role])).toMatchObject({ status: 403 });
  });

  it('focal point follows current actor capabilities; company contact and verified details stay visible', async () => {
    const id = idOf('Альфа');
    const observer = catalogObserverCompanySchema.parse(await company(id, 'observer'));
    expect(observer).not.toHaveProperty('focalPoint');
    expect(JSON.stringify(observer)).not.toContain(FOCAL_POINT.email);
    expect(observer).toMatchObject({ companyPhone: ALFA_PHONE, companyEmail: ALFA_EMAIL });

    const operator = catalogPublicCompanySchema.parse(await company(id, 'operator'));
    expect(operator).toMatchObject({
      focalPoint: FOCAL_POINT, companyPhone: ALFA_PHONE, companyEmail: ALFA_EMAIL,
      tier: 'tier_2', tnvedCodes: ['7308909809'], mainTnved: '7308909809', headcountTotal: 240,
    });
    expect(operator.certificates).toEqual(expect.arrayContaining([
      { type: 'QMS-9001', validUntil: '2099-11-12' },
      { type: 'API-6D', validUntil: null },
    ]));
    for (const role of ['expert', 'director'] as const)
      expect(catalogInternalCompanySchema.parse(await company(id, role)).published?.focalPoint).toEqual(FOCAL_POINT);
  });

  // С решения владельца 06.12.2026 контактный email обязателен при отправке (MAN-09, MAN-41): новый проверенный профиль
  // всегда его имеет. Пустой email профилей, проверенных раньше, покрывает исторический адаптер ниже.
  it('the required company email and corporate phone appear on current pages', async () => {
    for (const name of ['Гамма', 'Бета']) {
      const operator = catalogPublicCompanySchema.parse(await company(idOf(name), 'operator'));
      const observer = catalogObserverCompanySchema.parse(await company(idOf(name), 'observer'));
      expect(operator, name).toMatchObject({ companyPhone: '+7 777 111 2233', companyEmail: 'company@submit.local' });
      expect(operator.focalPoint).not.toBeNull();
      expect(observer, name).toMatchObject({ companyPhone: '+7 777 111 2233', companyEmail: 'company@submit.local' });
      expect(observer).not.toHaveProperty('focalPoint');
    }
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)('исторический адаптер каталога: только схема 0037 / проекция v1', () => {
  let pool: pg.Pool;
  let db: Database;
  let catalog: CatalogService;
  let workflow: Awaited<ReturnType<typeof createPreFreshnessFixtureWorkflow>>;
  const projections = new Map<string, Fixture>();
  const valkey = createCacheDouble();
  const byName = new Map<string, string>();
  const idOf = (name: string) => byName.get(name)!;

  beforeAll(async () => {
    pool = openTestPool();
    await resetDatabase(pool);
    await migrateThrough(pool, '0037_operator_cooperation');
    db = drizzle(pool, { schema, casing: 'snake_case' }) as Database;
    workflow = await createPreFreshnessFixtureWorkflow(pool);
    for (const [i, name] of ['Бета', 'Гамма'].entries()) {
      const graph = await manufacturer(pool, i + 1, name);
      await workflow.verify(graph);
      await workflow.green(graph);
      byName.set(name, graph.profile);
      projections.set(graph.profile, graph);
    }
    // v1 fixtures exercise legacy card normalization only; current v2 rows never accept raw cards.
    for (const [name, flavor] of [['Гамма', true], ['Бета', false]] as const) {
      const graph = projections.get(idOf(name))!;
      await db.update(schema.catalogVisible).set({ card: {
        verifiedRevisionIds: graph.revisions, ...(flavor ? { demo: true } : {}),
      } }).where(eq(schema.catalogVisible.profileId, graph.profile));
    }
  });

  beforeEach(() => {
    valkey.get.mockReset().mockResolvedValue(null);
    valkey.set.mockReset().mockResolvedValue('OK');
    catalog = new CatalogService(db, valkey as never);
  });

  afterAll(async () => {
    await workflow?.close();
    await pool?.end();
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

    expect(d.total).toBe(2);
    expect(d.updateStatus).toEqual({ active: 2, outdated: 0, unresponsive: 0 });
    expect(valkey.get.mock.calls).toEqual([['dashboard:v2']]);
  });

  it.each([
    ['не той формы (без tier)', JSON.stringify({ ...staleDashboard(), tier: undefined })],
    ['не JSON', '{"total": 99'],
  ])('кеш dashboard:v2 %s не отдаётся: счётчики из базы, запись кеша заменяется (OPR-32)', async (_case, payload) => {
    valkey.get.mockImplementation(async (key: string) => (key === 'dashboard:v2' ? payload : null));

    const d = dashboardSchema.parse(await catalog.dashboard());

    expect(d.total).toBe(2);
    expect(d.updateStatus).toEqual({ active: 2, outdated: 0, unresponsive: 0 });
    expect(d.tier).toEqual({ tier_1: 2, tier_2: 0 });
    expect(valkey.set).toHaveBeenCalledTimes(1);
    const [key, value, ...ttl] = valkey.set.mock.calls[0]!;
    expect([key, ...ttl]).toEqual(['dashboard:v2', 'EX', 60]);
    expect(JSON.parse(value as string)).toEqual(d);
  });

  it('0037: фильтр использует два исторических уровня; выбор нового уровня возвращает пустую страницу', async () => {
    const search = (tier: string) => catalog.search(catalogFilterSchema.parse({ tier }), 'visible');
    const firstTier = await search('tier_1');
    expect(firstTier.total).toBe(2);
    expect(firstTier.items.map((row) => row.tier)).toEqual(['tier_1', 'tier_1']);
    expect(await search('tier_3')).toMatchObject({ items: [], total: 0 });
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
      const [before] = await db.select({ card: schema.catalogVisible.card }).from(schema.catalogVisible)
        .where(eq(schema.catalogVisible.profileId, id));
      try {
        const card =
          kind === 'missing'
            ? {}
            : {
                verifiedRevisionIds: {
                  ...projections.get(id)!.revisions,
                  main_information: projections.get(idOf('Гамма'))!.revisions.main_information,
                },
              };
        await db.update(schema.catalogVisible).set({ card }).where(eq(schema.catalogVisible.profileId, id));
        for (const role of ['operator', 'observer', 'expert', 'director'] as const)
          expect(await companyError(catalog, id, role), role).toMatchObject({ status: 404, code: 'not_found' });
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
