import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { computeBinCheckDigit } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import type { Env } from '../src/config/env.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import { QUEUES } from '../src/jobs/queues.js';
import { AdataDispatcher } from '../src/modules/adata/adata-dispatcher.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { PREVIOUS_ADATA_DILIGENCE_SCHEMA_SHA256 } from '../src/modules/due-diligence/adata-normalizer.js';
import { DiligenceService } from '../src/modules/due-diligence/diligence.service.js';
import { type DiligenceEvidence } from '../src/modules/due-diligence/scoring.js';
import { normalizedDiligenceReceipt, unavailableDiligenceReceipt } from '../src/modules/due-diligence/source-receipt.js';
import { recordDiligenceSourceReceipt } from '../src/modules/due-diligence/source-snapshot-store.js';
import { InitialImportService } from '../src/modules/initial-import/initial-import.service.js';
import { ProfilesService } from '../src/modules/profiles/profiles.service.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { fixtureWorkbook, inline } from './support/initial-workbook.js';

describe.skipIf(!process.env.TEST_DATABASE_URL)('automatic Adata intent on the ordinary runtime role', () => {
  const role = 'adata_dispatch_test_app';
  let roleCreated = false;
  let pool: pg.Pool, app: pg.Pool, db: Database, boss: PgBoss, audit: AuditService;
  let expert: AuthUser, director: AuthUser;
  const dispatcher = (env: Partial<Env> = {}) => new AdataDispatcher(app, boss, {
    PROCESS_ROLE: 'worker', ADATA_API_TOKEN: 'synthetic-unused', ADATA_MONTHLY_LIMIT: 3000,
    ADATA_AUTOMATIC_DISPATCH_ENABLED: true, ...env,
  } as Env, audit);

  beforeAll(async () => {
    pool = openTestPool();
    await resetDatabase(pool);
    await migrateThrough(pool);
    const escaped = pg.escapeIdentifier(role);
    await pool.query(`create role ${escaped} nologin`);
    roleCreated = true;
    await applyAppRoleGrants(pool, role);
    boss = new PgBoss({ connectionString: process.env.TEST_DATABASE_URL, schema: 'pgboss_auth_test', schedule: false });
    await boss.start();
    await boss.createQueue(QUEUES.adataPrefill);
    await pool.query(`grant usage on schema pgboss_auth_test to ${escaped};
      grant select,insert,update,delete on all tables in schema pgboss_auth_test to ${escaped}`);
    app = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, options: `-c role=${role}`, max: 5 });
    db = drizzle(app, { schema, casing: 'snake_case' });
    audit = new AuditService(db);
    const org = (await pool.query("select id from organizations where type='imbc'")).rows[0].id;
    const make = async (role: 'expert' | 'director'): Promise<AuthUser> => {
      const email = `${randomUUID()}@adata-dispatch.local`;
      const { rows: [account] } = await pool.query(
        "insert into user_accounts(organization_id,email,role,state) values ($1,$2,$3,'active') returning id",
        [org, email, role],
      );
      return { id: account.id, role, email, fullName: null, organizationId: org, organizationType: 'imbc', locale: 'en' };
    };
    [expert, director] = await Promise.all([make('expert'), make('director')]);
  }, 60000);

  afterAll(async () => {
    await app?.end();
    await boss?.stop();
    if (roleCreated) {
      const escaped = pg.escapeIdentifier(role);
      await pool.query(`drop owned by ${escaped};drop role ${escaped}`);
    }
    await pool?.end();
  });

  async function queued() {
    return (await pool.query(
      "select data from pgboss_auth_test.job where name=$1 and state='created'", [QUEUES.adataPrefill],
    )).rows.map((r) => r.data);
  }

  it('dispatches only an accepted committed valid manufacturer target, retries the same unsent import next period', async () => {
    const service = new InitialImportService(app, audit);
    const row = (n: number, bin: string) =>
      inline(`C${n}`, 'Invented manufacturer') + inline(`D${n}`, bin) + inline(`O${n}`, 'Fixture product');
    const mockPrefix = '00110000100';
    const bins = ['001100000007', '001100000001', mockPrefix + computeBinCheckDigit(mockPrefix)];
    const { batchId } = await service.stage(expert, 'manufacturer', 'fixture.xlsx',
      fixtureWorkbook('manufacturer', bins.map((bin, i) => row(i + 2, bin))));
    const ids = (await pool.query('select id from import_row where batch_id=$1 order by excel_row_number', [batchId]))
      .rows.map(({ id }) => id);
    expect(ids).toHaveLength(3);
    const columns = Array.from({ length: 38 }, (_, i) => i < 26 ? String.fromCharCode(65 + i) : 'A' + String.fromCharCode(39 + i));
    for (let i = 0; i < bins.length; i++) {
      const n = i + 2;
      await service.resolve(expert, batchId, ids[i], {
        supersedesId: null,
        plan: {
          outcome: 'flagged', reason: 'Source company reconciled in the synthetic fixture.', evidenceCells: [`C${n}`, `D${n}`],
          columnDecisions: columns.map((column) => ({
            column, disposition: column === 'A' ? 'metadata' : ['C', 'D', 'O'].includes(column) ? 'mapped' : 'empty',
            reason: 'Invented SME column reconciliation.',
          })),
          manufacturer: {
            company: { bin: bins[i], legalName: 'Invented manufacturer' },
            products: [{ scopeKey: 'product-one', nameEn: 'Fixture product' }],
            identityDecision: 'Preserve the exact source checksum evidence.',
          },
        },
      });
    }
    const seal = await service.seal(expert, batchId);
    const acceptance = await service.accept(director, batchId, {
      reviewedRowIds: ids, mismatchedFields: 0, fieldsCompared: 38 * ids.length, conclusion: 'Synthetic source reviewed.',
    });
    const pins = { sealId: seal.sealId, acceptanceId: acceptance.acceptanceId, manifestSha256: seal.manifestSha256,
      sourceSha256: (await pool.query('select source_sha256 from import_batch where id=$1', [batchId])).rows[0].source_sha256 };
    expect(await dispatcher().run()).toBe(0);
    class FailedImport extends InitialImportService {
      protected override async mutationHook(phase: string) {
        if (phase === 'applied') {
          expect(await dispatcher().run()).toBe(0);
          throw new Error('fixture rollback after accepted apply before commit');
        }
      }
    }
    await expect(new FailedImport(app, audit).apply(expert, batchId, pins)).rejects.toThrow('fixture rollback');
    expect(await dispatcher().run()).toBe(0);
    expect(await queued()).toEqual([]);
    await service.apply(expert, batchId, pins);
    await pool.query(`insert into external_check(profile_id,organization_id,connector,is_mock)
      select p.id,o.id,'adata',true from manufacturer_profile p join organizations o on o.id=p.organization_id
      where o.bin=$1`, [bins[2]]);

    for (const gate of [{ PROCESS_ROLE: 'api' }, { ADATA_AUTOMATIC_DISPATCH_ENABLED: false },
      { ADATA_API_TOKEN: undefined }, { ADATA_MONTHLY_LIMIT: 0 }] as const)
      expect(await dispatcher(gate).run()).toBe(0);
    const appliedAt: Date = (await pool.query('select applied_at from import_apply_run where batch_id=$1', [batchId])).rows[0].applied_at;
    const at = new Date(appliedAt.getTime() + 1000);
    const results = await Promise.all([dispatcher().run(at), dispatcher().run(at)]);
    expect(results.reduce((n, x) => n + x, 0)).toBe(1);
    expect(await service.apply(expert, batchId, pins)).toMatchObject({ noChange: true });
    const { rows: [attempt] } = await pool.query('select id,trigger,bin,request_sent_at from external_check_attempt');
    expect(attempt).toMatchObject({ trigger: 'import', bin: bins[0], request_sent_at: null });
    expect(await queued()).toEqual([{ attemptId: attempt.id }]);
    expect((await pool.query("select diff from audit_entries where action='adata.read_requested' and object_id=$1", [attempt.id])).rows)
      .toEqual([{ diff: { origin: 'import', requeued: false } }]);
    expect(await dispatcher().run(at)).toBe(0);

    await boss.deleteAllJobs(QUEUES.adataPrefill);
    await pool.query("update external_check_attempt set state='quota_exhausted',completed_at=$2 where id=$1", [attempt.id, at]);
    expect(await dispatcher().run(at)).toBe(0);
    const later = new Date(at.getTime() + 35 * 86400_000);
    expect(await dispatcher().run(later)).toBe(1);
    expect(await queued()).toEqual([{ attemptId: attempt.id }]);
    expect((await pool.query('select count(*)::int n from adata_allowance')).rows[0].n).toBe(0);
    await boss.deleteAllJobs(QUEUES.adataPrefill);
    await pool.query("update external_check_attempt set state='not_configured',completed_at=$2 where id=$1", [attempt.id, later]);
    const paced = new Date(later.getTime() + 3600_000);
    expect(await dispatcher().run(new Date(paced.getTime() - 1))).toBe(0);
    expect(await dispatcher().run(paced)).toBe(1);
    expect(await queued()).toEqual([{ attemptId: attempt.id }]);
    await boss.deleteAllJobs(QUEUES.adataPrefill);
    await pool.query(`update external_check_attempt set state='unavailable',request_sent_at=$2,completed_at=$2,
      failure='interrupted' where id=$1`, [attempt.id, paced]);
    expect(await dispatcher().run(new Date(paced.getTime() + 35 * 86400_000))).toBe(0);
    expect(await queued()).toEqual([]);
  });

  it('uses Almaty end-of-month due date, defers pending answered evidence and keeps nonanswer history', async () => {
    const poolDb = drizzle(pool, { schema, casing: 'snake_case' });
    const diligence = new DiligenceService(app, audit);
    const fixture = async (n: number) => {
      const prefix = String(10000000000 + n);
      const bin = prefix + computeBinCheckDigit(prefix);
      const [org] = await poolDb.insert(schema.organizations).values({ bin, name: 'Invented company', type: 'manufacturer' }).returning();
      const [user] = await poolDb.insert(schema.userAccounts).values({
        organizationId: org!.id, email: `${randomUUID()}@adata-dispatch.local`, role: 'manufacturer', state: 'active',
      }).returning();
      const profileId = await new ProfilesService(poolDb).ensureDraft(org!.id, user!.id);
      return { profileId, organizationId: org!.id, bin };
    };
    const answered = await fixture(1);
    const noAnswer = await fixture(2);
    const mockOnly = await fixture(3);
    const mockedConnector = await fixture(4);
    const missingStart = await fixture(5);
    const wrongRetry = await fixture(6);
    // A legacy false customs flag was stored as a clear finding before its period semantics were corrected.
    const legacyCustoms: DiligenceEvidence = {
      group: 'company_enterprise', subjectIndex: 0, subjectName: 'Synthetic company', sourceOrder: 0,
      catalogId: 'company_enterprise.02',
      checkName: 'On the list of complex on-site customs inspections for the period Adata names — first half of the source current year',
      period: 'first half of the source current year', kind: 'boolean', value: false,
    };
    const record = async (
      f: typeof answered,
      time: string,
      state: 'answered' | 'no_answer' | 'mock',
      options: { mockCheck?: boolean; missingStart?: boolean; legacy?: boolean } = {},
    ) => {
      let receipt = state === 'no_answer' ? unavailableDiligenceReceipt('no_answer', false)
        : normalizedDiligenceReceipt({
          basic: { biin: f.bin, name_ru: 'Synthetic legal name' },
          riskFactor: { company: { bankrupt: f === answered } },
        }, { bin: f.bin, companyName: 'Fixture', isTestData: state === 'mock' });
      expect(receipt.state).toBe(state === 'no_answer' ? 'no_answer' : 'received');
      if (f === answered) expect(receipt.automaticResult).toBe('red');
      if (options.legacy) receipt = {
        ...receipt, schemaSha256: PREVIOUS_ADATA_DILIGENCE_SCHEMA_SHA256, evidence: [legacyCustoms],
      };
      return db.transaction(async (tx) => {
        await tx.execute(sql`insert into external_check(profile_id,organization_id,connector,is_mock)
          values(${f.profileId},${f.organizationId},'adata',${options.mockCheck ?? false}) on conflict(profile_id,connector) do nothing`);
        const { rows: [a] } = await tx.execute<{ id: string }>(sql`
          insert into external_check_attempt(external_check_id,trigger,state,bin,requested_at,request_sent_at,completed_at,is_test_data)
          select id,'sme_rerun','received',${f.bin},${time},${options.missingStart ? null : time},${time},${receipt.isTestData}
          from external_check where profile_id=${f.profileId} returning id`);
        await tx.execute(sql`update external_check set latest_attempt_id=${a!.id} where profile_id=${f.profileId}`);
        const snapshot = await recordDiligenceSourceReceipt(tx, { ...f, attemptId: a!.id, ...receipt });
        expect(snapshot).toBeTruthy();
        return snapshot;
      });
    };
    const original = '2026-01-30T21:00:00Z'; // 31 Jan in Almaty, due on 30 Apr.
    const due = new Date('2026-04-29T19:00:00Z');
    const pending = await record(answered, original, 'answered');
    const baseline = await record(noAnswer, original, 'answered');
    expect(await diligence.refresh(noAnswer.profileId, noAnswer.organizationId)).toBe(true);
    const rejected = await record(noAnswer, '2026-03-01T01:00:00Z', 'answered', { legacy: true });
    expect(await diligence.refresh(noAnswer.profileId, noAnswer.organizationId)).toBe(true);
    expect((await pool.query(`select diff from audit_entries where action='due_diligence.source_replayed' and object_id=$1`, [rejected])).rows)
      .toMatchObject([{ diff: { profileId: noAnswer.profileId, operationId: null, automaticResult: null } }]);
    expect((await pool.query('select source_snapshot_id from due_diligence_record where profile_id=$1', [noAnswer.profileId])).rows)
      .toEqual([{ source_snapshot_id: baseline }]);
    await record(noAnswer, '2026-04-01T01:00:00Z', 'no_answer');
    const markApplied = (snapshotId: string | null) => pool.query(
      "update diligence_refresh_outbox set state='applied',applied_snapshot_id=requested_snapshot_id where requested_snapshot_id=$1",
      [snapshotId],
    );
    await markApplied(await record(mockOnly, original, 'mock'));
    await markApplied(await record(mockedConnector, original, 'answered', { mockCheck: true }));
    await markApplied(await record(missingStart, original, 'answered', { missingStart: true }));
    await markApplied(await record(wrongRetry, original, 'answered'));
    const { rows: [quarantined] } = await pool.query(`insert into external_check_attempt
      (external_check_id,trigger,state,bin,requested_at,completed_at)
      select id,'quarterly','not_configured',$2,$3,$3 from external_check where profile_id=$1 returning id`,
    [wrongRetry.profileId, missingStart.bin, due]);
    await pool.query('update external_check set latest_attempt_id=$2 where profile_id=$1', [wrongRetry.profileId, quarantined.id]);
    expect(await dispatcher().run(new Date(due.getTime() - 1))).toBe(0);
    expect(await dispatcher().run(due)).toBe(1);
    expect(await diligence.refresh(answered.profileId, answered.organizationId)).toBe(true);
    expect((await pool.query('select result,source_snapshot_id from due_diligence_record where profile_id=$1', [answered.profileId])).rows)
      .toEqual([{ result: 'red', source_snapshot_id: pending }]);
    expect(await dispatcher({ ADATA_MONTHLY_LIMIT: 1 }).run(due)).toBe(0); // Existing queued work already uses the available slot.
    expect(await dispatcher().run(due)).toBe(1);
    expect(await dispatcher().run(new Date(due.getTime() + 3600_000))).toBe(0);
    const { rows } = await pool.query(`select c.profile_id,a.state,a.id from external_check_attempt a join external_check c
      on c.id=a.external_check_id where a.trigger='quarterly' and a.state='queued'`);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.profile_id).sort()).toEqual([answered.profileId, noAnswer.profileId].sort());
    expect(rows.every((r) => r.state === 'queued')).toBe(true);
    expect((await queued()).map((data) => Object.keys(data))).toEqual([['attemptId'], ['attemptId']]);
    expect((await pool.query(`select id,state,request_sent_at from external_check_attempt where id=$1`, [quarantined.id])).rows)
      .toEqual([{ id: quarantined.id, state: 'not_configured', request_sent_at: null }]);
  });

  it('reaches later due checks across ticks while more than a batch of older profiles are invalid or locked', async () => {
    const poolDb = drizzle(pool, { schema, casing: 'snake_case' });
    const bins: string[] = [];
    for (let i = 0; bins.length < 63; i++) {
      const prefix = String(11000000300 + i);
      const digit = computeBinCheckDigit(prefix);
      if (digit !== null) bins.push(prefix + (bins.length < 31 ? (digit + 1) % 10 : digit));
    }
    bins.push('110000003905'); // First weighted pass is 10; the second pass produces 5.
    const profiles = await poolDb.transaction(async (tx) => {
      const orgs = await tx.insert(schema.organizations)
        .values(bins.map((bin) => ({ bin, name: 'Invented capacity fixture', type: 'manufacturer' as const }))).returning();
      const profiles = await tx.insert(schema.manufacturerProfiles).values(orgs.map((o) => ({
        organizationId: o.id, status: 'draft' as const, binCheckDigitValid: true, // intentionally stale for first 31
      }))).returning();
      for (const [i, p] of profiles.entries()) {
        const o = orgs[i]!;
        const time = i < 62 ? '2026-01-01T00:00:00Z'
          : i === 62 ? '2026-04-01T00:00:00Z' : '2026-04-02T00:00:00Z';
        const { rows: [c] } = await tx.execute<{ id: string }>(sql`
          insert into external_check(profile_id,organization_id,connector) values(${p.id},${o.id},'adata') returning id`);
        const { rows: [a] } = await tx.execute<{ id: string }>(sql`
          insert into external_check_attempt(external_check_id,trigger,state,bin,requested_at,request_sent_at,completed_at)
          values(${c!.id},'sme_rerun','received',${o.bin},${time},${time},${time}) returning id`);
        await tx.execute(sql`update external_check set latest_attempt_id=${a!.id} where id=${c!.id}`);
        const receipt = normalizedDiligenceReceipt({
          basic: { biin: o.bin, name_ru: 'Synthetic legal name' }, riskFactor: { company: { bankrupt: false } },
        }, { bin: o.bin!, companyName: 'Fixture', isTestData: false });
        expect(receipt.state).toBe('received');
        const snapshot = await recordDiligenceSourceReceipt(tx, {
          profileId: p.id, organizationId: o.id, attemptId: a!.id, ...receipt,
        });
        expect(snapshot).toBeTruthy();
        await tx.execute(sql`update diligence_refresh_outbox set state='applied',applied_snapshot_id=requested_snapshot_id
          where profile_id=${p.id}`);
      }
      return profiles;
    });
    const checkIds = profiles.map((p) => p.id);
    const queuedProfiles = async () => (await pool.query<{ profile_id: string }>(`
      select c.profile_id from external_check_attempt a join external_check c on c.id=a.external_check_id
      where a.trigger='quarterly' and a.state='queued' and c.profile_id=any($1::uuid[]) order by a.requested_at`,
    [checkIds])).rows.map((r) => r.profile_id);
    const firstTick = new Date('2026-07-01T00:00:00Z');
    const secondTick = new Date('2026-07-02T00:00:00Z');
    const blocker = await pool.connect();
    try {
      await blocker.query('begin');
      await blocker.query('select id from manufacturer_profile where id=any($1::uuid[]) for no key update', [checkIds.slice(31, 62)]);
      expect(await dispatcher().run(firstTick)).toBe(1);
      expect(await queuedProfiles()).toEqual([checkIds[62]]);
      expect(await dispatcher().run(secondTick)).toBe(1);
      expect(await queuedProfiles()).toEqual(checkIds.slice(62));
      expect(await dispatcher().run(secondTick)).toBe(0);
    } finally {
      await blocker.query('rollback');
      blocker.release();
    }
    expect(await dispatcher().run(secondTick)).toBe(10);
    const ids = await queuedProfiles();
    expect(ids).toHaveLength(12);
    expect(ids.every((id) => checkIds.slice(31).includes(id))).toBe(true);
  }, 30000);
});
