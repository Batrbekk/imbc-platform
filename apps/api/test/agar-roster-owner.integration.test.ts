import 'reflect-metadata';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { nativeContext } from './support/native-cohort.js';
import { closeNativePool } from './support/native-peer-drain.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

// OP-01 / OPR-04: owner reconciliation, concurrency and explicit cessation in a disposable database.
describe.skipIf(!process.env.TEST_DATABASE_URL)('AGAR owner reconciliation', () => {
  let pool: pg.Pool, workflow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>;
  let listed: string, omitted: string, omittedId: string, draftId: string, dir: string;
  const header = 'bin,year,status,source\n';
  const line = (bin: string, year: number, status = 'under_assessment') =>
    `${bin},${year},${status},PRIVATE_DECISION\n`;
  function importFile(mode: '--check' | '--apply', csv: string) {
    const url = new URL(nativeContext().connectionString),
      file = join(dir, 'roster.csv');
    const tool = fileURLToPath(new URL('../src/database/agar-roster-import.ts', import.meta.url));
    writeFileSync(file, csv);
    return new Promise<{ status: number | null; report: Record<string, unknown> }>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [tool, mode, '--database', decodeURIComponent(url.pathname.slice(1)), file],
        {
          env: {
            ...process.env,
            PGHOST: url.hostname,
            PGPORT: url.port,
            PGUSER: decodeURIComponent(url.username),
            PGPASSWORD: decodeURIComponent(url.password),
          },
          stdio: ['ignore', 'pipe', 'ignore'],
          timeout: 20000,
        },
      );
      let output = '';
      child.stdout.setEncoding('utf8').on('data', (data) => {
        output += data;
      });
      child.on('error', reject);
      child.on('close', (status) => {
        try {
          resolve({ status, report: JSON.parse(output) });
        } catch {
          reject(new Error('CLI returned no JSON report'));
        }
      });
    });
  }
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'agar-owner-'));
    pool = openTestPool();
    await resetDatabase(pool);
    await migrateThrough(pool);
    const a = await seedSubmissionProfile(pool),
      b = await seedSubmissionProfile(pool),
      draft = await seedSubmissionProfile(pool);
    workflow = await createVerifiedFixtureWorkflow(pool);
    for (const g of [a, b]) {
      await workflow.verify(g);
      await workflow.green(g);
    }
    omittedId = b.profile;
    draftId = draft.profile;
    listed = (await pool.query('select bin from catalog_visible where profile_id=$1', [a.profile])).rows[0].bin;
    omitted = (await pool.query('select bin from catalog_visible where profile_id=$1', [b.profile])).rows[0].bin;
  }, 60000);
  afterAll(async () => {
    try {
      await workflow?.close();
    } finally {
      if (pool) await closeNativePool(pool);
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  it('lists omitted visible participants only in the supplied years, and changes status only on explicit instruction', async () => {
    const year = 2009,
      csv = header + line(listed, year);
    await pool.query(
      "insert into agar_program_participant(program_year,profile_id,status,source_reference) values ($1,$2,'under_assessment','PRIVATE_EXISTING'),($3,$2,'ceased','PRIVATE_OTHER_YEAR'),($1,$4,'under_assessment','PRIVATE_HIDDEN')",
      [year, omittedId, year + 1, draftId],
    );
    const dry = await importFile('--check', csv);
    expect(dry.status).toBe(0);
    expect(dry.report.missingFromFile).toEqual([{ year, bin: omitted, status: 'under_assessment' }]);
    expect(dry.report.unverifiable).toEqual([{ year, count: 1 }]);
    expect(JSON.stringify(dry.report)).not.toMatch(/PRIVATE_|source_reference|profileId/);
    expect((await importFile('--apply', csv)).report).toMatchObject({ applied: true, inserted: 1, updated: 0 });
    const status = async () =>
      (
        await pool.query('select status from agar_program_participant where profile_id=$1 and program_year=$2', [
          omittedId,
          year,
        ])
      ).rows[0].status;
    expect(await status()).toBe('under_assessment');
    const explicit = csv + line(omitted, year, 'ceased');
    expect((await importFile('--check', explicit)).report.missingFromFile).toEqual([]);
    expect((await importFile('--apply', explicit)).report).toMatchObject({ applied: true, updated: 1 });
    expect(await status()).toBe('ceased');
  }, 30000);

  it('returns a retryable result for a second real import and keeps exactly one audit event', async () => {
    const year = 2012,
      csv = header + line(listed, year),
      gate = await pool.connect();
    let first: ReturnType<typeof importFile> | undefined;
    try {
      await gate.query(`create function agar_fixture_hold() returns trigger language plpgsql as $$ begin perform pg_advisory_xact_lock(473621); return null; end $$;
        create trigger agar_fixture_hold before insert on agar_program_participant for each statement execute function agar_fixture_hold();`);
      await gate.query('select pg_advisory_lock(473621)');
      first = importFile('--apply', csv);
      await expect
        .poll(
          async () =>
            (
              await pool.query(
                "select count(*)::int as n from pg_stat_activity where datname=current_database() and application_name='imbc-agar-owner-import' and wait_event='advisory'",
              )
            ).rows[0].n,
          { timeout: 7000, interval: 35 },
        )
        .toBe(1);
      const second = await importFile('--apply', csv);
      expect(second).toEqual({ status: 2, report: { applied: false, error: 'concurrent_import_retry' } });
      await gate.query('select pg_advisory_unlock(473621)');
      expect(await first).toMatchObject({ status: 0, report: { applied: true, inserted: 1 } });
      expect(await importFile('--apply', csv)).toMatchObject({ status: 0, report: { applied: true, unchanged: 1 } });
      expect(
        (
          await pool.query(
            "select count(*)::int n from audit_entries where action='agar.program_roster.imported' and object_id like $1",
            [year + ':%'],
          )
        ).rows[0].n,
      ).toBe(1);
    } finally {
      try {
        await gate.query('select pg_advisory_unlock_all()');
        if (first) await first;
        await gate.query(
          'drop trigger if exists agar_fixture_hold on agar_program_participant; drop function if exists agar_fixture_hold()',
        );
      } finally {
        gate.release();
      }
    }
  }, 30000);
});
