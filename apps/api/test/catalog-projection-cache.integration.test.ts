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
// NFR-06: 0121 is applied to a database the previous version (0120) already filled; the guard keeps its body and answers.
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
/** Words of the guard bodies that are table names but not inputs: the CTE `certificates` and the section kind 'production'. */
const NOT_INPUTS = ['certificates', 'production'];
const GUARDS = ['catalog_projection_current(uuid)', 'catalog_projection_graph_valid(uuid)', 'agar_cdp_verified_graph_valid(uuid)'];
const PREVIOUS = '0120_agar_roster_updated_at_read';
/** Deterministic PRNG for the property test (mulberry32). */
const prng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

describe.skipIf(!databaseUrl)('catalog projection guard cache (0121, OPR-01, GEN-08)', () => {
  vi.setConfig({ testTimeout: 120000, hookTimeout: 300000 });
  let pool: pg.Pool;
  let app: pg.Pool;
  const graphs: Graph[] = [];
  const previous = { body: '', answers: [] as boolean[] };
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
    // NFR-06: the fixture is written by the previous version's schema; 0121 is applied to the filled database.
    await migrateThrough(pool, PREVIOUS);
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
    previous.body = (await pool.query<{ body: string }>(
      "select pg_get_functiondef('catalog_projection_current(uuid)'::regprocedure) body")).rows[0]!.body;
    for (const g of graphs) previous.answers.push((await pool.query<{ v: boolean }>('select catalog_projection_current($1) v', [g.profile])).rows[0]!.v);
    await migrateThrough(pool);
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

  it('NFR-06: on the database of the previous version the guard keeps its signature, body and answers', async () => {
    expect((await pool.query<{ body: string }>("select pg_get_functiondef('catalog_projection_current(uuid)'::regprocedure) body")).rows[0]!.body)
      .toBe(previous.body);
    expect(previous.answers).toEqual([true, true, true, true, false]);
    for (const [i, g] of graphs.entries()) expect(await state(pool, g.profile), `profile ${i}`).toEqual({ plain: previous.answers[i], cached: previous.answers[i] });
    // Rows written before 0121 carry no input version yet: their results are stored under version 0 until the next write.
    for (const g of graphs) expect(await version(pool, g.org)).toBe(0);
    expect(Number((await pool.query('select count(*) n from catalog_projection_check where version=0')).rows[0].n)).toBe(graphs.length);
    const reader = (await pool.query<{ volatility: string; definer: boolean }>(`select provolatile as volatility, prosecdef as definer
      from pg_proc where oid='catalog_projection_current_cached(uuid)'::regprocedure`)).rows[0]!;
    // STABLE: every read of the reader, including the full check on a miss, uses the calling query's snapshot.
    expect(reader).toEqual({ volatility: 's', definer: true });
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
      join pg_class c on c.oid=t.tgrelid where t.tgname like 'catalog_projection_cache_%' and t.tgname<>'catalog_projection_cache_owner_only'
      and not t.tgisinternal and t.tgenabled='O' group by 1 order by 1`);
    expect(Object.fromEntries(rows.map((r) => [r.table, r.n]))).toEqual(Object.fromEntries([...INPUTS].sort().map((t) => [t, 4])));
    const guarded = await pool.query<{ table: string }>(`select c.relname as table from pg_trigger t join pg_class c on c.oid=t.tgrelid
      where t.tgname='catalog_projection_cache_owner_only' order by 1`);
    expect(guarded.rows.map((r) => r.table)).toEqual(['catalog_projection_check', 'catalog_projection_epoch', 'catalog_projection_input_version']);
  });

  it('the guard bodies read no table outside the inputs (a new input needs its triggers and a reset)', async () => {
    const { rows } = await pool.query<{ table: string }>(`select c.relname as table from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='public' and c.relkind in ('r','p') and (select string_agg(p.prosrc,' ') from pg_proc p
        where p.oid=any(array[${GUARDS.map((g) => `'${g}'::regprocedure`).join(',')}])) ~ ('\\m'||c.relname||'\\M') order by 1`);
    expect(rows.map((r) => r.table).filter((t) => !NOT_INPUTS.includes(t))).toEqual([...INPUTS].sort());
  });

  it('rows inserted after 0121 give their organization an input version (INSERT triggers)', async () => {
    const draft = await seedSubmissionProfile(pool);
    expect(await version(pool, draft.org)).toBeGreaterThan(0);
    expect(await state(pool, draft.profile)).toEqual({ plain: false, cached: false });
  });

  it('a write to any organization-bearing input bumps the version in the same transaction and turns the result into a miss', async () => {
    // Verified section content refuses UPDATE (its own immutability guard): the same tables are probed on the draft
    // profile too, whose working revisions are writable. Diligence is changed only by its writer (separate test).
    const coverage: Record<string, string> = {};
    const deletes: Record<string, string> = {};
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
        // DELETE path of the same trigger function (FK and immutability guards may refuse it: then nothing changed).
        await client.query('savepoint probe_delete');
        const beforeDelete = await version(client, g.org);
        const deleted = await client.query(`delete from ${pg.escapeIdentifier(table)} where organization_id=$1`, [g.org])
          .then((r) => r.rowCount ?? 0, async () => { await client.query('rollback to savepoint probe_delete'); return -1; });
        if (deleted > 0) {
          // FK cascades into other inputs bump again.
          expect(await version(client, g.org), `${table} delete`).toBeGreaterThan(beforeDelete);
          deletes[table] = 'bumped';
          await agreeEverywhere(client);
        } else deletes[table] ??= deleted === 0 ? 'no rows' : 'refused';
        await client.query('rollback to savepoint probe_delete');
      } finally {
        await client.query('rollback');
        client.release();
      }
    }
    writeNativeArtifact('projection-cache-coverage.json', JSON.stringify({ update: coverage, delete: deletes }, null, 1));
    // At least the rows a republication replaces are deletable and bump the version.
    expect(Object.entries(deletes).filter(([, v]) => v === 'bumped').map(([t]) => t)).toEqual(expect.arrayContaining(['catalog_visible', 'catalog_projection_section']));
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

  it('two readers missing the same result at once both answer without waiting or a serialization error', async () => {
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
      // b's snapshot does not see a's stored row: b stores the same answer again (no unique key, nothing to wait for).
      expect(await state(b, g.profile)).toEqual({ plain: true, cached: true });
      await b.query('commit');
      expect(await stored(pool, g.profile)).toBe(2);
      expect(await state(pool, g.profile)).toEqual({ plain: true, cached: true });
      // The next write of the organization removes both.
      await pool.query('update catalog_visible set refreshed_at=refreshed_at where profile_id=$1', [g.profile]);
      expect(await stored(pool, g.profile)).toBe(0);
    } finally {
      a.release();
      b.release();
    }
  });

  it("a reader never waits for another transaction's uncommitted stored result (read committed, as the pull API)", async () => {
    const g = graphs[0]!;
    await pool.query('update catalog_visible set refreshed_at=refreshed_at where profile_id=$1', [g.profile]); // miss for everyone
    const holder = await pool.connect(), reader = await pool.connect();
    try {
      await holder.query('begin isolation level repeatable read');
      expect(await state(holder, g.profile)).toEqual({ plain: true, cached: true }); // stored, not committed
      expect(await stored(holder, g.profile)).toBe(1);
      await reader.query("set statement_timeout='3s'");
      await reader.query("set lock_timeout='1s'");
      await reader.query('begin isolation level read committed');
      const started = performance.now();
      expect(await state(reader, g.profile)).toEqual({ plain: true, cached: true });
      expect(performance.now() - started).toBeLessThan(1000);
      await reader.query('commit');
      expect(await stored(pool, g.profile)).toBe(1); // the reader's own row; the holder's is still uncommitted
    } finally {
      await holder.query('rollback').catch(() => undefined);
      await reader.query('rollback').catch(() => undefined);
      await reader.query('reset statement_timeout; reset lock_timeout').catch(() => undefined);
      holder.release();
      reader.release();
    }
  });

  it('read-only and serializable transactions answer like the full guard and store nothing', async () => {
    const g = graphs[1]!;
    await pool.query('update catalog_visible set refreshed_at=refreshed_at where profile_id=$1', [g.profile]);
    for (const mode of ['read only', 'isolation level serializable']) {
      const client = await pool.connect();
      try {
        await client.query(`begin ${mode}`);
        expect(await state(client, g.profile), mode).toEqual({ plain: true, cached: true });
        expect(await state(client, g.profile), mode).toEqual({ plain: true, cached: true });
        expect(await stored(client, g.profile), mode).toBe(0);
        await client.query('commit');
      } finally {
        client.release();
      }
    }
    expect(await stored(pool, g.profile)).toBe(0);
  });

  it('a redefined guard function is never answered from results of the previous body', async () => {
    const g = graphs[1]!;
    const definition = async (fn: string) =>
      (await pool.query<{ body: string }>(`select pg_get_functiondef('${fn}'::regprocedure) body`)).rows[0]!.body;
    const epoch = async () => Number((await pool.query('select epoch from catalog_projection_epoch')).rows[0].epoch);
    const original = await definition('catalog_projection_graph_valid(uuid)');
    expect(await state(pool, g.profile)).toEqual({ plain: true, cached: true });
    const before = await epoch();
    try {
      // The same body again (a migration re-running CREATE OR REPLACE) and a GRANT on a guard function: same bodies,
      // the stored results stay usable.
      await pool.query(original);
      await pool.query(`grant execute on function catalog_projection_current(uuid) to ${pg.escapeIdentifier(role)}`);
      await pool.query('update catalog_visible set refreshed_at=refreshed_at where profile_id=$1', [g.profile]);
      expect(await state(pool, g.profile)).toEqual({ plain: true, cached: true });
      expect(await stored(pool, g.profile)).toBe(1);
      await pool.query('select catalog_projection_cache_sync()'); // release step: same bodies, results and epoch kept
      expect(await epoch()).toBe(before);
      expect(await stored(pool, g.profile)).toBe(1);
      // A different body that hides everyone, without a reset: the stored true is never used.
      const hiding = original.replace('SELECT coalesce(', 'SELECT false AND coalesce(');
      expect(hiding).not.toBe(original);
      await pool.query(hiding);
      expect((await pool.query('select catalog_projection_graph_valid($1) v', [g.profile])).rows[0].v).toBe(false);
      expect(await state(pool, g.profile)).toEqual({ plain: false, cached: false });
      expect(await stored(pool, g.profile)).toBe(1); // the old true is still there, unused; nothing new is stored
      await pool.query('select catalog_projection_cache_sync()'); // a changed body resets
      expect(await epoch()).toBe(before + 1);
      expect(await state(pool, g.profile)).toEqual({ plain: false, cached: false });
    } finally {
      await pool.query(original);
      await pool.query('select catalog_projection_cache_sync()');
    }
    expect(await epoch()).toBe(before + 2);
    expect(await state(pool, g.profile)).toEqual({ plain: true, cached: true });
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
      'select catalog_projection_cache_sync()',
      'select catalog_projection_guard_definition()',
      `select catalog_projection_store('${g.profile}','${g.org}',999,1,true)`,
      `select catalog_projection_bump(array['${g.org}'::uuid])`,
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
    expect(await stored(pool, g.profile)).toBe(0);
  });

  it("NFR-06: after the previous version's grant step (CRUD on all tables) the role still cannot forge the cache", async () => {
    const g = graphs[1]!;
    // What applyAppRoleGrants of 0120 does: it does not know the cache tables.
    await pool.query(`grant select, insert, update, delete on all tables in schema public to ${pg.escapeIdentifier(role)}`);
    try {
      for (const statement of [
        `insert into catalog_projection_check values ('${g.profile}','${g.org}',999,1,false)`,
        `update catalog_projection_input_version set version=version+1 where organization_id='${g.org}'`,
        'delete from catalog_projection_check',
        'update catalog_projection_epoch set epoch=epoch',
      ]) await expect(app.query(statement), statement).rejects.toMatchObject({ code: '42501' });
      // The previous version's writes to the inputs still work and bump through the SECURITY DEFINER triggers.
      const before = await version(pool, g.org);
      await app.query('update catalog_visible set refreshed_at=refreshed_at where profile_id=$1', [g.profile]);
      expect(await version(pool, g.org)).toBe(before + 1);
      expect((await app.query('select catalog_projection_current($1) plain, catalog_projection_current_cached($1) cached', [g.profile])).rows[0])
        .toEqual({ plain: true, cached: true });
    } finally {
      await applyAppRoleGrants(pool, role);
    }
  });

  it('property: through a random sequence of committed changes every reader answers like the full guard', async () => {
    // Reversible changes of four kinds of inputs, committed; after each: a read-committed reader, a repeatable-read
    // reader whose snapshot predates all of them, and the writer's own transaction must all agree with the full guard.
    const random = prng(20261204);
    const flipsDone: Record<string, number> = {};
    const archived = new Set<string>(), binMoved = new Set<string>(), shifted = new Set<string>();
    const originalBin = new Map<string, string>();
    for (const g of graphs.slice(0, 4))
      originalBin.set(g.org, (await pool.query<{ bin: string }>('select bin from organizations where id=$1', [g.org])).rows[0]!.bin);
    const changes: Record<string, (g: Graph, q: Q) => Promise<void>> = {
      archive: async (g, q) => {
        const on = !archived.has(g.profile);
        await q.query(`insert into admin_registry_state(profile_id,archived,version,changed_by) values ($1,$2,1,$3)
          on conflict (profile_id) do update set archived=excluded.archived, version=admin_registry_state.version+1`, [g.profile, on, g.actor.id]);
        if (on) archived.add(g.profile); else archived.delete(g.profile);
      },
      bin: async (g, q) => {
        const moved = !binMoved.has(g.org);
        await q.query('update organizations set bin=$2 where id=$1', [g.org, moved ? '99' + originalBin.get(g.org)!.slice(2) : originalBin.get(g.org)]);
        if (moved) binMoved.add(g.org); else binMoved.delete(g.org);
      },
      verification: async (g, q) => {
        const on = !shifted.has(g.profile);
        await q.query(`update manufacturer_profile set verified_at=verified_at+$2::interval where id=$1`, [g.profile, on ? '1 second' : '-1 second']);
        if (on) shifted.add(g.profile); else shifted.delete(g.profile);
      },
      diligence: async (g) => {
        const result = (await pool.query<{ result: string }>('select result from due_diligence_record where profile_id=$1', [g.profile])).rows[0]?.result;
        await setDiligence(g, result === 'red' ? 'green' : 'red');
      },
    };
    const names = Object.keys(changes);
    const seen = new Map<string, boolean>(graphs.map((g) => [g.profile, previous.answers[graphs.indexOf(g)]!]));
    const old = await pool.connect();
    try {
      await old.query('begin isolation level repeatable read');
      await agreeEverywhere(old); // the old snapshot is taken here
      for (let step = 0; step < 24; step++) {
        const name = names[Math.floor(random() * names.length)]!;
        const g = graphs[Math.floor(random() * 4)]!;
        if (name === 'diligence') await changes[name]!(g, pool);
        else {
          const writer = await pool.connect();
          try {
            await writer.query('begin');
            await changes[name]!(g, writer);
            await agreeEverywhere(writer); // the writer reads its own uncommitted change through the cache
            await writer.query('commit');
          } catch (error) {
            await writer.query('rollback');
            throw error;
          } finally {
            writer.release();
          }
        }
        await agreeEverywhere(pool);
        await agreeEverywhere(old);
        // The reference is the full guard (a diligence write also republishes the card, so a simple model would lie).
        const now = (await state(pool, g.profile)).plain;
        if (now !== seen.get(g.profile)) flipsDone[name] = (flipsDone[name] ?? 0) + 1;
        seen.set(g.profile, now);
      }
      await old.query('commit');
    } finally {
      await old.query('rollback').catch(() => undefined);
      old.release();
    }
    writeNativeArtifact('projection-cache-property.json', JSON.stringify({ visibilityFlipsBy: flipsDone }, null, 1));
    // Restore the fixture; the last diligence write republishes the card from the restored inputs.
    for (const g of graphs.slice(0, 4)) {
      if (archived.has(g.profile)) await changes.archive!(g, pool);
      if (binMoved.has(g.org)) await changes.bin!(g, pool);
      if (shifted.has(g.profile)) await changes.verification!(g, pool);
      await setDiligence(g, 'green');
      expect(await state(pool, g.profile)).toEqual({ plain: true, cached: true });
    }
    // The sequence really changed visibility, through more than one kind of input.
    expect(Object.values(flipsDone).reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(4);
    expect(Object.keys(flipsDone).length).toBeGreaterThanOrEqual(2);
  });

  it('a reset (truncate of an input, repaired data) makes every stored result a miss', async () => {
    await agreeEverywhere(pool);
    await pool.query('select catalog_projection_cache_reset()');
    expect(Number((await pool.query('select count(*) n from catalog_projection_check')).rows[0].n)).toBe(0);
    await agreeEverywhere(pool);
    // TRUNCATE of an input (rolled back here) changes the epoch in the same transaction.
    const client = await pool.connect();
    try {
      await client.query('begin');
      const before = Number((await client.query('select epoch from catalog_projection_epoch')).rows[0].epoch);
      await client.query('truncate equipment_product_line');
      expect(Number((await client.query('select epoch from catalog_projection_epoch')).rows[0].epoch)).toBe(before + 1);
      expect(Number((await client.query('select count(*) n from catalog_projection_check')).rows[0].n)).toBe(0);
      await agreeEverywhere(client);
    } finally {
      await client.query('rollback');
      client.release();
    }
  });
});
