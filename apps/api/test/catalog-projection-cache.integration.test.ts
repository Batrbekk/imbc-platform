import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { drizzle } from 'drizzle-orm/node-postgres';
import { AuditService } from '../src/common/audit.service.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { DiligenceService } from '../src/modules/due-diligence/diligence.service.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { nativeContext } from './support/native-cohort.js';
import { writeNativeArtifact } from './support/native-artifacts.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

// OPR-01, GEN-08, migration 0121 (owner, 04.12.2026): the cached projection guard equals catalog_projection_current for
// every profile and state, and any write to an input of the guard makes the cached result a miss in the same transaction.
// Synthetic data only.
const databaseUrl = process.env.TEST_DATABASE_URL;
type Graph = Awaited<ReturnType<typeof seedSubmissionProfile>>;
const INPUTS = [
  'admin_registry_state', 'manufacturer_profile', 'organizations', 'due_diligence_record', 'catalog_visible',
  'catalog_projection_section', 'profile_section', 'production_site_identity', 'product_line_identity', 'certificate_identity',
  'section_revision', 'main_information', 'production_site', 'product_line', 'certificate', 'equipment_item',
  'product_line_certificate', 'equipment_product_line',
] as const;
/** Tables whose rows carry the organization; a same-value UPDATE of them must bump the organization's input version. */
const ORG_ROWS = INPUTS.filter((t) => !['admin_registry_state', 'manufacturer_profile', 'organizations'].includes(t));

describe.skipIf(!databaseUrl)('catalog projection guard cache (0121, OPR-01, GEN-08)', () => {
  vi.setConfig({ testTimeout: 120000, hookTimeout: 300000 });
  let pool: pg.Pool;
  let app: pg.Pool;
  const graphs: Graph[] = [];
  const role = 'projection_cache_' + randomUUID().replaceAll('-', '');
  let diligence: DiligenceService;
  let expert: AuthUser;
  /** The real diligence writer (sealed audit, 0027): the only way to change a DD result. */
  const setDiligence = async (g: Graph, result: 'red' | 'amber' | 'green') => {
    const at = (await pool.query<{ at: string | null }>(`select to_char(updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') at
      from due_diligence_record where profile_id=$1`, [g.profile])).rows[0]?.at ?? null;
    return diligence.override({ actor: expert }, g.profile, { result, comment: null, reportFileId: null, expectedUpdatedAt: at });
  };

  type Q = Pick<pg.Pool | pg.PoolClient, 'query'>;
  const state = async (q: Q, profile: string) =>
    (await q.query<{ plain: boolean; cached: boolean }>(
      'select catalog_projection_current($1) as plain, catalog_projection_current_cached($1) as cached', [profile])).rows[0]!;
  /** Property: for every profile of the fixture the cached guard answers what the full guard answers, twice (miss, hit). */
  async function agreeEverywhere(q: Q) {
    for (const g of graphs) for (let i = 0; i < 2; i++) {
      const { plain, cached } = await state(q, g.profile);
      expect(cached, `profile ${graphs.indexOf(g)} pass ${i}`).toBe(plain);
    }
  }
  const version = async (q: Q, org: string) =>
    Number((await q.query('select coalesce((select version from catalog_projection_input_version where organization_id=$1),0) v', [org])).rows[0].v);
  const stored = async (q: Q, profile: string) =>
    Number((await q.query('select count(*) n from catalog_projection_check where profile_id=$1', [profile])).rows[0].n);

  beforeAll(async () => {
    pool = openTestPool();
    await resetDatabase(pool);
    await migrateThrough(pool);
    const workflow = await createVerifiedFixtureWorkflow(pool);
    try {
      for (let i = 0; i < 4; i++) {
        const g = await seedSubmissionProfile(pool);
        await workflow.verify(g);
        await workflow.green(g);
        graphs.push(g);
      }
      graphs.push(await seedSubmissionProfile(pool)); // a draft: never current
    } finally {
      await workflow.close();
    }
    const imbc = (await pool.query<{ id: string }>("select id from organizations where type='imbc' limit 1")).rows[0]?.id ??
      (await pool.query<{ id: string }>("insert into organizations(type,name) values('imbc','IMBC cache QA') returning id")).rows[0]!.id;
    const email = `${randomUUID()}@cache.local`;
    const account = (await pool.query<{ id: string }>("insert into user_accounts(organization_id,role,state,email,full_name) values($1,'expert','active',$2,'QA expert') returning id", [imbc, email])).rows[0]!.id;
    expert = { id: account, organizationId: imbc, organizationType: 'imbc', role: 'expert', email, fullName: null, locale: 'en' } as AuthUser;
    const db = drizzle(pool, { schema, casing: 'snake_case' }) as unknown as Database;
    diligence = new DiligenceService(pool, new AuditService(db));
    const password = randomUUID();
    await pool.query(`create role ${pg.escapeIdentifier(role)} login password '${password}'`);
    await applyAppRoleGrants(pool, role);
    const url = new URL(nativeContext().connectionString);
    url.username = role;
    url.password = password;
    app = new pg.Pool({ connectionString: url.href, max: 3 });
  });
  afterAll(async () => {
    await app?.end();
    await pool?.end();
  });

  it('answers like the full guard, stores one result per version and serves it again without the full check', async () => {
    await agreeEverywhere(pool);
    const [g] = graphs;
    expect((await state(pool, g!.profile))).toEqual({ plain: true, cached: true });
    expect(await state(pool, graphs[4]!.profile)).toEqual({ plain: false, cached: false });
    expect(await stored(pool, g!.profile)).toBe(1);
  });

  it('every input table has the insert, update, delete and truncate triggers', async () => {
    const { rows } = await pool.query<{ table: string; n: number }>(`select c.relname as table, count(*)::int n from pg_trigger t
      join pg_class c on c.oid=t.tgrelid where t.tgname like 'catalog_projection_cache_%' and not t.tgisinternal group by 1 order by 1`);
    expect(Object.fromEntries(rows.map((r) => [r.table, r.n]))).toEqual(Object.fromEntries([...INPUTS].sort().map((t) => [t, 4])));
  });

  it('a write to any organization-bearing input bumps the version in the same transaction and turns the result into a miss', async () => {
    // Verified section content refuses UPDATE (its own immutability guard): the same tables are probed on the draft
    // profile too, whose working revisions are writable. Diligence is changed only by its writer (separate test).
    const coverage: Record<string, string> = {};
    for (const [fixture, g] of [['published', graphs[1]!], ['draft', graphs[4]!]] as const) for (const table of ORG_ROWS) {
      const client = await pool.connect();
      try {
        await client.query('begin');
        await state(client, g.profile); // warm under the current version
        const before = await version(client, g.org);
        await client.query('savepoint probe');
        const touched = await client.query(`update ${pg.escapeIdentifier(table)} set organization_id=organization_id where organization_id=$1`, [g.org])
          .then((r) => r.rowCount ?? 0, async () => { await client.query('rollback to savepoint probe'); return -1; });
        if (touched > 0) expect(await version(client, g.org), table).toBe(before + 1);
        else if (touched === 0) expect(await version(client, g.org), table).toBe(before); // no row of this table yet
        const outcome = touched > 0 ? `bumped (${touched} rows)` : touched === 0 ? 'no rows' : 'update refused by its own guard';
        coverage[table] = coverage[table]?.includes('bumped') ? coverage[table]! : `${fixture}: ${outcome}`;
        await agreeEverywhere(client);
      } finally {
        await client.query('rollback');
        client.release();
      }
    }
    writeNativeArtifact('projection-cache-coverage.json', JSON.stringify(coverage, null, 1));
    const unbumped = Object.entries(coverage).filter(([, value]) => !value.includes('bumped')).map(([table]) => table);
    expect(unbumped).toEqual(['due_diligence_record']);
  });

  it('archive, diligence, organization BIN, profile verification, sections and the projection map flip the cached result at once', async () => {
    const g = graphs[2]!;
    const flips: [string, string, unknown[]][] = [
      ['archive', "insert into admin_registry_state(profile_id,archived,version,changed_by) values ($1,true,1,$2)", [g.profile, g.actor.id]],
      ['organization BIN', "update organizations set bin='000000000999' where id=$1", [g.org]],
      ['verification', "update manufacturer_profile set verified_at=verified_at+interval '1 second' where id=$1", [g.profile]],
      ['section pointer', "update profile_section set verified_revision_id=null where profile_id=$1 and kind='production'", [g.profile]],
      ['projection map', "delete from catalog_projection_section where profile_id=$1 and kind='certificates'", [g.profile]],
      ['published row', "delete from catalog_visible where profile_id=$1", [g.profile]],
    ];
    const outcomes: Record<string, string> = {};
    for (const [name, statement, params] of flips) {
      const client = await pool.connect();
      try {
        await client.query('begin');
        expect(await state(client, g.profile)).toEqual({ plain: true, cached: true });
        await client.query('savepoint probe');
        try {
          await client.query(statement, params);
          const after = await state(client, g.profile);
          expect(after.cached, name).toBe(after.plain);
          outcomes[name] = after.plain ? 'unchanged' : 'hidden';
        } catch (error) {
          await client.query('rollback to savepoint probe');
          outcomes[name] = 'refused: ' + (error as { code?: string }).code;
        }
      } finally {
        await client.query('rollback');
        client.release();
      }
      // The rolled-back change left no trace: the previous cached result is current again.
      expect(await state(pool, g.profile)).toEqual({ plain: true, cached: true });
    }
    writeNativeArtifact('projection-cache-flips.json', JSON.stringify(outcomes, null, 1));
    // Diligence through its writer, committed: red hides the profile at once, amber shows it again.
    await setDiligence(g, 'red');
    expect(await state(pool, g.profile)).toEqual({ plain: false, cached: false });
    await setDiligence(g, 'amber');
    expect(await state(pool, g.profile)).toEqual({ plain: true, cached: true });
    for (const name of ['archive', 'organization BIN', 'verification', 'projection map', 'published row'])
      expect(outcomes[name], name).toBe('hidden');
    // The verified section pointer may be protected by its own guard; when it can change, the result follows it.
    expect(outcomes['section pointer']).toMatch(/^(hidden|refused: )/);
  });

  it('a committed change is seen by the next reader, an older snapshot keeps its own consistent answer', async () => {
    const g = graphs[3]!;
    const reader = await pool.connect(), writer = await pool.connect();
    try {
      await pool.query('select catalog_projection_cache_reset()');
      await reader.query('begin isolation level repeatable read');
      await reader.query('select 1'); // the snapshot predates the change below
      await setDiligence(g, 'red');
      // The old snapshot still sees green diligence: true is its right answer, computed after the commit and stored
      // under the old version only.
      expect(await state(reader, g.profile)).toEqual({ plain: true, cached: true });
      expect(await state(reader, g.profile)).toEqual({ plain: true, cached: true });
      await reader.query('commit');
      expect(await state(pool, g.profile)).toEqual({ plain: false, cached: false });
      await setDiligence(g, 'green');
      expect(await state(pool, g.profile)).toEqual({ plain: true, cached: true });
    } finally {
      await reader.query('rollback').catch(() => undefined);
      reader.release();
      writer.release();
    }
  });

  it('two readers missing the same result at once both answer; no serialization error reaches the reader', async () => {
    const g = graphs[0]!;
    await pool.query("update organizations set name=name||'' where id=$1", [g.org]); // no BIN change: no bump
    await pool.query('update catalog_visible set refreshed_at=refreshed_at where profile_id=$1', [g.profile]); // bump
    const a = await pool.connect(), b = await pool.connect();
    try {
      await a.query('begin isolation level repeatable read');
      await b.query('begin isolation level repeatable read');
      await a.query('select 1'); await b.query('select 1'); // both snapshots taken before either stores
      expect(await state(a, g.profile)).toEqual({ plain: true, cached: true });
      await a.query('commit');
      expect(await state(b, g.profile)).toEqual({ plain: true, cached: true }); // its insert conflicts with a's
      await b.query('commit');
      expect(await stored(pool, g.profile)).toBe(1);
    } finally {
      a.release();
      b.release();
    }
  });

  it('the application role reads through the guard only; it can neither read nor forge the cache', async () => {
    const g = graphs[1]!;
    expect((await app.query('select catalog_projection_current_cached($1) v', [g.profile])).rows[0].v).toBe(true);
    for (const statement of [
      'select * from catalog_projection_check',
      'select * from catalog_projection_input_version',
      `insert into catalog_projection_check values ('${g.profile}','${g.org}',999,1,true)`,
      'update catalog_projection_epoch set epoch=epoch+1',
      'select catalog_projection_cache_reset()',
    ]) await expect(app.query(statement), statement).rejects.toMatchObject({ code: '42501' });
    // A read-only transaction of the application still answers (the result is not stored).
    const client = await app.connect();
    try {
      await client.query('begin read only');
      await pool.query('update catalog_visible set refreshed_at=refreshed_at where profile_id=$1', [g.profile]);
      expect((await client.query('select catalog_projection_current_cached($1) v', [g.profile])).rows[0].v).toBe(true);
      await client.query('commit');
    } finally {
      client.release();
    }
  });

  it('a reset (truncate of an input, repaired data) makes every stored result a miss', async () => {
    await agreeEverywhere(pool);
    await pool.query('select catalog_projection_cache_reset()');
    expect(Number((await pool.query('select count(*) n from catalog_projection_check')).rows[0].n)).toBe(0);
    await agreeEverywhere(pool);
  });
});
