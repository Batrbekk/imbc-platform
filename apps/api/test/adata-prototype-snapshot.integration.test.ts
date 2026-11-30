import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import type { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { computeBinCheckDigit, type Role } from '@imbc/contracts';
import { adataSnapshotCli } from '../src/adata-snapshot-cli.js';
import { AuditService } from '../src/common/audit.service.js';
import type { Env } from '../src/config/env.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import { AdataClient, type AdataTiming } from '../src/modules/adata/adata.client.js';
import {
  loadPrototypeSnapshot,
  reconcilePrototypeSnapshot,
  PROTOTYPE_SNAPSHOT_AUDIT_ACTION,
} from '../src/modules/adata/prototype-snapshot-loader.js';
import { parsePrototypeSnapshot, PROTOTYPE_SNAPSHOT_SOURCE } from '../src/modules/adata/prototype-snapshot.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { ADATA_PROTOTYPE_SNAPSHOT_SCHEMA_SHA256 } from '../src/modules/due-diligence/adata-normalizer.js';
import { DiligenceService } from '../src/modules/due-diligence/diligence.service.js';
import { PortalDiligenceService } from '../src/modules/due-diligence/portal-diligence.service.js';
import { MainSourceRefreshService } from '../src/modules/profiles/main-source-refresh.service.js';
import { ProfileSectionsService } from '../src/modules/profiles/profile-sections.service.js';
import { ProfilesService } from '../src/modules/profiles/profiles.service.js';
import { AdataPrefillJob } from '../src/worker/adata-prefill.job.js';
import { adataFixtureForBin, startAdataStub, type AdataStub } from './support/adata-stub.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { ORGANIZATION_TYPE } from './support/organization-type.js';
import { submissionHandlers } from './support/profile-submit.js';
import { syntheticSnapshot, syntheticReport, SYNTHETIC_NAMES } from './support/prototype-snapshot.js';

// IMBC-07, IMBC-10, MAN-06/07, MIG-09/10: the analyst's snapshot loads as Adata's answer of 27.11.2026, with no Adata
// call and no allowance unit. Only synthetic data; the Adata stub listens on 127.0.0.1.
const databaseUrl = process.env.TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)('снимок Adata 27.11.2026: загрузка как ответ Adata (IMBC-07, MIG-09/10)', () => {
  vi.setConfig({ testTimeout: 60000 });
  const TOKEN = `tok-${randomUUID()}`;
  const TIMING: AdataTiming = { firstPollDelayMs: 0, pollIntervalMs: 10, deadlineMs: 10_000, requestTimeoutMs: 2_000 };
  const CHECKED_AT = '2026-11-27T09:15:42.123Z';
  let pool: pg.Pool;
  let db: Database;
  let audit: AuditService;
  let stub: AdataStub;
  const actors = {} as Record<Exclude<Role, 'manufacturer'>, AuthUser>;
  type Draft = { bin: string; profileId: string; organizationId: string; owner: AuthUser; name: string };
  let loaded: Draft, newer: Draft, active: Draft, real: Draft;
  const missingBin = validBin();
  let csvDir: string;

  function validBin(): string {
    for (;;) {
      const first = String(Math.floor(Math.random() * 1e11)).padStart(11, '0');
      const digit = computeBinCheckDigit(first);
      if (digit !== null) return first + digit;
    }
  }

  /** A draft as the initial import leaves it (initial-targets.ts): source migration, Main revision origin migration. */
  async function migratedDraft(name: string): Promise<Draft> {
    const bin = validBin();
    const [org] = await db.insert(schema.organizations).values({ type: 'manufacturer', name, bin }).returning();
    const [account] = await db
      .insert(schema.userAccounts)
      .values({ organizationId: org!.id, email: `${randomUUID()}@snapshot.local`, role: 'manufacturer', state: 'active', locale: 'en' })
      .returning();
    const profileId = await new ProfilesService(db).ensureDraft(org!.id, account!.id);
    await pool.query(
      `update manufacturer_profile set source='migration',migrated=true,migration_flags='{"sourceBatchId":null}'::jsonb where id=$1`,
      [profileId],
    );
    await pool.query(
      `update section_revision r set origin='migration' from profile_section s where s.working_revision_id=r.id and s.profile_id=$1`,
      [profileId],
    );
    const { rows: [main] } = await pool.query<{ id: string }>(
      `update main_information m set legal_name=$2 from profile_section s
       where s.profile_id=$1 and s.kind='main_information' and m.section_revision_id=s.working_revision_id returning m.id`,
      [profileId, name],
    );
    await pool.query(`insert into main_source_pin(main_information_id,organization_id,adata_state) values($1,$2,'not_requested')`, [main!.id, org!.id]);
    for (const field of ['companyPhone', 'contactEmail'])
      await pool.query(
        `insert into main_contact_ownership(main_information_id,organization_id,field,owner,value) values($1,$2,$3,'unclaimed',null)`,
        [main!.id, org!.id, field],
      );
    const owner: AuthUser = {
      id: account!.id, email: account!.email, fullName: null, role: 'manufacturer',
      organizationId: org!.id, organizationType: 'manufacturer', locale: 'en',
    };
    return { bin, profileId, organizationId: org!.id, owner, name };
  }

  async function staff(role: Exclude<Role, 'manufacturer'>): Promise<AuthUser> {
    const type = ORGANIZATION_TYPE[role];
    const org = type === 'imbc'
      ? (await pool.query<{ id: string }>("select id from organizations where type='imbc' limit 1")).rows[0]!.id
      : (await pool.query<{ id: string }>('insert into organizations(type,name) values($1,$2) returning id', [type, randomUUID()])).rows[0]!.id;
    const email = `${randomUUID()}@snapshot.local`;
    const { rows: [user] } = await pool.query<{ id: string }>(
      "insert into user_accounts(organization_id,role,email,state) values($1,$2,$3,'active') returning id", [org, role, email]);
    return { id: user!.id, email, fullName: null, role, organizationId: org, organizationType: type, locale: 'en' };
  }

  const counts = async () => (await pool.query(`select
      (select count(*)::int from external_check_attempt) attempts,
      (select count(*)::int from prefilled_value) prefilled,
      (select count(*)::int from diligence_source_snapshot) receipts,
      (select count(*)::int from main_source_refresh_outbox) "mainOutbox",
      (select count(*)::int from diligence_refresh_outbox) "ddOutbox",
      (select count(*)::int from portal_diligence_report) published,
      (select coalesce(json_agg(json_build_object('period',period_start::text,'used',used) order by period_start),'[]') from adata_allowance) allowance`)).rows[0];
  const latestOf = async (profileId: string) =>
    (await pool.query(`select a.* from external_check c join external_check_attempt a on a.id=c.latest_attempt_id
      where c.profile_id=$1 and c.connector='adata'`, [profileId])).rows[0];

  let parsed: ReturnType<typeof parsePrototypeSnapshot>;

  beforeAll(async () => {
    pool = openTestPool();
    await resetDatabase(pool);
    await migrateThrough(pool);
    db = drizzle(pool, { schema, casing: 'snake_case' }) as unknown as Database;
    audit = new AuditService(db);
    stub = await startAdataStub({ token: TOKEN });
    for (const role of ['expert', 'director', 'administrator', 'operator', 'observer'] as const) actors[role] = await staff(role);
    loaded = await migratedDraft(SYNTHETIC_NAMES.company(1));
    newer = await migratedDraft(SYNTHETIC_NAMES.company(2));
    active = await migratedDraft(SYNTHETIC_NAMES.company(3));
    real = await migratedDraft(SYNTHETIC_NAMES.company(4));
    // A real answer of 29.11 for `newer`, an in-flight read for `active`.
    for (const [draft, state, completedAt] of [
      [newer, 'received', '2026-11-29T10:00:00Z'],
      [active, 'queued', null],
    ] as const) {
      const [check] = await db.insert(schema.externalCheck)
        .values({ profileId: draft.profileId, organizationId: draft.organizationId, connector: 'adata' }).returning();
      const { rows: [attempt] } = await pool.query<{ id: string }>(
        `insert into external_check_attempt(external_check_id,"trigger",state,bin,request_sent_at,completed_at,value,source)
         values($1,'import',$2,$3,$4,$4,$5,'adata.companyInfo') returning id`,
        [check!.id, state, draft.bin, completedAt, state === 'received' ? { basic: { biin: draft.bin, name_ru: 'Newer synthetic answer' } } : null],
      );
      await pool.query('update external_check set latest_attempt_id=$1 where id=$2', [attempt!.id, check!.id]);
    }
    // The customer's period counter before the load.
    await pool.query("insert into adata_allowance(period_start,used) values('2026-11-04',7)");
    parsed = parsePrototypeSnapshot(gzipSync(JSON.stringify(syntheticSnapshot([
      syntheticReport(loaded.bin, { name: `«${loaded.name.toUpperCase().replaceAll(' ', '  ')}»`, checkedAt: CHECKED_AT }),
      syntheticReport(newer.bin, { checkedAt: CHECKED_AT }),
      syntheticReport(active.bin, { checkedAt: CHECKED_AT }),
      syntheticReport(missingBin, { checkedAt: CHECKED_AT }),
    ]))));
    csvDir = mkdtempSync(join(tmpdir(), 'adata-snapshot-'));
  }, 120000);

  afterAll(async () => {
    if (csvDir) rmSync(csvDir, { recursive: true, force: true });
    await stub?.close();
    await pool?.end();
  });

  it('loads the answer where the worker puts it, without a call or allowance unit, and never over a newer answer', async () => {
    expect(parsed.stats.errors).toEqual({});
    const before = await counts();
    const summary = await loadPrototypeSnapshot(pool, parsed.reports, 'a'.repeat(64));
    expect(summary.outcomes).toMatchObject({ loaded: 1, newer_answer: 1, active_attempt: 1, no_profile: 1, already_loaded: 0 });
    expect(summary.failed).toEqual({});
    expect(stub.requests).toEqual([]);
    const after = await counts();
    // adata_allowance is the customer's spend: the analyst's reads are not ours.
    expect(after.allowance).toEqual(before.allowance);
    expect(after.allowance).toEqual([{ period: '2026-11-04', used: 7 }]);
    expect(after.attempts).toBe(before.attempts + 1);
    expect(after.published).toBe(0);

    const attempt = await latestOf(loaded.profileId);
    expect(attempt).toMatchObject({
      trigger: 'import', state: 'received', bin: loaded.bin, source: PROTOTYPE_SNAPSHOT_SOURCE,
      allowance_period: null, poll_token: null, failure: null, is_test_data: false,
    });
    for (const at of [attempt.requested_at, attempt.request_sent_at, attempt.completed_at])
      expect(new Date(at).toISOString()).toBe(CHECKED_AT);
    expect(attempt.value).toMatchObject({ basic: { biin: loaded.bin }, kzCoContact: { phones: [], emails: [] } });
    const prefilled = await pool.query('select field from prefilled_value where attempt_id=$1', [attempt.id]);
    expect(new Set(prefilled.rows.map((r) => r.field))).toEqual(
      new Set(['legal_name', 'activity', 'legal_address', 'director_full_name', 'state_registered_on', 'legal_form', 'shareholders']),
    );
    const [receipt] = (await pool.query('select * from diligence_source_snapshot where attempt_id=$1', [attempt.id])).rows;
    expect(receipt).toMatchObject({ terminal_state: 'received', normalized_state: 'received', schema_sha256: ADATA_PROTOTYPE_SNAPSHOT_SCHEMA_SHA256, is_test_data: false });
    expect(new Date(receipt.completed_at).toISOString()).toBe(CHECKED_AT);
    expect((await pool.query('select state from main_source_refresh_outbox where profile_id=$1', [loaded.profileId])).rows).toEqual([{ state: 'pending' }]);
    expect((await pool.query('select state from diligence_refresh_outbox where profile_id=$1', [loaded.profileId])).rows).toEqual([{ state: 'pending' }]);

    // The newer real answer and the in-flight read stay as they were.
    expect(await latestOf(newer.profileId)).toMatchObject({ source: 'adata.companyInfo', state: 'received' });
    expect(await latestOf(active.profileId)).toMatchObject({ state: 'queued' });
    expect((await pool.query('select count(*)::int n from external_check_attempt where source=$1', [PROTOTYPE_SNAPSHOT_SOURCE])).rows[0].n).toBe(1);

    // One load event with numbers only; the per-attempt worker event is not imitated.
    const events = (await pool.query('select action,user_id,object_id,diff from audit_entries where action like $1', ['adata.%'])).rows;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ action: PROTOTYPE_SNAPSHOT_AUDIT_ACTION, user_id: null, object_id: null });
    expect(events[0].diff).toMatchObject({ snapshotDate: '2026-11-27', outcomes: { loaded: 1, newer_answer: 1 }, loadedStatuses: { critical: 1 } });
    const diffText = JSON.stringify(events[0].diff);
    for (const bin of [loaded.bin, newer.bin, missingBin]) expect(diffText).not.toContain(bin);
    for (const name of SYNTHETIC_NAMES.all()) expect(diffText).not.toContain(name);
  });

  it('a repeated run duplicates nothing', async () => {
    const before = await counts();
    const summary = await loadPrototypeSnapshot(pool, parsed.reports, 'a'.repeat(64));
    expect(summary.outcomes).toMatchObject({ loaded: 0, already_loaded: 1, newer_answer: 1, active_attempt: 1, no_profile: 1 });
    expect(await counts()).toEqual(before);
    expect((await pool.query('select count(*)::int n from audit_entries where action=$1', [PROTOTYPE_SNAPSHOT_AUDIT_ACTION])).rows[0].n).toBe(2);
  });

  it('the standard workers build Main and the current DD record; the report stays unpublished and the risk is not set by hand', async () => {
    const diligence = new DiligenceService(pool, audit);
    expect(await diligence.refresh(loaded.profileId, loaded.organizationId)).toBe(true);
    const record = (await pool.query('select checked_on::text,adata_result,overridden_by,comment from due_diligence_record where profile_id=$1', [loaded.profileId])).rows[0];
    const report = parsed.reports.find((r) => r.bin === loaded.bin)!;
    expect(record).toMatchObject({ checked_on: '2026-11-27', adata_result: report.receipt.automaticResult, overridden_by: null, comment: null });
    expect((await pool.query('select count(*)::int n from portal_diligence_report')).rows[0].n).toBe(0);

    const main = new MainSourceRefreshService(pool, audit, submissionHandlers());
    expect(await main.applyProfile(loaded.profileId)).toBe('applied');
    const sections = new ProfileSectionsService(pool, audit, submissionHandlers());
    const read = (await sections.read(loaded.owner, 'main_information')) as { data: { legalInformation: Record<string, unknown>; source: Record<string, unknown> } };
    expect(read.data.source).toMatchObject({ state: 'received', provenance: 'adata' });
    expect(new Date(String(read.data.source.readAt)).toISOString()).toBe(CHECKED_AT);
    expect(read.data.legalInformation).toMatchObject({
      legalName: report.legal.name, directorFullName: report.legal.director, legalAddress: report.legal.legalAddress,
      stateRegisteredOn: report.legal.registered,
    });
  });

  it('every role sees the same after the snapshot as after a real Adata answer', async () => {
    // `real` gets its answer through the worker from the stub, as on the stand.
    const [check] = await db.insert(schema.externalCheck)
      .values({ profileId: real.profileId, organizationId: real.organizationId, connector: 'adata' }).returning();
    const [attempt] = await db.insert(schema.externalCheckAttempt)
      .values({ externalCheckId: check!.id, trigger: 'import', state: 'queued', bin: real.bin }).returning();
    await db.update(schema.externalCheck).set({ latestAttemptId: attempt!.id }).where(eq(schema.externalCheck.id, check!.id));
    const fixture = adataFixtureForBin(real.bin);
    stub.scenario(real.bin, {
      kind: 'ready', afterPolls: 0,
      body: { ...fixture, data: { ...fixture.data, riskFactor: { company: { bankrupt: true }, head: { terrorist: false } } } },
    });
    const job = new AdataPrefillJob(db, { ADATA_API_TOKEN: TOKEN, ADATA_MONTHLY_LIMIT: 3000 } as Env, audit,
      (token, timing) => new AdataClient({ baseUrl: stub.baseUrl, token, requestTimeoutMs: timing.requestTimeoutMs }), TIMING);
    await job.run({ attemptId: attempt!.id });
    expect((await latestOf(real.profileId)).state).toBe('received');
    expect(await new DiligenceService(pool, audit).refresh(real.profileId, real.organizationId)).toBe(true);
    expect(await new MainSourceRefreshService(pool, audit, submissionHandlers()).applyProfile(real.profileId)).toBe('applied');

    const portal = new PortalDiligenceService(pool, audit, {} as PgBoss);
    const diligence = new DiligenceService(pool, audit);
    const sections = new ProfileSectionsService(pool, audit, submissionHandlers());
    const outcome = async (fn: () => Promise<unknown>) => {
      try {
        return { ok: await fn() };
      } catch (error) {
        return { error: (error as Error).constructor.name, status: (error as { getStatus?: () => number }).getStatus?.() ?? null };
      }
    };
    const view = async (draft: Draft) => {
      const result: Record<string, unknown> = {};
      for (const [role, actor] of Object.entries(actors)) {
        const portalView = await outcome(() => portal.read(actor, draft.profileId, {}, null));
        const ddView = await outcome(() => diligence.read({ actor }, draft.profileId));
        result[role] = {
          portal: 'ok' in portalView
            ? (({ access, reports, report, checkedAt, publication }: Record<string, unknown>) => ({
                access, reports: (reports as unknown[]).length, report, checkedAt: checkedAt !== null,
                canPublish: (publication as { canPublish: boolean }).canPublish,
              }))(portalView.ok as Record<string, unknown>)
            : portalView,
          dd: 'ok' in ddView
            ? { record: (ddView.ok as { record: unknown }).record !== null, checks: (ddView.ok as { checks: unknown[] }).checks.length > 0 }
            : ddView,
        };
      }
      const own = await outcome(() => portal.read(draft.owner, draft.profileId, {}, null));
      const main = (await sections.read(draft.owner, 'main_information')) as { data: { source: { state: string; provenance: string } } };
      result.manufacturer = { portal: own, mainSource: { state: main.data.source.state, provenance: main.data.source.provenance } };
      return result;
    };
    const afterSnapshot = await view(loaded);
    const afterRealAnswer = await view(real);
    expect(afterSnapshot).toEqual(afterRealAnswer);
    // Sanity: the SME reads the received, unpublished DD and may publish it; the manufacturer reads none of it.
    expect(afterSnapshot.expert).toMatchObject({ portal: { access: 'report', reports: 0, report: null, checkedAt: true, canPublish: true }, dd: { record: true, checks: true } });
    expect(afterSnapshot.manufacturer).toMatchObject({ portal: { error: expect.any(String) }, mainSource: { state: 'received', provenance: 'adata' } });
  });

  it('reconciles against the analyst draft and writes values only to the CSV; the command prints numbers only', async () => {
    const { summary, rows } = await reconcilePrototypeSnapshot(pool, parsed.reports);
    expect(summary.scopes).toEqual({ draft: 3, no_profile: 1 });
    // Case, spacing and quotes differ only: the analyst's name matches.
    expect(rows.find((r) => r.bin === loaded.bin)?.fields.name.status).toBe('match');
    expect(summary.fields.name).toMatchObject({ match: 1, differs: 2 });
    expect(summary.fields.director).toMatchObject({ empty_ours: 3 });
    expect(rows.find((r) => r.bin === missingBin)?.scope).toBe('no_profile');

    const file = join(csvDir, 'snapshot.json.gz');
    const csv = join(csvDir, 'out.csv');
    writeFileSync(file, gzipSync(JSON.stringify(syntheticSnapshot([syntheticReport(loaded.bin, { checkedAt: CHECKED_AT })]))));
    const previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = databaseUrl;
    try {
      const printed = JSON.stringify(await adataSnapshotCli(['load', file, csv]));
      expect(printed).not.toContain(loaded.bin);
      for (const name of SYNTHETIC_NAMES.all()) expect(printed).not.toContain(name);
      expect(JSON.parse(printed).load.outcomes).toMatchObject({ already_loaded: 1 });
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    }
    const written = readFileSync(csv, 'utf8');
    expect(written.startsWith('﻿"bin","scope","snapshot_status"')).toBe(true);
    expect(written).toContain(loaded.bin);
  });
});
