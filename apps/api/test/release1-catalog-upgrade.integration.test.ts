import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NestFactory } from '@nestjs/core';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Redis } from 'ioredis';
import { PgBoss } from 'pg-boss';
import nodemailer from 'nodemailer';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { AuditService } from '../src/common/audit.service.js';
import { applyMigrations } from '../src/database/migrator.js';
import * as schema from '../src/database/schema/index.js';
import { QUEUES } from '../src/jobs/queues.js';
import { FilePublicationReconciliationService } from '../src/modules/site-survey/file-publication-reconciliation.service.js';
import { SiteSurveyService } from '../src/modules/site-survey/site-survey.service.js';
import { SurveyPublicationRollover } from '../src/modules/site-survey/survey-operation.js';
import { observeSiteSurveyPublication, reconcileSiteSurveyPublication } from '../src/modules/site-survey/survey-publication-state.js';
import { loadSiteSurveyState } from '../src/modules/site-survey/survey-state.js';
import * as surveyStore from '../src/modules/site-survey/survey-store.js';
import { WorkerModule } from '../src/worker/worker.module.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createPreFreshnessFixtureWorkflow } from './support/pre-freshness-verified-fixture.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';
import { writeNativeArtifact } from './support/native-artifacts.js';

const apiDir = fileURLToPath(new URL('../', import.meta.url));

function compiledMigrate(dir: string, role?: string, untilTag?: string) {
  // This is the same JavaScript entry point the API image starts. Keep output private: migration
  // errors can include synthetic row contents and connection context.
  let stdout: string;
  try {
    stdout = execFileSync(process.execPath, [join(dir, 'database/migrate.js'), ...(untilTag ? ['--until', untilTag] : [])], {
      cwd: apiDir,
      env: {
        PATH: process.env.PATH,
        DATABASE_URL: process.env.TEST_DATABASE_URL,
        DB_APP_ROLE: role,
        MIGRATIONS_DIR: join(apiDir, 'drizzle'),
        NODE_ENV: 'test',
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    });
  } catch (error) {
    const status = (error as { status?: number }).status;
    throw new Error('Compiled disposable test migration failed (exit ' + String(status) + ')');
  }
  expect(stdout).toContain('Миграции применены');
  return stdout;
}

function configureLocalProcesses(databaseUrl: string) {
  const env = {
    NODE_ENV: 'test', DEPLOYMENT_ENV: 'development', PROCESS_ROLE: 'api', LOG_LEVEL: 'fatal',
    DATABASE_URL: databaseUrl, PGBOSS_SCHEMA: 'pgboss_auth_test',
    PUBLIC_URL: 'http://127.0.0.1:3000', VALKEY_URL: 'redis://127.0.0.1:1',
    S3_ENDPOINT: 'http://127.0.0.1:1', S3_ACCESS_KEY: 'synthetic-local', S3_SECRET_KEY: 'synthetic-local',
    OIDC_ISSUER: 'http://127.0.0.1:1/realms/local', OIDC_INTERNAL_URL: 'http://127.0.0.1:1/realms/local',
    OIDC_CLIENT_SECRET: 'synthetic-local', KEYCLOAK_ADMIN_CLIENT_SECRET: 'synthetic-local',
    SESSION_SECRET: 'synthetic-only-local-secret-32-characters',
    SMTP_URL: 'smtp://127.0.0.1:1', COOKIE_SECURE: 'false',
    DEV_FIXED_OTP_ENABLED: 'false', DEV_FIXED_OTP_USER_ID: '', DEV_FIXED_OTP_ACCOUNTS: '[]',
    ADATA_API_TOKEN: '', EONDIRIS_ENABLED: 'false',
  };
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  vi.spyOn(Redis.prototype, 'connect').mockResolvedValue(undefined);
  const sendMail = vi.fn(async () => { throw new Error('Real SMTP forbidden in compiled upgrade proof'); });
  vi.spyOn(nodemailer, 'createTransport').mockReturnValue({
    verify: async () => true, sendMail, close: () => undefined,
  } as never);
  return sendMail;
}

describe.skipIf(!process.env.TEST_DATABASE_URL)('Release 1 no-reset catalog upgrade', () => {
  let compiled: string;
  beforeAll(() => {
    compiled = mkdtempSync(join(apiDir, '.native-release-build-'));
    execFileSync(process.execPath, [join(apiDir, 'node_modules/typescript/bin/tsc'),
      '-p', 'tsconfig.build.json', '--outDir', compiled], {
      cwd: apiDir, stdio: ['ignore', 'pipe', 'pipe'], timeout: 25_000,
    });
  }, 30_000);
  afterAll(() => {
    if (compiled) rmSync(compiled, { recursive: true, force: true });
  });

  it('migrates a naturally published manufacturer and keeps normal API and worker restarts read-only for survey state', async () => {
    const pool = openTestPool();
    const db = drizzle(pool, { schema, casing: 'snake_case' });
    const role = 'release_join_' + randomUUID().replaceAll('-', '');
    const password = randomUUID();
    let roleCreated = false;
    try {
      await resetDatabase(pool);
      await migrateThrough(pool, '0037_operator_cooperation');
      const verified = await seedSubmissionProfile(pool);
      const draft = await seedSubmissionProfile(pool);
      const workflow = await createPreFreshnessFixtureWorkflow(pool);
      try {
        await workflow.verify(verified);
        await workflow.green(verified);
        await workflow.addSurvey(verified);
      } finally {
        await workflow.boss.stop();
      }
      // Keep a synthetic refresh due signal that the scheduler has not processed yet.
      await pool.query("update site_survey_publication_state set next_refresh_on='2000-01-01' where profile_id=$1",
        [verified.profile]);
      const facts = async () => ({
        profile: (await pool.query('select to_jsonb(p)-\'update_status\' as p from manufacturer_profile p where id=$1',
          [verified.profile])).rows,
        verifiedPointers: (await pool.query('select kind,verified_revision_id from profile_section where profile_id=$1 order by kind',
          [verified.profile])).rows,
        surveys: (await pool.query('select * from site_survey_publication_state order by profile_id')).rows,
        surveyNotices: (await pool.query('select * from site_survey_notice_outbox where profile_id=$1 order by generation',
          [verified.profile])).rows,
        mail: (await pool.query('select count(*)::int as n from notification')).rows,
        queued: (await pool.query('select id,name,data from pgboss_auth_test.job order by id')).rows,
      });
      const migrations = async () => (await pool.query('select hash,created_at from drizzle.__drizzle_migrations order by id')).rows;
      const expectedFacts = await facts();
      expect(expectedFacts.surveyNotices).toHaveLength(1);
      expect(expectedFacts.surveys[0]).toMatchObject({ site_surveyed: true });
      const oldJournal = await migrations();
      expect(oldJournal).toHaveLength(38);
      expect((await pool.query('select profile_id from catalog_visible order by profile_id')).rows)
        .toEqual([{ profile_id: verified.profile }]);

      const folder = fileURLToPath(new URL('../drizzle', import.meta.url));
      const productionOnLegacy = new FilePublicationReconciliationService(db, { DEPLOYMENT_ENV: 'production' });
      await expect(productionOnLegacy.initialize()).rejects.toThrow('Exact file publication migration has not been installed');
      expect(productionOnLegacy.isReady()).toBe(false);
      expect(await facts()).toEqual(expectedFacts);
      await applyMigrations(pool, folder, undefined, { untilTag: '0038_quarterly_lifecycle' });
      const quarterlyOnly = new FilePublicationReconciliationService(db);
      await expect(quarterlyOnly.initialize()).rejects.toThrow('Exact file publication migration has not been installed');
      expect(quarterlyOnly.isReady()).toBe(false);
      expect(await facts()).toEqual(expectedFacts);
      await applyMigrations(pool, folder, undefined, { untilTag: '0039_operator_requests' });
      const requestsOnly = new FilePublicationReconciliationService(db);
      await expect(requestsOnly.initialize()).rejects.toThrow('Exact file publication migration has not been installed');
      expect(requestsOnly.isReady()).toBe(false);
      expect(await facts()).toEqual(expectedFacts);
      await applyMigrations(pool, folder, undefined, { untilTag: '0042_migration_invites' });
      const partial = new FilePublicationReconciliationService(db);
      await expect(partial.initialize()).rejects.toThrow('Exact file publication migration has not been installed');
      expect(partial.isReady()).toBe(false);
      expect(compiledMigrate(compiled, undefined, '0042_migration_invites')).not.toContain('Каталог: пересобрано');
      expect((await pool.query('select projection_version from catalog_visible where profile_id=$1', [verified.profile])).rows)
        .toEqual([{ projection_version: 1 }]);
      await applyMigrations(pool, folder);
      const journal = JSON.parse(readFileSync(new URL('../drizzle/meta/_journal.json', import.meta.url), 'utf8')) as {
        entries: { tag: string; when: number }[];
      };
      const expectedJournal = journal.entries.map(({ tag, when }) => ({
        hash: createHash('sha256').update(readFileSync(new URL(`../drizzle/${tag}.sql`, import.meta.url))).digest('hex'),
        created_at: String(when),
      }));
      const upgradedJournal = await migrations();
      expect(upgradedJournal).toEqual(expectedJournal);
      expect(upgradedJournal.slice(0, oldJournal.length)).toEqual(oldJournal);
      const current = async () => (await pool.query(`select profile_id,projection_version,
        catalog_projection_current(profile_id) as visible from catalog_visible order by profile_id`)).rows;
      expect(await current()).toEqual([{ profile_id: verified.profile, projection_version: 1, visible: false }]);
      const beforeBackfill = new FilePublicationReconciliationService(db);
      await expect(beforeBackfill.initialize()).rejects.toThrow('Catalog projection migration backfill has not completed');
      expect(beforeBackfill.isReady()).toBe(false);
      await pool.query(`create role ${pg.escapeIdentifier(role)} login password ${pg.escapeLiteral(password)}`);
      roleCreated = true;
      expect(compiledMigrate(compiled, role)).toContain('Каталог: пересобрано 1');
      expect(compiledMigrate(compiled, role)).not.toContain('Каталог: пересобрано');
      const quotedRole = pg.escapeIdentifier(role);
      await pool.query(`grant usage on schema pgboss_auth_test to ${quotedRole};
        grant all on all tables in schema pgboss_auth_test to ${quotedRole};
        grant all on all sequences in schema pgboss_auth_test to ${quotedRole};
        grant execute on all functions in schema pgboss_auth_test to ${quotedRole}`);
      expect(await current()).toEqual([{ profile_id: verified.profile, projection_version: 2, visible: true }]);
      expect((await pool.query('select kind,section_revision_id as verified_revision_id from catalog_projection_section where profile_id=$1 order by kind',
        [verified.profile])).rows).toEqual(expectedFacts.verifiedPointers);
      expect((await pool.query('select count(*) from catalog_visible where profile_id=$1', [draft.profile])).rows[0].count)
        .toBe('0');
      expect(await facts()).toEqual(expectedFacts);
      expect(await migrations()).toEqual(upgradedJournal);

      const restricted = new URL(process.env.TEST_DATABASE_URL!);
      restricted.username = role;
      restricted.password = password;
      const sendMail = configureLocalProcesses(restricted.href);
      const registered = new Map<string, (jobs: { data: unknown }[]) => Promise<unknown>>();
      vi.spyOn(PgBoss.prototype, 'work').mockImplementation(async (name, optionsOrHandler, handler) => {
        registered.set(name, (handler ?? optionsOrHandler) as (jobs: { data: unknown }[]) => Promise<unknown>);
        return 'captured-' + name;
      });
      const assertInitialized = async (gate: FilePublicationReconciliationService) => {
        expect(gate.isReady()).toBe(true);
        expect(await gate.initialize()).toEqual({ checked: 0, visible: 0, obsolete: 0 });
        expect(await facts()).toEqual(expectedFacts);
      };
      for (let start = 0; start < 2; start++) {
        vi.stubEnv('PROCESS_ROLE', 'api');
        const api = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
        try {
          await api.init();
          await assertInitialized(api.get(FilePublicationReconciliationService));
        } finally {
          await api.close();
        }
        vi.stubEnv('PROCESS_ROLE', 'worker');
        const worker = await NestFactory.createApplicationContext(WorkerModule, { logger: false, abortOnError: false });
        try {
          await assertInitialized(worker.get(FilePublicationReconciliationService));
          expect(registered.has(QUEUES.siteSurveyRefresh)).toBe(true);
        } finally {
          await worker.close();
        }
      }

      // Only crossing the availability boundary for the pinned version should wake reconciliation.
      const [{ file_version_id: version }] = (await pool.query(
        'select file_version_id from site_survey_record where profile_id=$1', [verified.profile])).rows;
      const orphan = (await pool.query(`insert into file_object(organization_id,purpose,data_class)
        values($1,'site_survey_report','c_imbc') returning id`, [verified.org])).rows[0].id;
      const orphanVersion = (await pool.query(`insert into file_version(
        file_object_id,version_number,original_name,byte_size,declared_media_type,detected_media_type,
        checksum,storage_key,storage_verified_at,uploaded_by)
        select $1,1,original_name,byte_size,declared_media_type,detected_media_type,
          checksum,$3,clock_timestamp(),uploaded_by from file_version where id=$2 returning id`,
        [orphan, version, randomUUID()])).rows[0].id;
      const storageFacts = () => pool.query('select id from file_survey_availability where file_version_id=$1', [orphanVersion]);
      expect((await storageFacts()).rows).toHaveLength(1);
      const restrictedFiles = new pg.Pool({ connectionString: restricted.href, max: 1 });
      try {
        expect((await restrictedFiles.query('select file_has_references($1) as owned', [orphan])).rows)
          .toEqual([{ owned: false }]);
      } finally {
        await restrictedFiles.end();
      }
      // The technical evidence must not keep an otherwise unreferenced version alive.
      await pool.query('update file_object set purge_requested_at=clock_timestamp() where id=$1', [orphan]);
      await pool.query('delete from file_version where id=$1', [orphanVersion]);
      await pool.query('delete from file_object where id=$1', [orphan]);
      expect((await storageFacts()).rows).toEqual([]);
      const pending = async () => (await pool.query(`select profile_id,recheck_survey
        from file_publication_refresh_pending order by profile_id`)).rows;
      const publication = async () => (await pool.query(`select s.generation,s.site_surveyed,c.tier
        from site_survey_publication_state s join catalog_visible c on c.profile_id=s.profile_id
        where s.profile_id=$1`, [verified.profile])).rows[0];
      await pool.query('update file_version set storage_verified_at=clock_timestamp() where id=$1', [version]);
      expect(await pending()).toEqual([]);
      await pool.query('update file_version set storage_verified_at=null where id=$1', [version]);
      expect(await pending()).toEqual([{ profile_id: verified.profile, recheck_survey: true }]);
      expect(await publication()).toMatchObject({ generation: '1', site_surveyed: true, tier: 'tier_2' });
      vi.stubEnv('PROCESS_ROLE', 'api');
      const api = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
      try {
        await api.init();
        expect(await api.get(FilePublicationReconciliationService).initialize())
          .toEqual({ checked: 1, visible: 1, obsolete: 1 });
        expect(await publication()).toMatchObject({ generation: '1', site_surveyed: false, tier: 'tier_1' });
        expect((await facts()).surveyNotices.map(row => row.state)).toEqual(['obsolete']);
        expect(await pending()).toEqual([]);
      } finally {
        await api.close();
      }

      vi.stubEnv('PROCESS_ROLE', 'worker');
      const worker = await NestFactory.createApplicationContext(WorkerModule, { logger: false, abortOnError: false });
      try {
        const gate = worker.get(FilePublicationReconciliationService);
        expect(await gate.initialize()).toEqual({ checked: 0, visible: 0, obsolete: 0 });
        await pool.query('update file_version set storage_verified_at=clock_timestamp() where id=$1', [version]);
        expect(await pending()).toEqual([{ profile_id: verified.profile, recheck_survey: true }]);
        // Run the actual installed minute route, without executing the separate outbound job.
        await registered.get(QUEUES.siteSurveyRefresh)!([{ data: null }]);
        expect(await pending()).toEqual([]);
        expect(await publication()).toMatchObject({ generation: '2', site_surveyed: true, tier: 'tier_2' });
        const recovered = (await facts()).surveyNotices;
        expect(recovered).toHaveLength(2);
        expect(recovered[0].state).toBe('obsolete');
        expect(recovered[1].state).toBe('queued');
        expect(await gate.reconcilePending()).toEqual({ checked: 0, visible: 0, obsolete: 0 });
        expect((await facts()).surveyNotices).toEqual(recovered);

        // A delivery attempt between an availability loss and its recovery must not discard the
        // valid generation before the publication authority has seen a committed transition.
        const oldJob = (await pool.query('select data from pgboss_auth_test.job where id=$1',
          [recovered[1].notification_job_id])).rows[0].data;
        await pool.query('update file_version set storage_verified_at=null where id=$1', [version]);
        expect(await registered.get(QUEUES.notify)!([{ data: oldJob }])).toMatchObject({ state: 'pending', sent: 0 });
        expect((await facts()).surveyNotices[1]).toMatchObject({
          generation: '2', state: 'pending', last_outcome: 'publication_refresh_pending',
        });
        await pool.query('update file_version set storage_verified_at=clock_timestamp() where id=$1', [version]);
        expect(await gate.reconcilePending()).toEqual({ checked: 1, visible: 1, obsolete: 0 });
        expect(await publication()).toMatchObject({ generation: '2', site_surveyed: true, tier: 'tier_2' });
        await pool.query(`update site_survey_notice_outbox set last_attempt_at=clock_timestamp()-interval '31 seconds'
          where profile_id=$1 and generation=2`, [verified.profile]);
        await registered.get(QUEUES.siteSurveyRefresh)!([{ data: null }]);
        const requeued = (await facts()).surveyNotices;
        expect(requeued.map(row => [row.generation, row.state])).toEqual([['1', 'obsolete'], ['2', 'queued']]);
        expect(requeued[1].notification_job_id).not.toBe(recovered[1].notification_job_id);
      } finally {
        await worker.close();
      }
      expect(sendMail).not.toHaveBeenCalled();
      writeNativeArtifact('release1-catalog-upgrade.json', JSON.stringify({
        before: oldJournal.length, after: upgradedJournal.length, exactVerifiedSections: 7,
        survivingProfiles: 1, draftsPublished: 0, changedSurveyFacts: 0, newMail: 0,
        secondPassUpdates: 0, journalExact: true, compiledMigratorPasses: 2,
        apiRestarts: 2, workerRestarts: 2, exactlyPendingFileRepairsAtStartup: 0,
        exactFileLossProcessedByMountedApi: 1, samePinRecoveryProcessedByMountedWorker: 1,
        queuedDispatchPreservedDuringTemporaryLoss: true, orphanEligibilityAndCleanupPreserved: true,
      }));
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      if (roleCreated) {
        const quotedRole = pg.escapeIdentifier(role);
        await pool.query(`drop owned by ${quotedRole}; drop role ${quotedRole}`);
      }
      await pool.end();
    }
  }, 90_000);

  it('catches up real pre-0043 losses and restorations, including perpetual evidence in a still-positive survey', async () => {
    const pool = openTestPool();
    try {
      await resetDatabase(pool);
      await migrateThrough(pool, '0037_operator_cooperation');
      const g = await seedSubmissionProfile(pool);
      const overlapping = await seedSubmissionProfile(pool);
      const workflow = await createPreFreshnessFixtureWorkflow(pool);
      const finiteExpiry = (await pool.query(`select ((clock_timestamp() at time zone 'Asia/Almaty')::date+2)::text as day`)).rows[0].day;
      try {
        await workflow.verify(g);
        await workflow.green(g);
        await workflow.addSurvey(g);
        await workflow.verify(overlapping);
        await workflow.green(overlapping);
        await workflow.addSurvey(overlapping);
        const perpetual = (await pool.query('select file_version_id from site_survey_record where profile_id=$1',
          [overlapping.profile])).rows[0].file_version_id;
        await pool.query('update file_version set storage_verified_at=null where id=$1', [perpetual]);
        await workflow.addSurvey(overlapping, finiteExpiry);
        await pool.query('update file_version set storage_verified_at=clock_timestamp() where id=$1', [perpetual]);
      } finally {
        await workflow.close();
      }
      const version = (await pool.query('select file_version_id from site_survey_record where profile_id=$1',
        [g.profile])).rows[0].file_version_id;
      expect((await pool.query('select version_id from file_scan_migration_archive where version_id=$1', [version])).rows)
        .toEqual([]);
      await pool.query('update file_version set storage_verified_at=null where id=$1', [version]);
      const state = async () => (await pool.query(`select c.tier,s.site_surveyed,s.generation,n.state
        from site_survey_publication_state s join catalog_visible c on c.profile_id=s.profile_id
        join site_survey_notice_outbox n on n.profile_id=s.profile_id and n.generation=s.generation
        where s.profile_id=$1`, [g.profile])).rows[0];
      const overlapState = async () => (await pool.query(`select site_surveyed,generation,effective_until::text,
        (select count(*)::int from site_survey_notice_outbox n where n.profile_id=s.profile_id) as notices
        from site_survey_publication_state s where profile_id=$1`, [overlapping.profile])).rows[0];
      expect(await state()).toEqual({ tier: 'tier_2', site_surveyed: true, generation: '1', state: 'pending' });
      const overlapBefore = await overlapState();
      expect(overlapBefore).toMatchObject({ site_surveyed: true, effective_until: finiteExpiry });
      await applyMigrations(pool, join(apiDir, 'drizzle'));
      expect((await pool.query('select profile_id,recheck_survey from file_publication_refresh_pending order by profile_id')).rows)
        .toEqual([g.profile, overlapping.profile].sort().map(profile_id => ({ profile_id, recheck_survey: true })));
      expect(await state()).toEqual({ tier: 'tier_2', site_surveyed: true, generation: '1', state: 'pending' });
      expect(compiledMigrate(compiled)).toContain('Публикация файлов: обработано 2');
      expect(await state()).toEqual({ tier: 'tier_1', site_surveyed: false, generation: '1', state: 'obsolete' });
      expect(await overlapState()).toEqual({ ...overlapBefore, effective_until: null });
      const gate = new FilePublicationReconciliationService(drizzle(pool, { schema, casing: 'snake_case' }));
      expect(await gate.initialize()).toEqual({ checked: 0, visible: 0, obsolete: 0 });
      expect(gate.isReady()).toBe(true);
      expect(await state()).toEqual({ tier: 'tier_1', site_surveyed: false, generation: '1', state: 'obsolete' });
      expect(compiledMigrate(compiled)).not.toContain('Публикация файлов: обработано');
      expect(await gate.reconcilePending()).toEqual({ checked: 0, visible: 0, obsolete: 0 });
    } finally {
      await pool.end();
    }
  }, 90_000);

  it('at the Almaty cutoff preserves a continuously covered generation and renews it only after an actual lapse', async () => {
    const pool = openTestPool();
    try {
      await resetDatabase(pool);
      await applyMigrations(pool, join(apiDir, 'drizzle'));
      const g = await seedSubmissionProfile(pool);
      const workflow = await createVerifiedFixtureWorkflow(pool);
      const db = workflow.db;
      // Use the real future expiry and pass that calendar day to the same locked publication
      // reducer as the worker. The test need not coincide with midnight.
      const cutoff = (await pool.query(`select ((clock_timestamp() at time zone 'Asia/Almaty')::date+2)::text as day`))
        .rows[0].day as string;
      const signed = await (async () => {
        try {
          await workflow.verify(g);
          await workflow.green(g);
          await workflow.addSurvey(g, cutoff);
          await workflow.addSurvey(g);
          return await workflow.addSurvey(g);
        } finally {
          await workflow.close();
        }
      })();
      const scope = { profileId: g.profile, organizationId: g.org };
      const [version, successor] = (await pool.query(`select file_version_id from site_survey_record
        where profile_id=$1 and expires_on is null order by recorded_at,id`, [g.profile])).rows.map(r=>r.file_version_id);
      const state = async () => (await pool.query(`select site_surveyed,generation,effective_until::text
        from site_survey_publication_state where profile_id=$1`, [g.profile])).rows[0];
      const notices = async () => (await pool.query(`select generation,state from site_survey_notice_outbox
        where profile_id=$1 order by generation`, [g.profile])).rows;
      const availability = async () => (await pool.query(`select id,available_from::text
        from file_survey_availability where file_version_id=$1 and unavailable_at is null`, [version])).rows;
      expect(await availability()).toHaveLength(1);
      await pool.query('update file_version set storage_verified_at=null where id=any($1::uuid[])', [[version, successor]]);
      expect(await availability()).toEqual([]);
      const gate = new FilePublicationReconciliationService(db);
      expect(await gate.initialize()).toEqual({ checked: 1, visible: 1, obsolete: 0 });
      expect(await state()).toEqual({ site_surveyed: true, generation: '1', effective_until: cutoff });
      await pool.query('update file_version set storage_verified_at=clock_timestamp() where id=$1', [version]);
      const recovered = await availability();
      expect(recovered).toHaveLength(1);
      await pool.query('update file_version set storage_verified_at=clock_timestamp() where id=$1', [version]);
      expect(await availability()).toEqual(recovered);

      const observedAt = (await pool.query(`select (($1::date::timestamp at time zone 'Asia/Almaty')+interval '1 minute')::text as at`, [cutoff])).rows[0].at as string;
      const beforeMidnight = (await pool.query(`select (($1::date::timestamp at time zone 'Asia/Almaty')-interval '1 second')::text as at`, [cutoff])).rows[0].at as string;
      const publishOnCutoff = (startedBeforeMidnight = false) => db.transaction(async raw => {
        const tx = raw as unknown as typeof db;
        await tx.execute(sql`select id from manufacturer_profile where id=${g.profile} for no key update`);
        const observation = startedBeforeMidnight
          ? await observeSiteSurveyPublication(tx, scope, beforeMidnight) : undefined;
        if (observation) expect(observation.asOfAlmatyDate).not.toBe(cutoff);
        return reconcileSiteSurveyPublication(tx, scope, observation, observedAt);
      });
      const onTime = await publishOnCutoff();
      expect(onTime).toMatchObject({ cutoffCovered: true, becameSurveyed: false, generation: 1n });
      expect(await state()).toEqual({ site_surveyed: true, generation: '1', effective_until: null });
      expect(await notices()).toEqual([{ generation: '1', state: 'pending' }]);

      // Stage the same older publication with recovery just after midnight. The current
      // signed report and its old recorded timestamp are identical; storage continuity differs.
      await pool.query(`update site_survey_publication_state set effective_until=$2::date where profile_id=$1`,
        [g.profile, cutoff]);
      await pool.query(`update file_survey_availability
        set available_from=($2::date::timestamp at time zone 'Asia/Almaty')+interval '1 second'
        where id=$1`, [recovered[0].id, cutoff]);
      await expect(publishOnCutoff(true)).rejects.toBeInstanceOf(SurveyPublicationRollover);
      const late = await publishOnCutoff();
      expect(late).toMatchObject({ asOfAlmatyDate: cutoff, cutoffCovered: false, becameSurveyed: true, generation: 2n });
      expect(await publishOnCutoff()).toMatchObject({ becameSurveyed: false, generation: 2n });
      expect(await notices()).toEqual([{ generation: '1', state: 'pending' }, { generation: '2', state: 'pending' }]);

      // A covers midnight, C recovers at +10 s, then A stops at +20 s. C alone did not
      // cover midnight, and A alone does not cover the observation at +60 s.
      await pool.query('update file_version set storage_verified_at=null where id=$1', [version]);
      await pool.query('update file_version set storage_verified_at=clock_timestamp() where id=$1', [successor]);
      await pool.query(`update file_survey_availability
        set available_from=($2::date::timestamp at time zone 'Asia/Almaty')-interval '10 seconds',
            unavailable_at=($2::date::timestamp at time zone 'Asia/Almaty')+interval '20 seconds'
        where id=$1`, [recovered[0].id, cutoff]);
      await pool.query(`update file_survey_availability
        set available_from=($2::date::timestamp at time zone 'Asia/Almaty')+interval '10 seconds'
        where file_version_id=$1 and unavailable_at is null`, [successor, cutoff]);
      await pool.query(`update site_survey_publication_state set effective_until=$2::date where profile_id=$1`,
        [g.profile, cutoff]);
      expect(await publishOnCutoff()).toMatchObject({ cutoffCovered: true, becameSurveyed: false, generation: 2n });
      expect(await notices()).toHaveLength(2);

      // A comment-only edit to C after midnight replaces its canonical updated_at.
      // The post-edit pin alone can no longer prove coverage, so retry and retain the
      // authoritative pre-edit view from the new date. The first audit write rolls back.
      await pool.query(`update site_survey_publication_state set effective_until=$2::date where profile_id=$1`,
        [g.profile, cutoff]);
      let attempts = 0;
      let afterEdit: Awaited<ReturnType<typeof reconcileSiteSurveyPublication>> | undefined;
      const service = new SiteSurveyService(pool, new AuditService(db), {
        observeBeforeMutation: (tx, scope) => observeSiteSurveyPublication(tx, scope,
          ++attempts === 1 ? beforeMidnight : observedAt),
        async refreshAfterMutation(tx, scope, observation) {
          expect((await loadSiteSurveyState(tx, scope, undefined, cutoff, observedAt)).cutoffCovered).toBe(false);
          afterEdit = await reconcileSiteSurveyPublication(tx, scope, observation, observedAt);
        },
      });
      const editedAt = (await pool.query(`select to_char($1::timestamptz at time zone 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at`, [observedAt])).rows[0].at as string;
      const clock = vi.spyOn(surveyStore, 'surveyClock').mockResolvedValue(editedAt);
      try {
        const edited = await service.update(workflow.expert, g.profile, signed.id, {
          visitStartedOn: signed.visitStartedOn, visitEndedOn: signed.visitEndedOn, result: signed.result,
          reportFileId: signed.reportFileId, expiresOn: signed.expiresOn, expectedUpdatedAt: signed.updatedAt,
          comment: 'Updated by the synthetic overnight edit',
        });
        expect(edited).toMatchObject({ comment: 'Updated by the synthetic overnight edit', updatedAt: editedAt });
        expect(attempts).toBe(2);
        expect(afterEdit).toMatchObject({ cutoffCovered: true, becameSurveyed: false, generation: 2n });
        expect((await pool.query(`select count(*)::int as n from site_survey_operation where survey_record_id=$1
          and action='site_survey.updated'`, [signed.id])).rows).toEqual([{ n: 1 }]);
      } finally {
        clock.mockRestore();
      }
      writeNativeArtifact('release1-survey-midnight.json', JSON.stringify({
        nativeContinuityFacts: true, timeZone: 'Asia/Almaty', waitedForMidnight: false,
        onTimeGeneration: 1, lateGeneration: 2, replayGeneration: 2, overlappingHandoffGeneration: 2,
        repeatStorageCheckPreservedCoverage: true, overnightEditRetriedAndCommittedOnce: true,
      }));
    } finally {
      await pool.end();
    }
  }, 90_000);
});
