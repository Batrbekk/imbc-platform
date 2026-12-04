import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { catalogFilterSchema } from '@imbc/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import { ProblemException } from '../src/common/problem.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { CatalogService } from '../src/modules/catalog/catalog.service.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { writeNativeArtifact } from './support/native-artifacts.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

// OPR-31…34 (owner's remarks 03.12.2026): the overview answers fast enough for cross-filtering. The projection guard
// `catalog_projection_current` is the cost of every overview row; it must run once per profile and request, not once per
// statement. OPR-02: the commodity type choices are the values the visible catalogue offers. Synthetic data only.
const databaseUrl = process.env.TEST_DATABASE_URL;
const PROFILES = 40;
describe.skipIf(!databaseUrl)('overview read: one projection guard per profile, commodity type choices (OPR-31…34, OPR-02)', () => {
  vi.setConfig({ testTimeout: 120000, hookTimeout: 300000 });
  const actors = {} as Record<'operator' | 'observer' | 'manufacturer', AuthUser>;
  let pool: pg.Pool;
  let catalog: CatalogService;
  const filter = (q: Record<string, unknown> = {}) => catalogFilterSchema.parse(q);
  const timings: Record<string, number> = {};

  async function staff(kind: 'operator' | 'observer') {
    const org = (await pool.query<{ id: string }>('insert into organizations(type,name) values($1,$2) returning id', [kind, `Overview ${kind}`])).rows[0]!.id;
    const email = `${randomUUID()}@overview.local`;
    const id = (await pool.query<{ id: string }>("insert into user_accounts(organization_id,role,state,email,full_name) values($1,$2,'active',$3,$4) returning id",
      [org, kind, email, `QA ${kind}`])).rows[0]!.id;
    actors[kind] = { id, organizationId: org, organizationType: kind, role: kind, email, fullName: null, locale: 'en' } as AuthUser;
  }

  /** Guard calls of one service read, from the backend's own function statistics (track_functions is per session). */
  async function guardCalls<T>(read: (service: CatalogService) => Promise<T>) {
    const measured = new pg.Pool({ connectionString: databaseUrl, max: 1, options: '-c track_functions=all' });
    const flushed = async () => {
      await measured.query('select pg_stat_force_next_flush()');
      await measured.query('select 1');
      const { rows } = await pool.query<{ calls: string | null; cached: string | null }>(
        `select (select calls from pg_stat_user_functions where funcid='catalog_projection_current(uuid)'::regprocedure) as calls,
          (select calls from pg_stat_user_functions where funcid='catalog_projection_current_cached(uuid)'::regprocedure) as cached`);
      return { full: Number(rows[0]!.calls ?? 0), cached: Number(rows[0]!.cached ?? 0) };
    };
    try {
      const service = new CatalogService(drizzle(measured, { schema, casing: 'snake_case' }) as unknown as Database, {} as never);
      const before = await flushed();
      const started = performance.now();
      const value = await read(service);
      const milliseconds = performance.now() - started;
      const after = await flushed();
      // `calls` — full guard evaluations (graph of seven sections); `lookups` — reads through the 0121 cache.
      return { value, milliseconds, calls: after.full - before.full, lookups: after.cached - before.cached };
    } finally {
      await measured.end();
    }
  }

  beforeAll(async () => {
    pool = openTestPool();
    await resetDatabase(pool);
    await migrateThrough(pool);
    await staff('operator');
    await staff('observer');
    const workflow = await createVerifiedFixtureWorkflow(pool);
    try {
      for (let i = 0; i < PROFILES; i++) {
        const graph = await seedSubmissionProfile(pool);
        await workflow.verify(graph);
        await workflow.green(graph);
        if (i === 0) actors.manufacturer = graph.actor;
      }
    } finally {
      await workflow.close();
    }
    // An active dictionary value without a published product, under another group: not a filter choice.
    await pool.query(`insert into dictionary_entry(dictionary_id,code,parent_entry_id)
      select d.id,'overview_unused',(select e.id from dictionary_entry e join dictionary g on g.id=e.dictionary_id and g.code='commodity_group' where e.code='B')
      from dictionary d where d.code='commodity_type'`);
    // AGAR roster (owner's remarks 03.12.2026, stand 04.12): every published profile took part in two programme years.
    await pool.query(`insert into agar_program_participant(program_year,profile_id,status)
      select y,profile_id,'under_assessment' from catalog_visible,
        (values (extract(year from current_timestamp at time zone 'Asia/Almaty')::int),(extract(year from current_timestamp at time zone 'Asia/Almaty')::int-1)) v(y)`);
    // «Оценка IMBC» (B12 от 03.12.2026): historical assessments 2.5 %, 5 %, … 100 % for the forty published profiles.
    await pool.query(`insert into imbc_assessment(profile_id,organization_id,visit_on,percent,source,source_reference)
      select profile_id,organization_id,'2024-01-01',2.5*row_number() over (order by profile_id),'analyst_workbook','overview fixture' from catalog_visible`);
    const db = drizzle(pool, { schema, casing: 'snake_case' }) as unknown as Database;
    catalog = new CatalogService(db, {} as never, new AuditService(db));
  });
  afterAll(async () => {
    writeNativeArtifact('overview-read.json', JSON.stringify({ profiles: PROFILES, timings }, null, 2));
    await pool?.end();
  });

  it('evaluates catalog_projection_current once per published profile and returns the complete overview', async () => {
    const nationwide = await guardCalls((service) => service.overview(filter(), actors.operator, 'en'));
    timings.nationwideCold = nationwide.milliseconds;
    // Before 03.12.2026 the guard ran in the totals, in the production aggregate and in the Tier 3 count (3 × PROFILES),
    // and once more for every roster row (2 × PROFILES). The roster now reuses the nationwide set of the same snapshot,
    // and a cold cache evaluates the full guard once per profile.
    expect(nationwide.calls).toBe(PROFILES);
    expect(nationwide.lookups).toBe(PROFILES);
    // 0121: the next read takes every result from the cache: no full guard at all.
    const warm = await guardCalls((service) => service.overview(filter(), actors.operator, 'en'));
    timings.nationwideWarm = warm.milliseconds;
    expect(warm.calls).toBe(0);
    expect(warm.lookups).toBe(PROFILES);
    expect(warm.value).toEqual({ ...nationwide.value, generatedAt: warm.value.generatedAt });
    expect(nationwide.value.agar).toEqual({ year: expect.any(Number), total: PROFILES, counts: { under_assessment: PROFILES, recommendations_issued: 0, in_implementation: 0, ceased: 0 } });
    // The assessment bands come with the same aggregate: no guard call of their own (lower boundary rule: 20 % is «20–40»).
    expect(nationwide.value.assessment).toEqual({ assessed: PROFILES, bands: { '0-20': 7, '20-40': 8, '40-60': 8, '60-80': 8, '80-100': 9 } });
    expect(nationwide.value).toMatchObject({
      total: PROFILES,
      byRegion: [{ region: 'submit_region', count: PROFILES }],
      byCommodityGroup: [{ group: 'A', count: PROFILES }],
      unknownRegionCount: 0,
      tier3Manufacturers: 0,
      production: { products: PROFILES, groups: [{ group: 'A', count: PROFILES }], types: [{ code: 'submit_type', group: 'A', count: PROFILES }] },
    });

    const grouped = await guardCalls((service) => service.overview(filter({ group: 'A' }), actors.operator, 'en'));
    timings.groupA = grouped.milliseconds;
    // A filtered answer still carries the same roster (API contract), with one lookup per distinct participant profile.
    expect(grouped.calls).toBe(0);
    expect(grouped.lookups).toBe(2 * PROFILES);
    expect(grouped.value.total).toBe(PROFILES);
    expect(grouped.value.agar).toEqual(nationwide.value.agar);
    // The web already shows the roster from the nationwide answer and asks a filtered overview without it.
    const lean = await guardCalls((service) => service.overview(filter({ group: 'A' }), actors.operator, 'en', true));
    timings.groupALean = lean.milliseconds;
    expect(lean.calls).toBe(0);
    expect(lean.lookups).toBe(PROFILES);
    expect(lean.value.agar).toBeUndefined();
    expect(lean.value.total).toBe(PROFILES);
    // A filter that no profile matches never reaches the guard more than once per candidate row and answers zeros.
    const empty = await guardCalls((service) => service.overview(filter({ group: 'B' }), actors.operator, 'en'));
    timings.groupB = empty.milliseconds;
    expect(empty.calls).toBe(0);
    expect(empty.value).toMatchObject({ total: 0, byRegion: [], production: { products: 0, groups: [], types: [] } });
    // The observer projection is read the same way, without the private Tier 3 count.
    const observed = await guardCalls((service) => service.overview(filter(), actors.observer, 'en'));
    expect(observed.calls).toBe(0);
    expect(observed.value.total).toBe(PROFILES);
    expect(observed.value.tier3Manufacturers).toBeUndefined();
    expect(observed.value.assessment).toEqual(nationwide.value.assessment);
    expect(lean.value.assessment).toEqual(nationwide.value.assessment);
    expect(empty.value.assessment).toEqual({ assessed: 0, bands: { '0-20': 0, '20-40': 0, '40-60': 0, '60-80': 0, '80-100': 0 } });
    // A write to one manufacturer's inputs re-checks that manufacturer only.
    await pool.query('update catalog_visible set refreshed_at=refreshed_at where profile_id=(select profile_id from catalog_visible order by profile_id limit 1)');
    const touched = await guardCalls((service) => service.overview(filter(), actors.operator, 'en'));
    expect(touched.calls).toBe(1);
    expect(touched.value.total).toBe(PROFILES);
  });

  it('offers only commodity types of the visible catalogue, never unused or retired values, to catalogue readers', async () => {
    const choices = await guardCalls((service) => service.commodityTypesInUse(actors.operator));
    timings.commodityTypes = choices.milliseconds;
    expect(choices.value).toEqual({ codes: ['submit_type'] });
    // The first current profile of a value is enough: the guard does not scan the whole catalogue.
    expect(choices.calls).toBeLessThanOrEqual(2);
    expect(await catalog.commodityTypesInUse(actors.observer)).toEqual({ codes: ['submit_type'] });
    // GEN-08: the catalogue's authority — a manufacturer cannot read it.
    await expect(catalog.commodityTypesInUse(actors.manufacturer)).rejects.toSatisfy(
      (error: unknown) => error instanceof ProblemException && error.getStatus() === 403);
    await pool.query("update dictionary_entry set retired_at=now() where code='submit_type'");
    expect(await catalog.commodityTypesInUse(actors.operator)).toEqual({ codes: [] });
    // Item 7: the overview no longer offers the retired type; its positions stay in the totals.
    expect((await catalog.overview(filter(), actors.operator, 'en')).production).toEqual({ products: PROFILES, groups: [{ group: 'A', count: PROFILES }], types: [] });
  });
});
