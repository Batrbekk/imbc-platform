import 'reflect-metadata';
import { qaInstanceReceipt } from '../src/modules/health/qa-instance.js';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { writeNativeArtifact } from './support/native-artifacts.js';
import { nativeContext } from './support/native-cohort.js';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import { Redis } from 'ioredis';
import nodemailer from 'nodemailer';
import {
  ROLES,
  AGAR_CDP_STATUSES,
  AGAR_CDP_TIER3_STATUSES,
  agarCdpRecordViewSchema,
  agarCdpHistorySchema,
  agarCdpProductOptionsSchema,
  operatorNoteReadSchema,
  operatorNoteHistorySchema,
  ownAgarCdpStatusListSchema,
  siteSurveyRecordViewSchema,
  lpsCompanyReadSchema,
  lpsEntryReadSchema,
  lpsOperatorListSchema,
  lpsOperatorEntrySchema,
  lpsOperatorDashboardSchema,
  operatorVisitReadSchema,
  operatorVisitReviewReadSchema,
  operatorVisitReviewsReadSchema,
  operatorVisitHistorySchema,
  type Role,
  type AgarCdpRecordView,
  type OperatorNoteRead,
  type LpsEntryRead,
  type OperatorVisitRead,
  cooperationOwnReadSchema,
  cooperationOwnMarkSchema,
  cooperationReviewMarkSchema,
  cooperationReviewsSchema,
  cooperationHistorySchema,
  type CooperationOwnMark,
} from '@imbc/contracts';
import { OBJECT_STORAGE, type ObjectStorage } from '../src/modules/files/object-storage.js';
import { verifyStoredContent } from '../src/modules/files/file-content.js';
import { notifyJobSchema } from '../src/notifications/enqueue.js';
import { QUEUES } from '../src/jobs/queues.js';
import { withQueueTransaction } from '../src/database/transaction.js';
import { FilesService } from '../src/modules/files/files.service.js';
import { AppModule } from '../src/app.module.js';
import { configureHttp } from '../src/common/http.js';
import { PG_POOL } from '../src/database/database.module.js';
import { applyMigrations } from '../src/database/migrator.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import { SessionService } from '../src/modules/auth/session.service.js';
import type { AuthUser, AuthContext } from '../src/modules/auth/auth.types.js';
import { AgarCdpService, AGAR_CDP_PROJECTION } from '../src/modules/agar-cdp/agar-cdp.service.js';
import { AgarCdpPublicationService } from '../src/modules/agar-cdp/agar-cdp-publication.service.js';
import { AgarCdpController } from '../src/modules/agar-cdp/agar-cdp.controller.js';
import { AgarCdpOwnStatusesController } from '../src/modules/agar-cdp/agar-cdp-own.controller.js';
import { AgarCdpUploadController, AgarCdpUploadGuard } from '../src/modules/agar-cdp/agar-cdp-upload.controller.js';
import { AgarCdpUploadService } from '../src/modules/agar-cdp/agar-cdp-upload.service.js';
import { OperatorNotesController } from '../src/modules/operator-notes/operator-notes.controller.js';
import { OperatorNotesService } from '../src/modules/operator-notes/operator-notes.service.js';
import {
  OperatorCooperationController,
  OperatorCooperationReviewsController,
} from '../src/modules/operator-cooperation/operator-cooperation.controller.js';
import { OperatorCooperationService } from '../src/modules/operator-cooperation/operator-cooperation.service.js';
import { CooperationSchemaService } from '../src/modules/operator-cooperation/cooperation-schema.service.js';
import {
  OperatorVisitsController,
  OperatorVisitReviewsController,
} from '../src/modules/operator-visits/operator-visits.controller.js';
import { OperatorVisitsService } from '../src/modules/operator-visits/operator-visits.service.js';
import { VisitUploadController } from '../src/modules/operator-visits/visit-upload.controller.js';
import { VisitUploadService } from '../src/modules/operator-visits/visit-upload.service.js';
import { LpsController } from '../src/modules/lps/lps.controller.js';
import { LpsOperatorController } from '../src/modules/lps/lps-operator.controller.js';
import { LpsOperatorService } from '../src/modules/lps/lps-operator.service.js';
import { FilePublicationReconciliationService } from '../src/modules/site-survey/file-publication-reconciliation.service.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';
import { openTestPool, resetDatabase } from './support/database.js';
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const pdf = Buffer.from('%PDF-1.7\n1 0 obj<<>>endobj\n%%EOF\n');
// All writes are relative to this hash-verified own copied test source, never earlier owner /tmp proofs.
describe.skipIf(!process.env.TEST_DATABASE_URL)('Root v5 actual mounted AGAR/Notes composition', () => {
  vi.setConfig({ hookTimeout: 60000, testTimeout: 60000 });
  let pool: pg.Pool,
    app: NestExpressApplication | undefined,
    url: string,
    s3: http.Server,
    s3url: string,
    workflow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>> | undefined;
  let g: Awaited<ReturnType<typeof seedSubmissionProfile>>,
    productId: string,
    record: AgarCdpRecordView,
    note: OperatorNoteRead;
  let lpsRecord: LpsEntryRead;
  let visitRecord: OperatorVisitRead;
  let cooperationMark: CooperationOwnMark;
  let cooperationRequestKey: string;
  let cooperationActorBefore: AuthUser | undefined;
  const role = 'root_v5_app_' + randomUUID().replaceAll('-', ''),
    password = randomUUID(),
    actors = {} as Record<Role, AuthUser>;
  let failBucket = false;
  let roleCreated = false,
    prior: Record<string, string | undefined> = {};
  const spies: ReturnType<typeof vi.spyOn>[] = [],
    traces: unknown[] = [],
    facts: unknown[] = [];
  const objects = new Map<string, Buffer>(),
    s3calls: { method: string; key: string; signed: boolean }[] = [];
  const otherClientCount = async () =>
    (
      await pool.query<{ n: number }>(
        "select count(*)::int n from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid() and backend_type='client backend'",
      )
    ).rows[0]!.n;
  const sendMail = vi.fn(async () => {
    throw Error('All external SMTP is forbidden in this local composition test');
  });
  const base = () => '/api/v1/profiles/' + g.profile,
    agar = () => base() + '/agar-cdp',
    notes = () => base() + '/operator-notes';
  const body = (fields: Record<string, unknown> = {}) => ({
    status: 'shortlisted',
    executionPercent: null,
    reportFileId: null,
    comment: null,
    ...fields,
  });
  const call = async (method: string, path: string, who: Role | 'none' = 'expert', input?: unknown, key?: string) => {
    const multipart = input instanceof FormData,
      res = await fetch(url + path, {
        method,
        headers: {
          origin: 'http://127.0.0.1:3000',
          ...(who === 'none' ? {} : { cookie: 'imbc-session=' + who }),
          ...(input !== undefined && !multipart ? { 'content-type': 'application/json' } : {}),
          ...(key ? { 'idempotency-key': key } : {}),
        },
        body: input === undefined ? undefined : multipart ? input : JSON.stringify(input),
      });
    const bytes = Buffer.from(await res.arrayBuffer());
    let data: any;
    try {
      data = JSON.parse(bytes.toString());
    } catch {
      data = bytes.toString();
    }
    traces.push({
      method,
      path,
      role: who,
      status: res.status,
      bytes: bytes.length,
      sha256: sha(bytes),
      code: data?.code,
    });
    expect(res.headers.get('cache-control')).toBe('no-store');
    return { status: res.status, data, bytes, headers: res.headers };
  };
  const upload = async (who: Role = 'expert') => {
    const f = new FormData();
    f.append('file', new Blob([new Uint8Array(pdf)], { type: 'application/octet-stream' }), 'root-v5-report.pdf');
    return call('POST', agar() + '/files', who, f);
  };
  const grants = async () => {
    await pool.query(`create role ${pg.escapeIdentifier(role)} login password ${pg.escapeLiteral(password)}`);
    roleCreated = true;
    await applyAppRoleGrants(pool, role);
    await pool.query(
      `grant usage on schema pgboss_auth_test to ${pg.escapeIdentifier(role)};grant all on all tables in schema pgboss_auth_test to ${pg.escapeIdentifier(role)};grant all on all sequences in schema pgboss_auth_test to ${pg.escapeIdentifier(role)};grant execute on all functions in schema pgboss_auth_test to ${pg.escapeIdentifier(role)}`,
    );
  };
  const removeRole = async () => {
    if (roleCreated) {
      await pool.query(`drop owned by ${pg.escapeIdentifier(role)};drop role ${pg.escapeIdentifier(role)}`);
      roleCreated = false;
    }
  };
  const factory = async () => {
    const a = await NestFactory.create<NestExpressApplication>(AppModule, {
      logger: false,
      abortOnError: false,
    });
    const sessions = a.select(AppModule).get(SessionService, { strict: true });
    spies.push(
      vi
        .spyOn(sessions, 'resolve')
        .mockImplementation(async (token: string | undefined): Promise<AuthContext | null> =>
          !token || !(ROLES as readonly string[]).includes(token)
            ? null
            : {
                sessionId: randomUUID(),
                mfaPassed: true,
                responsibilityAccepted: true,
                user: actors[token as Role],
              },
        ),
    );
    configureHttp(a);
    return a;
  };
  // NFR-11: only the isolated Docker API instance can identify itself to the browser QA broker.
  it('binds the isolated staging receipt to the Docker hostname; other origins have no QA route', async () => {
    const isolated = 'http://127.0.0.1:18080';
    const id = 'abbacafe7890';
    expect(qaInstanceReceipt(isolated, id)).toBe(createHash('sha256').update('imbc-qa-instance-v1:' + id).digest('hex'));
    expect(qaInstanceReceipt(isolated, 'not-a-container')).toBeNull();
    expect(qaInstanceReceipt('https://fixture.example.invalid', id)).toBeNull();
  });
  beforeAll(async () => {
    const u = new URL(process.env.TEST_DATABASE_URL!);
    if (u.hostname !== '127.0.0.1' || u.port !== String(nativeContext().port) || u.pathname !== '/imbc_auth_test')
      throw new Error('Verified disposable native database required');
    pool = openTestPool();
    const startupBackends = await pool.query(
      'select pid,backend_type,state from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid() order by pid',
    );
    writeNativeArtifact('root-mounted-startup-backends.json', JSON.stringify(startupBackends.rows));
    expect(await otherClientCount()).toBe(0);
    s3 = http.createServer(async (req, res) => {
      const key = new URL(req.url!, 'http://localhost').pathname;
      const method = req.method!;
      s3calls.push({
        method,
        key,
        signed: String(req.headers.authorization).startsWith('AWS4-HMAC-SHA256 '),
      });
      if (method === 'HEAD' && key.replace(/\/$/, '').split('/').length === 2) {
        res.writeHead(failBucket ? 503 : 200, {
          'x-amz-bucket-region': 'us-east-1',
        });
        res.end();
        return;
      }
      if (method === 'PUT') {
        const parts: Buffer[] = [];
        for await (const c of req) parts.push(Buffer.from(c));
        objects.set(key, Buffer.concat(parts));
        res.writeHead(200, { ETag: '"local-test"' });
        res.end();
        return;
      }
      if (method === 'DELETE') {
        objects.delete(key);
        res.writeHead(204);
        res.end();
        return;
      }
      const value = objects.get(key);
      if (!value) {
        res.writeHead(404, { 'content-type': 'application/xml' });
        res.end('<Error><Code>NoSuchKey</Code><Message>local missing</Message></Error>');
        return;
      }
      if (method === 'GET' || method === 'HEAD') {
        res.writeHead(200, {
          'content-length': String(value.length),
          'content-type': 'application/pdf',
        });
        res.end(method === 'HEAD' ? undefined : value);
        return;
      }
      res.writeHead(400);
      res.end();
    });
    await new Promise<void>((ok) => s3.listen(0, '127.0.0.1', ok));
    s3url = 'http://127.0.0.1:' + (s3.address() as { port: number }).port;
    const restricted = new URL(u);
    restricted.username = role;
    restricted.password = password;
    const vars = {
      NODE_ENV: 'test',
      DEPLOYMENT_ENV: 'development',
      PROCESS_ROLE: 'api',
      LOG_LEVEL: 'fatal',
      DATABASE_URL: restricted.href,
      PGBOSS_SCHEMA: 'pgboss_auth_test',
      PUBLIC_URL: 'http://127.0.0.1:3000',
      VALKEY_URL: 'redis://127.0.0.1:1',
      S3_ENDPOINT: s3url,
      S3_REGION: 'us-east-1',
      S3_ACCESS_KEY: 'synthetic-local',
      S3_SECRET_KEY: 'synthetic-local',
      OIDC_ISSUER: 'http://127.0.0.1:1/realms/local',
      OIDC_CLIENT_SECRET: 'synthetic-local',
      KEYCLOAK_ADMIN_CLIENT_SECRET: 'synthetic-local',
      SESSION_SECRET: 'synthetic-only-local-secret-32-characters',
      SMTP_URL: 'smtp://127.0.0.1:1',
      COOKIE_SECURE: 'false',
      DEV_FIXED_OTP_ENABLED: 'false',
      DEV_FIXED_OTP_USER_ID: '',
      DEV_FIXED_OTP_ACCOUNTS: '[]',
    };
    prior = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
    Object.assign(process.env, vars);
    spies.push(
      vi.spyOn(Redis.prototype, 'connect').mockResolvedValue(undefined),
      vi.spyOn(Redis.prototype, 'ping').mockResolvedValue('PONG'),
      vi.spyOn(Redis.prototype, 'get').mockResolvedValue(null),
      vi.spyOn(Redis.prototype, 'set').mockResolvedValue('OK'),
      vi.spyOn(Redis.prototype, 'del').mockResolvedValue(0),
      vi.spyOn(nodemailer, 'createTransport').mockReturnValue({
        verify: async () => true,
        sendMail,
        close: () => undefined,
      } as any),
    );
  });
  afterAll(async () => {
    await app?.close();
    await workflow?.close();
    if (cooperationActorBefore)
      await pool.query('update user_accounts set organization_id=$1 where id=$2', [
        cooperationActorBefore.organizationId,
        cooperationActorBefore.id,
      ]);
    await removeRole();
    await pool?.end();
    if (s3) await new Promise<void>((ok) => s3.close(() => ok()));
    expect(sendMail).not.toHaveBeenCalled();
    for (const spy of spies) spy.mockRestore();
    for (const [k, v] of Object.entries(prior)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    writeNativeArtifact(
      'root-v5-http.json',
      JSON.stringify(
        {
          boundary:
            'Real AppModule factories, restrictedPG, pg-boss, currentbusiness/native/publication and actualAWS SDK bytes to local S3-compatible HTTP fixture; synthetic SessionService resolve/Redis/SMTP external startup; all mail rejected',
          traces,
          facts,
          s3calls,
          smtpCalls: sendMail.mock.calls.length,
        },
        null,
        2,
      ) + '\n',
    );
  });
  it('native startup exclusivity still detects every additional client connection', async () => {
    const other = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 1 });
    try {
      await other.query('select 1');
      expect(await otherClientCount()).toBe(1);
    } finally {
      await other.end();
    }
    expect(await otherClientCount()).toBe(0);
  });
  it('full AppModule refuses actual prepared32 before readiness without serving any route', async () => {
    await resetDatabase(pool);
    await applyMigrations(pool, fileURLToPath(new URL('../drizzle', import.meta.url)), '10s', {
      untilTag: '0032_file_cutover_prepare',
    });
    const boss = new PgBoss({
      connectionString: process.env.TEST_DATABASE_URL!,
      schema: 'pgboss_auth_test',
      supervise: false,
      schedule: false,
    });
    await boss.start();
    await boss.stop();
    await grants();
    app = await factory();
    await expect(app.init()).rejects.toThrow(/cutover|finalized|ready/i);
    expect(app.get(FilePublicationReconciliationService).isReady()).toBe(false);
    await app.close();
    app = undefined;
    await removeRole();
  });
  it('full AppModule refuses pre37 cooperation schema before serving routes', async () => {
    await resetDatabase(pool);
    await applyMigrations(pool, fileURLToPath(new URL('../drizzle', import.meta.url)), '10s', {
      untilTag: '0036_operator_visits',
    });
    const boss = new PgBoss({
      connectionString: process.env.TEST_DATABASE_URL!,
      schema: 'pgboss_auth_test',
      supervise: false,
      schedule: false,
    });
    await boss.start();
    await boss.stop();
    await grants();
    app = await factory();
    await expect(app.init()).rejects.toThrow(/cooperation migration0037 must be ready/i);
    await app.close();
    app = undefined;
    await removeRole();
  });
  it('complete journal replay and full AppModule startup establish current publication readiness', async () => {
    await resetDatabase(pool);
    await applyMigrations(pool, fileURLToPath(new URL('../drizzle', import.meta.url)));
    const journal = JSON.parse(
      readFileSync(new URL('../drizzle/meta/_journal.json', import.meta.url), 'utf8'),
    ) as { entries: { tag: string; when: number }[] };
    expect((await pool.query('select hash,created_at from drizzle.__drizzle_migrations order by id')).rows)
      .toEqual(journal.entries.map(({ tag, when }) => ({
        hash: createHash('sha256').update(readFileSync(new URL(`../drizzle/${tag}.sql`, import.meta.url))).digest('hex'),
        created_at: String(when),
      })));
    workflow = await createVerifiedFixtureWorkflow(pool);
    g = await seedSubmissionProfile(pool);
    await workflow.verify(g);
    await workflow.green(g);
    const imbc = (await pool.query("select id from organizations where type='imbc'")).rows[0].id;
    for (const r of ROLES) {
      if (r === 'manufacturer') {
        actors[r] = g.actor;
        continue;
      }
      const type = ['expert', 'director', 'administrator'].includes(r)
        ? 'imbc'
        : r === 'operator'
          ? 'operator'
          : 'observer';
      const org =
        type === 'imbc'
          ? imbc
          : (await pool.query('insert into organizations(name,type)values($1,$2)returning id', ['Root v5 ' + r, type]))
              .rows[0].id;
      const uid = (
        await pool.query(
          "insert into user_accounts(organization_id,email,role,state,full_name)values($1,$2,$3,'active',$4)returning id",
          [org, randomUUID() + '@root-v5.local', r, 'Root ' + r],
        )
      ).rows[0].id;
      actors[r] = {
        id: uid,
        organizationId: org,
        organizationType: type,
        role: r,
        email: r + '@root-v5.local',
        fullName: 'Root ' + r,
        locale: 'en',
      } as AuthUser;
    }
    await grants();
    app = await factory();
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
    expect(app.get(FilePublicationReconciliationService).isReady()).toBe(true);
    expect((await call('GET', '/api/health/qa-instance', 'none')).status).toBe(404);
    const ready = await call('GET', '/api/health/ready', 'none');
    expect(ready.status).toBe(200);
    expect(ready.data.checks).toEqual({
      database: 'ok',
      cache: 'ok',
      storage: 'ok',
      publication: 'ok',
    });
    facts.push({
      cutover: (await pool.query('select phase,finalized_at is not null finalized from file_cutover_state')).rows,
      ready: ready.data,
    });
  });
  it('real controller injection and mandatory AGAR projection alias resolve to one business provider', async () => {
    expect(app!.get(AGAR_CDP_PROJECTION)).toBe(app!.get(AgarCdpPublicationService));
    for (const [C, S, field] of [
      [AgarCdpController, AgarCdpService, 'records'],
      [AgarCdpOwnStatusesController, AgarCdpService, 'records'],
      [AgarCdpUploadController, AgarCdpUploadService, 'uploads'],
      [AgarCdpUploadGuard, AgarCdpUploadService, 'uploads'],
      [OperatorNotesController, OperatorNotesService, 'notes'],
      [OperatorCooperationController, OperatorCooperationService, 'cooperation'],
      [OperatorCooperationReviewsController, OperatorCooperationService, 'cooperation'],
    ] as const) {
      expect(app!.get(C)).toBeInstanceOf(C);
      expect((app!.get(C) as any)[field]).toBe(app!.get(S));
    }
    expect((await app!.get<pg.Pool>(PG_POOL).query('select current_user u')).rows[0].u).toBe(role);
  });
  it('both LPS controllers resolve through the real AppModule and staff create retains approved business data', async () => {
    expect(app!.get(LpsController)).toBeInstanceOf(LpsController);
    expect(app!.get(LpsOperatorController)).toBeInstanceOf(LpsOperatorController);
    expect(app!.get(LpsOperatorService)).toBeInstanceOf(LpsOperatorService);
    const reference = async (dictionary: string, code: string) => {
      const dict =
        (await pool.query('select id from dictionary where code=$1', [dictionary])).rows[0]?.id ??
        (await pool.query('insert into dictionary(code,name) values($1,$2) returning id', [dictionary, dictionary]))
          .rows[0].id;
      const entry =
        (await pool.query('select id from dictionary_entry where dictionary_id=$1 and code=$2', [dict, code])).rows[0]
          ?.id ??
        (await pool.query('insert into dictionary_entry(dictionary_id,code) values($1,$2) returning id', [dict, code]))
          .rows[0].id;
      for (const locale of ['en', 'ru', 'kk'])
        await pool.query(
          'insert into dictionary_entry_translation(dictionary_entry_id,language,name) values($1,$2,$3) on conflict do nothing',
          [entry, locale, `${locale} ${code}`],
        );
      return entry as string;
    };
    await reference('programme', 'LPS');
    const statusId = await reference('lps_status', 'planning');
    const company = await call('POST', '/api/v1/lps/companies', 'expert', { name: 'Same mounted company' });
    expect(company.status).toBe(201);
    const first = lpsCompanyReadSchema.parse(company.data);
    const secondCompany = await call('POST', '/api/v1/lps/companies', 'administrator', { name: first.name });
    expect(secondCompany.status).toBe(201);
    const second = lpsCompanyReadSchema.parse(secondCompany.data);
    // P1-01 (owner decision 05.12.2026, designer wave 2): the director only reads projects; the SME creates.
    expect((await call('POST', '/api/v1/lps/entries', 'director', { companyId: first.id })).status).toBe(403);
    const entry = await call('POST', '/api/v1/lps/entries', 'expert', {
      companyId: first.id,
      scopeDescription: 'Visible mounted pump',
      statusId,
      plannedLaunch: 'TBD',
      lastUpdatedOn: '2026-11-16',
      investmentUsd: '8.0000',
      newJobs: 7,
      comment: 'MOUNTED_HIDDEN_COMMENT',
      contacts: [{ fullName: 'MOUNTED_HIDDEN_PERSON', roleTitle: null, emails: ['hidden@root-v5.local'], phones: [] }],
    });
    expect(entry.status).toBe(201);
    lpsRecord = lpsEntryReadSchema.parse(entry.data);
    expect(lpsRecord.comment).toBe('MOUNTED_HIDDEN_COMMENT');
    const another = await call('POST', '/api/v1/lps/entries', 'administrator', {
      companyId: second.id,
      scopeDescription: 'Visible mounted service',
      statusId,
      plannedLaunch: '2029',
    });
    expect(another.status).toBe(201);
    const compact = await call('GET', '/api/v1/lps/operator/entries', 'operator');
    expect(compact.status).toBe(200);
    expect(lpsOperatorListSchema.parse(compact.data).total).toBe(2);
    const dashboard = await call('GET', '/api/v1/lps/operator/dashboard', 'operator');
    expect(dashboard.status).toBe(200);
    expect(lpsOperatorDashboardSchema.parse(dashboard.data).totalCompanies).toBe(2);
  });
  it.each(ROLES)(
    'actual mounted %s selects exactly the permitted LPS projection without a staff bypass',
    async (who) => {
      const compact = await call('GET', `/api/v1/lps/operator/entries/${lpsRecord.id}`, who);
      expect(compact.status).toBe(who === 'operator' ? 200 : 403);
      if (who === 'operator') {
        const row = lpsOperatorEntrySchema.parse(compact.data);
        expect(Object.keys(row).sort()).toEqual(
          [
            'id',
            'company',
            'scopeDescription',
            'status',
            'commodityGroups',
            'regions',
            'plannedLaunch',
            'lastUpdatedOn',
          ].sort(),
        );
        expect(compact.bytes.toString()).not.toMatch(
          /MOUNTED_HIDDEN|hidden@|investmentUsd|newJobs|sourceType|createdAt|updatedAt/,
        );
      }
      const full = await call('GET', `/api/v1/lps/entries/${lpsRecord.id}`, who);
      const staff = ['expert', 'administrator', 'director'].includes(who);
      expect(full.status).toBe(staff ? 200 : 403);
      if (staff) expect(lpsEntryReadSchema.parse(full.data).comment).toBe('MOUNTED_HIDDEN_COMMENT');
      const company = await call('GET', `/api/v1/lps/companies/${lpsRecord.company.id}`, who);
      expect(company.status).toBe(staff ? 200 : 403);
      expect((await call('POST', '/api/v1/lps/operator/entries', who, {})).status).toBe(404);
    },
  );
  it('current persisted LPS policy refusal denies the actual compact routes without private response bytes', async () => {
    await pool.query(
      "update policy_rule set effect='deny' where role='operator' and action in('lps.read','lps.dashboard')",
    );
    try {
      for (const path of ['/entries', `/entries/${lpsRecord.id}`, '/dashboard']) {
        const denied = await call('GET', '/api/v1/lps/operator' + path, 'operator');
        expect(denied.status).toBe(403);
        expect(denied.bytes.toString()).not.toContain(lpsRecord.scopeDescription);
      }
    } finally {
      await pool.query(
        "update policy_rule set effect='allow' where role='operator' and action in('lps.read','lps.dashboard')",
      );
    }
    for (const query of ['comment=secret', 'contactNames=secret', 'sort=investmentUsd']) {
      expect((await call('GET', '/api/v1/lps/operator/entries?' + query, 'operator')).status).toBe(400);
    }
  });
  it('canonical product options and AGAR create are actual mounted audited native records', async () => {
    const p = agarCdpProductOptionsSchema.parse((await call('GET', agar() + '/product-options')).data);
    productId = p.items[0]!.productLineIdentityId;
    const key = randomUUID(),
      input = body({
        productLineIdentityId: productId,
        executionPercent: '100.00',
        comment: 'Mounted AGAR with optional report',
      }),
      made = await call('POST', agar(), 'expert', input, key);
    expect(made.status).toBe(201);
    record = agarCdpRecordViewSchema.parse(made.data);
    expect(record.kind).toBe('agar');
    expect(record.report).toBeNull();
    expect((await call('POST', agar(), 'expert', input, key)).data).toEqual(record);
    expect((await call('POST', agar(), 'expert', { ...input, comment: 'changed' }, key)).status).toBe(409);
  });
  it('all eight ordinary statuses keep exact three-status tier3 predicate independent of progress/report', async () => {
    for (const status of AGAR_CDP_STATUSES.filter((x) => x !== 'requested')) {
      const changed = await call(
        'PUT',
        agar() + '/' + record.id,
        'expert',
        body({
          status,
          executionPercent: '0.00',
          expectedUpdatedAt: record.updatedAt,
        }),
        randomUUID(),
      );
      expect(changed.status).toBe(200);
      record = agarCdpRecordViewSchema.parse(changed.data);
      const company = await call('GET', '/api/v1/catalog/companies/' + g.profile, 'operator');
      expect(company.status).toBe(200);
      expect(company.data.tier).toBe('tier_1');
      expect(company.data.tier3Products.map((p: any) => p.productLineIdentityId)).toEqual(
        (AGAR_CDP_TIER3_STATUSES as readonly string[]).includes(status) ? [productId] : [],
      );
      expect(record.report).toBeNull();
    }
    const bad = await call(
      'PUT',
      agar() + '/' + record.id,
      'expert',
      body({ status: 'requested', expectedUpdatedAt: record.updatedAt }),
      randomUUID(),
    );
    expect(bad.status).toBe(400);
    expect(bad.data.code).toBe('agar_cdp_request_required');
  });
  it('Unicode10000 and decimal2 gates align DTO/native and malformed fields do not write', async () => {
    const value = await call(
      'PUT',
      agar() + '/' + record.id,
      'expert',
      body({
        status: 'report_issued',
        comment: '😀'.repeat(10000),
        executionPercent: '12.3',
        expectedUpdatedAt: record.updatedAt,
      }),
      randomUUID(),
    );
    expect(value.status).toBe(200);
    record = agarCdpRecordViewSchema.parse(value.data);
    expect(record.executionPercent).toBe('12.30');
    for (const fields of [
      { comment: '😀'.repeat(10001) },
      { executionPercent: '12.345' },
      { executionPercent: '100.01' },
    ])
      expect(
        (
          await call(
            'PUT',
            agar() + '/' + record.id,
            'expert',
            body({ ...fields, expectedUpdatedAt: record.updatedAt }),
            randomUUID(),
          )
        ).status,
      ).toBe(400);
  });
  it.each(ROLES)('mounted ClassC/own status controls for %s', async (r) => {
    expect((await call('GET', agar(), r)).status).toBe(['expert', 'director'].includes(r) ? 200 : 403);
    expect((await call('GET', agar() + '/' + record.id + '/history', r)).status).toBe(
      ['expert', 'director'].includes(r) ? 200 : 403,
    );
    const own = await call('GET', '/api/v1/profiles/own/agar-cdp-statuses', r);
    expect(own.status).toBe(r === 'manufacturer' ? 200 : 403);
    if (r === 'manufacturer') {
      const rows = ownAgarCdpStatusListSchema.parse(own.data).items;
      expect(Object.keys(rows[0]!).sort()).toEqual(['id', 'kind', 'productLineIdentityId', 'status']);
    }
    if (r !== 'expert') expect((await upload(r)).status).toBe(403);
  });
  it('actual AWS private unbound candidate is false/forbidden, exact saved pin GET and HEAD become allowed', async () => {
    const up = await upload();
    expect(up.status).toBe(201);
    const f = up.data.upload;
    expect(f).toMatchObject({
      versionNumber: 1,
      contentAvailable: true,
      canDownload: false,
    });
    const path = '/api/v1/files/' + f.fileId + '/content?version=1',
      reads = s3calls.length;
    for (const method of ['GET', 'HEAD']) expect((await call(method, path)).status).toBe(403);
    expect(s3calls.length).toBe(reads);
    const saved = await call(
      'PUT',
      agar() + '/' + record.id,
      'expert',
      body({
        status: 'report_issued',
        reportFileId: f.fileId,
        expectedUpdatedAt: record.updatedAt,
      }),
      randomUUID(),
    );
    expect(saved.status).toBe(200);
    record = agarCdpRecordViewSchema.parse(saved.data);
    expect(record.report).toMatchObject({
      fileId: f.fileId,
      versionId: f.versionId,
      versionNumber: 1,
      canDownload: true,
      contentAvailable: true,
    });
    for (const method of ['GET', 'HEAD']) {
      const res = await call(method, path, 'director');
      expect(res.status).toBe(200);
      expect(res.headers.get('content-length')).toBe(String(pdf.length));
      expect(res.bytes).toEqual(method === 'GET' ? pdf : Buffer.alloc(0));
    }
    for (const r of ['manufacturer', 'operator', 'observer', 'administrator'] as const)
      expect((await call('GET', path, r)).status).toBe(403);
    expect(objects.size).toBe(1);
    expect([...objects.values()][0]).toEqual(pdf);
    expect(s3calls.filter((x) => x.method === 'PUT' || x.method === 'GET').every((x) => x.signed)).toBe(true);
    facts.push({
      privateObjectCount: objects.size,
      exactFileId: f.fileId,
      exactVersionId: f.versionId,
      actualSdkSigned: true,
    });
  });
  it('canonical ClassD create/replay and current author delete preserve full immutable history', async () => {
    const key = randomUUID(),
      input = { body: 'Root mounted immutable operator note' },
      made = await call('POST', notes(), 'operator', input, key);
    expect(made.status).toBe(201);
    note = operatorNoteReadSchema.parse(made.data);
    expect((await call('POST', notes(), 'operator', input, key)).data).toEqual(note);
    expect(note.authorId).toBe(actors.operator.id);
    expect(
      (
        await call('PUT', notes() + '/' + note.id, 'operator', {
          body: 'edited',
        })
      ).status,
    ).toBe(404);
    const deleted = await call(
      'DELETE',
      notes() + '/' + note.id,
      'operator',
      { expectedUpdatedAt: note.updatedAt },
      randomUUID(),
    );
    expect(deleted.status).toBe(200);
    const after = operatorNoteReadSchema.parse(deleted.data);
    expect(after.body).toBe(note.body);
    expect(after.createdAt).toBe(note.createdAt);
    expect(after.authorId).toBe(note.authorId);
    expect(after.deletedAt).not.toBeNull();
    // P1-05 (owner decision 05.12.2026): notes are visible to the author's organisation only, not to the SME or director.
    expect((await call('GET', notes() + '/' + note.id + '/history', 'director')).status).toBe(403);
    const h = operatorNoteHistorySchema.parse(
      (await call('GET', notes() + '/' + note.id + '/history', 'operator')).data,
    );
    expect(h.items).toHaveLength(2);
    expect(h.items[0]!.before!.body).toBe(note.body);
    expect(h.items[0]!.after.body).toBe(note.body);
  });
  it.each(ROLES)('mounted Notes same-organisation/staff read versus refused %s', async (r) => {
    expect((await call('GET', notes(), r)).status).toBe(r === 'operator' ? 200 : 403);
    if (r !== 'operator')
      expect((await call('POST', notes(), r, { body: 'refused role' }, randomUUID())).status).toBe(403);
  });
  it('fresh persisted policy and actor changes refuse both current records and saved bytes before S3', async () => {
    const before = s3calls.length;
    try {
      await pool.query("update policy_rule set effect='deny' where role='expert' and action='imbc_records.read'");
      expect((await call('GET', agar())).status).toBe(403);
      expect((await call('GET', '/api/v1/files/' + record.report!.fileId + '/content?version=1')).status).toBe(403);
    } finally {
      await pool.query("update policy_rule set effect='allow' where role='expert' and action='imbc_records.read'");
    }
    expect(s3calls.length).toBe(before);
    try {
      await pool.query("update user_accounts set state='blocked' where id=$1", [actors.operator.id]);
      expect((await call('GET', notes(), 'operator')).status).toBe(403);
    } finally {
      await pool.query("update user_accounts set state='active' where id=$1", [actors.operator.id]);
    }
  });

  it('real registered newer v2 never changes frozen current/history AGAR v1 or authorizes unbound ClassC v2', async () => {
    const files = app!.get(FilesService),
      later = Buffer.from('%PDF-1.7\n2 0 obj<<>>endobj\n%%EOF\n'),
      accepted = {
        bytes: later,
        checksum: sha(later),
        originalName: 'newer-v2.pdf',
        declaredMediaType: 'application/pdf',
        mediaType: 'application/pdf' as const,
      };
    const f = record.report!,
      before = (await pool.query('select md5(to_jsonb(r)::text)hash from agar_cdp_operation r order by id')).rows;
    const version = await files.withStagedObject(accepted, (k) =>
      withQueueTransaction(app!.get<pg.Pool>(PG_POOL), (tx, q) =>
        files.recordVersion(tx, q, f.fileId, {
          uploadedBy: actors.expert.id,
          upload: accepted,
          storageKey: k,
        }),
      ),
    );
    expect(version.versionNumber).toBe(2);
    expect((await pool.query('select md5(to_jsonb(r)::text)hash from agar_cdp_operation r order by id')).rows).toEqual(
      before,
    );
    const current = agarCdpRecordViewSchema.parse((await call('GET', agar() + '/' + record.id)).data);
    expect(current.report).toMatchObject({
      versionId: f.versionId,
      versionNumber: 1,
    });
    const history = agarCdpHistorySchema.parse(
      (await call('GET', agar() + '/' + record.id + '/history', 'director')).data,
    );
    expect(
      history.items
        .flatMap((x) => [x.before?.report, x.after.report])
        .filter(Boolean)
        .every((x) => x!.versionId === f.versionId),
    ).toBe(true);
    const calls = s3calls.length;
    expect((await call('GET', '/api/v1/files/' + f.fileId + '/content?version=2', 'director')).status).toBe(404);
    expect(s3calls.length).toBe(calls);
    expect((await call('GET', '/api/v1/files/' + f.fileId + '/content?version=1', 'director')).bytes).toEqual(pdf);
    await pool.query('update file_version set storage_verified_at=null where id=$1', [f.versionId]);
    const missing = agarCdpRecordViewSchema.parse((await call('GET', agar() + '/' + record.id, 'director')).data);
    expect(missing.report).toMatchObject({
      versionId: f.versionId,
      versionNumber: 1,
      contentAvailable: false,
      canDownload: false,
    });
    const metadata = (
      await pool.query('select byte_size::text,checksum,storage_key from file_version where id=$1', [f.versionId])
    ).rows[0];
    await verifyStoredContent(
      app!.get<ObjectStorage>(OBJECT_STORAGE),
      'imbc-files',
      metadata.storage_key,
      { byteSize: Number(metadata.byte_size), checksum: metadata.checksum },
      true,
    );
    await pool.query('update file_version set storage_verified_at=clock_timestamp() where id=$1', [f.versionId]);
    expect((await pool.query('select md5(to_jsonb(r)::text)hash from agar_cdp_operation r order by id')).rows).toEqual(
      before,
    );
    facts.push({
      currentFrozenV1: f.versionId,
      newRegisteredV2: version.versionId,
      newUnboundV2Denied: true,
      availabilityFollowsExactV1: true,
    });
  });
  it('actual same-org colleague reads but cannot delete; author organisation move preserves immutable old-org history without leaking', async () => {
    const author = actors.operator,
      key = randomUUID(),
      made = await call(
        'POST',
        notes(),
        'operator',
        { body: 'Historical organisation survives current actor transfer' },
        key,
      );
    expect(made.status).toBe(201);
    const n = operatorNoteReadSchema.parse(made.data);
    const id = (
        await pool.query(
          "insert into user_accounts(organization_id,email,role,state,full_name)values($1,$2,'operator','active','Old organisation colleague')returning id",
          [author.organizationId, randomUUID() + '@root-v5.local'],
        )
      ).rows[0].id,
      cohort = { ...author, id };
    actors.operator = cohort;
    expect((await call('GET', notes() + '/' + n.id, 'operator')).status).toBe(200);
    expect(
      (await call('DELETE', notes() + '/' + n.id, 'operator', { expectedUpdatedAt: n.updatedAt }, randomUUID())).status,
    ).toBe(404);
    const before = (await pool.query('select to_jsonb(n)row from operator_note n where id=$1', [n.id])).rows[0].row,
      ops = (await pool.query('select to_jsonb(o)row from operator_note_operation o where note_id=$1', [n.id])).rows;
    const b = (
      await pool.query("insert into organizations(name,type)values('Transferred operator B','operator')returning id")
    ).rows[0].id;
    await pool.query('update user_accounts set organization_id=$2 where id=$1', [author.id, b]);
    actors.operator = { ...author, organizationId: b };
    expect((await call('GET', notes() + '/' + n.id, 'operator')).status).toBe(404);
    expect(
      (await call('DELETE', notes() + '/' + n.id, 'operator', { expectedUpdatedAt: n.updatedAt }, randomUUID())).status,
    ).toBe(404);
    // P1-05 (owner decision 05.12.2026): the director no longer reads operator notes; the old-org colleague still does.
    expect((await call('GET', notes() + '/' + n.id, 'director')).status).toBe(403);
    actors.operator = cohort;
    const kept = operatorNoteReadSchema.parse((await call('GET', notes() + '/' + n.id, 'operator')).data);
    expect(kept).toMatchObject({
      body: n.body,
      authorId: author.id,
      operatorOrganizationId: author.organizationId,
      createdAt: n.createdAt,
    });
    expect((await pool.query('select to_jsonb(n)row from operator_note n where id=$1', [n.id])).rows[0].row).toEqual(
      before,
    );
    expect(
      (await pool.query('select to_jsonb(o)row from operator_note_operation o where note_id=$1', [n.id])).rows,
    ).toEqual(ops);
    await pool.query('update user_accounts set organization_id=$2 where id=$1', [author.id, author.organizationId]);
    actors.operator = author;
    facts.push({
      historicalAuthorId: author.id,
      immutableOperatorOrganization: author.organizationId,
      currentMoveAllowed: true,
      formerTenantCannotReadOrDelete: true,
    });
  });
  it('same35 migrator/grants refix preserves immutable operations/audit/dictionaries and forbids raw archive/history mutations', async () => {
    const digest = async () => {
      const out: Record<string, unknown> = {};
      for (const t of [
        'audit_entries',
        'agar_cdp_operation',
        'operator_note_operation',
        'file_scan_migration_archive',
        'drizzle.__drizzle_migrations',
        'dictionary_entry',
      ])
        out[t] = (
          await pool.query(
            `select count(*)::int n,md5(coalesce(string_agg(to_jsonb(r)::text,',' order by to_jsonb(r)::text),'')) hash from ${t} r`,
          )
        ).rows[0];
      return out;
    };
    const before = await digest();
    await applyMigrations(pool, fileURLToPath(new URL('../drizzle', import.meta.url)));
    await applyAppRoleGrants(pool, role);
    expect(await digest()).toEqual(before);
    for (const t of ['audit_entries', 'agar_cdp_operation', 'operator_note_operation', 'file_scan_migration_archive'])
      await expect(app!.get<pg.Pool>(PG_POOL).query('delete from ' + t + ' where false')).rejects.toMatchObject({
        code: '42501',
      });
    expect(
      agarCdpHistorySchema.parse((await call('GET', agar() + '/' + record.id + '/history', 'director')).data).items
        .length,
    ).toBeGreaterThan(5);
    facts.push({ refixImmutable: before });
  });
  let originalAuditIds: string[] = [];
  const immutablePublication = async () => {
    const out: Record<string, unknown> = {};
    for (const t of [
      'audit_entries',
      'site_survey_record',
      'site_survey_operation',
      'agar_cdp_operation',
      'operator_note_operation',
      'notification',
      'pgboss_auth_test.job',
    ])
      out[t] = (
        await pool.query(
          `select count(*)::int n,md5(coalesce(string_agg(to_jsonb(r)::text,',' order by to_jsonb(r)::text),''))hash from ${t} r${t === 'audit_entries' && originalAuditIds.length ? ' where id=any($1::uuid[])' : ''}`,
          t === 'audit_entries' && originalAuditIds.length ? [originalAuditIds] : [],
        )
      ).rows[0];
    return out;
  };
  const publication = async () => ({
    state: (
      await pool.query(
        'select site_surveyed,generation::text generation from site_survey_publication_state where profile_id=$1',
        [g.profile],
      )
    ).rows[0],
    card: (await pool.query('select tier,site_surveyed,card from catalog_visible where profile_id=$1', [g.profile]))
      .rows[0],
    notices: (
      await pool.query('select * from site_survey_notice_outbox where profile_id=$1 order by generation', [g.profile])
    ).rows,
  });
  const restart = async () => {
    await app?.close();
    app = await factory();
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  };
  let survey: any,
    surveyFile: {
      id: string;
      storage_key: string;
      byte_size: string;
      checksum: string;
    },
    publicationImmutable: Record<string, unknown>;
  it('mounted actual Survey upload/create establish tier2/gen1, failure midway real bootstrap transaction rolls back and never readies', async () => {
    const f = new FormData();
    f.append('file', new Blob([new Uint8Array(pdf)]), 'restart-survey.pdf');
    const uploaded = await call('POST', base() + '/site-surveys/files', 'expert', f);
    expect(uploaded.status).toBe(201);
    const made = await call(
      'POST',
      base() + '/site-surveys',
      'expert',
      {
        visitStartedOn: '2026-11-16',
        visitEndedOn: null,
        result: 'yes',
        expiresOn: null,
        comment: 'Actual bootstrap reconciliation',
        reportFileId: uploaded.data.upload.fileId,
      },
      randomUUID(),
    );
    expect(made.status).toBe(201);
    survey = siteSurveyRecordViewSchema.parse(made.data);
    const original = await publication();
    expect(original.state).toEqual({ site_surveyed: true, generation: '1' });
    expect(original.card).toMatchObject({
      tier: 'tier_2',
      site_surveyed: true,
    });
    expect(original.notices).toHaveLength(1);
    const dispatch = randomUUID(),
      event = original.notices[0].id,
      job = await workflow!.boss.send(
        QUEUES.notify,
        notifyJobSchema.parse({
          rule: 'NOT-11',
          eventKey: `site-surveyed:${g.profile}:1`,
          profileId: g.profile,
          organizationId: g.org,
          related: { type: 'site_survey_notice', id: event },
          params: {
            schema: 'survey-notice-v1',
            generation: '1',
            dispatchId: dispatch,
          },
        }),
      );
    expect(job).toBeTruthy();
    await pool.query(
      "update site_survey_notice_outbox set state='queued',queued_at=clock_timestamp(),dispatch_id=$2,notification_job_id=$3 where id=$1",
      [event, dispatch, job],
    );
    surveyFile = (
      await pool.query('select id,storage_key,byte_size::text,checksum from file_version where id=$1', [
        survey.report.versionId,
      ])
    ).rows[0];
    objects.delete('/imbc-files/' + surveyFile.storage_key);
    await pool.query('update file_version set storage_verified_at=null where id=$1', [surveyFile.id]);
    const stale = await publication();
    originalAuditIds = (await pool.query('select id from audit_entries')).rows.map((x) => x.id);
    publicationImmutable = await immutablePublication();
    expect(stale.card.tier).toBe('tier_2');
    await pool.query(
      "create function root_v4_reconciliation_failure()returns trigger language plpgsql as $$begin if not new.site_surveyed then raise exception 'Actual test midpoint failure';end if;return new;end$$;create trigger root_v4_reconciliation_failure before update on catalog_visible for each row execute function root_v4_reconciliation_failure()",
    );
    await app!.close();
    app = await factory();
    try {
      await expect(app.init()).rejects.toThrow();
      expect(app.get(FilePublicationReconciliationService).isReady()).toBe(false);
      expect(await publication()).toEqual(stale);
      expect(await immutablePublication()).toEqual(publicationImmutable);
    } finally {
      await app.close();
      app = undefined;
      await pool.query(
        'drop trigger root_v4_reconciliation_failure on catalog_visible;drop function root_v4_reconciliation_failure()',
      );
    }
    facts.push({
      midwayBootstrapRollback: true,
      scope: { profileId: g.profile, organizationId: g.org },
      exactMissingPins: {
        fileId: survey.report.fileId,
        versionId: survey.report.versionId,
      },
      before: stale.state,
    });
  });
  it('compatible35 nonempty full AppModule repairs exact missing report tier2→tier1/gen1 and obsolete queued NOT11 before ready', async () => {
    await restart();
    expect(app!.get(FilePublicationReconciliationService).isReady()).toBe(true);
    expect((await call('GET', '/api/health/ready', 'none')).status).toBe(200);
    const after = await publication();
    expect(after.state).toEqual({ site_surveyed: false, generation: '1' });
    expect(after.card).toMatchObject({
      tier: 'tier_1',
      site_surveyed: false,
    });
    expect(after.notices).toHaveLength(1);
    expect(after.notices[0]).toMatchObject({
      state: 'obsolete',
      dispatch_id: null,
      notification_job_id: null,
    });
    expect(after.notices[0].resolved_at).not.toBeNull();
    expect(await immutablePublication()).toEqual(publicationImmutable);
    const exact = siteSurveyRecordViewSchema.parse(
      (await call('GET', base() + '/site-surveys/' + survey.id, 'director')).data,
    );
    expect(exact.report).toMatchObject({
      fileId: survey.report.fileId,
      versionId: survey.report.versionId,
      contentAvailable: false,
      canDownload: false,
    });
    const get = await call('GET', '/api/v1/files/' + survey.report.fileId + '/content?version=1', 'director');
    expect(get.status).toBe(403);
    expect(get.data.code).toBe('forbidden');
    expect((await pool.query('select count(*)::int n from audit_entries')).rows[0].n).toBe(originalAuditIds.length + 1);
    const stable = await publication();
    await restart();
    expect(await publication()).toEqual(stable);
    expect(await immutablePublication()).toEqual(publicationImmutable);
    facts.push({
      missingReconciliation: after.state,
      oldQueuedEventObsolete: true,
      idempotentNonemptyRestart: true,
    });
  });
  it('actual exact same-byte private recovery then bootstrap increments generation once, pending NOT11 also fences after subsequent loss', async () => {
    const storage = app!.get<ObjectStorage>(OBJECT_STORAGE);
    await storage.put('imbc-files', surveyFile.storage_key, pdf, 'application/pdf');
    await verifyStoredContent(
      storage,
      'imbc-files',
      surveyFile.storage_key,
      {
        byteSize: Number(surveyFile.byte_size),
        checksum: surveyFile.checksum,
      },
      true,
    );
    await pool.query('update file_version set storage_verified_at=clock_timestamp() where id=$1', [surveyFile.id]);
    await restart();
    const recovered = await publication();
    expect(recovered.state).toEqual({ site_surveyed: true, generation: '2' });
    expect(recovered.card.tier).toBe('tier_2');
    expect(recovered.notices.map((x) => x.state)).toEqual(['obsolete', 'pending']);
    expect(await immutablePublication()).toEqual(publicationImmutable);
    const read = siteSurveyRecordViewSchema.parse(
      (await call('GET', base() + '/site-surveys/' + survey.id, 'director')).data,
    );
    expect(read.report).toMatchObject({
      fileId: survey.report.fileId,
      versionId: surveyFile.id,
      contentAvailable: true,
      canDownload: true,
    });
    await restart();
    expect(await publication()).toEqual(recovered);
    objects.delete('/imbc-files/' + surveyFile.storage_key);
    await pool.query('update file_version set storage_verified_at=null where id=$1', [surveyFile.id]);
    await restart();
    const unavailable = await publication();
    expect(unavailable.state).toEqual({
      site_surveyed: false,
      generation: '2',
    });
    expect(unavailable.card.tier).toBe('tier_1');
    expect(unavailable.notices.map((x) => x.state)).toEqual(['obsolete', 'obsolete']);
    expect(unavailable.notices.every((x) => x.dispatch_id === null && x.notification_job_id === null)).toBe(true);
    expect(await immutablePublication()).toEqual(publicationImmutable);
    facts.push({
      sameExactVersionRecovered: surveyFile.id,
      recoveryGeneration: '2',
      noDuplicateGenerationEvent: true,
      pendingEventObsolete: true,
    });
  });
  it('actual S3 readiness loss is503 while live/current publication remain sound and recovery needs no business write', async () => {
    failBucket = true;
    try {
      const ready = await call('GET', '/api/health/ready', 'none');
      expect(ready.status).toBe(503);
      expect(ready.data.checks).toMatchObject({
        database: 'ok',
        storage: 'fail',
        publication: 'ok',
      });
      expect((await call('GET', '/api/health/live', 'none')).status).toBe(200);
    } finally {
      failBucket = false;
    }
    expect((await call('GET', '/api/health/ready', 'none')).status).toBe(200);
    expect(await immutablePublication()).toEqual(publicationImmutable);
  });
  it('full AppModule registers Visits providers and binds an uploaded private exact version without changing publication', async () => {
    expect(app!.get(OperatorVisitsController)).toBeInstanceOf(OperatorVisitsController);
    expect(app!.get(OperatorVisitReviewsController)).toBeInstanceOf(OperatorVisitReviewsController);
    expect(app!.get(VisitUploadController)).toBeInstanceOf(VisitUploadController);
    expect(app!.get(OperatorVisitsService)).toBeInstanceOf(OperatorVisitsService);
    expect(app!.get(VisitUploadService)).toBeInstanceOf(VisitUploadService);
    const published = await publication(),
      sealed = await immutablePublication();
    const multipart = new FormData();
    multipart.append(
      'file',
      new Blob([new Uint8Array(pdf)], { type: 'application/octet-stream' }),
      'root-v7-visit.pdf',
    );
    const uploaded = await call('POST', base() + '/operator-visits/files', 'operator', multipart);
    expect(uploaded.status).toBe(201);
    const file = uploaded.data.upload;
    expect(file).toMatchObject({ versionNumber: 1, contentAvailable: true, canDownload: false });
    const content = '/api/v1/files/' + file.fileId + '/content?version=1',
      sdkBefore = s3calls.length;
    expect((await call('GET', content, 'operator')).status).toBe(403);
    expect(s3calls.length).toBe(sdkBefore);
    const input = { visitedOn: '2026-11-01', fileId: file.fileId },
      key = randomUUID();
    const created = await call('POST', base() + '/operator-visits', 'operator', input, key);
    expect(created.status).toBe(201);
    visitRecord = operatorVisitReadSchema.parse(created.data);
    expect(visitRecord).toMatchObject({
      profileId: g.profile,
      operatorOrganizationId: actors.operator.organizationId,
      visitedOn: input.visitedOn,
      file: {
        fileId: file.fileId,
        versionId: file.versionId,
        versionNumber: 1,
        canDownload: true,
        contentAvailable: true,
      },
    });
    expect((await call('POST', base() + '/operator-visits', 'operator', input, key)).data).toEqual(visitRecord);
    for (const method of ['GET', 'HEAD']) {
      const read = await call(method, content, 'operator');
      expect(read.status).toBe(200);
      expect(read.bytes).toEqual(method === 'GET' ? pdf : Buffer.alloc(0));
      expect(read.headers.get('content-length')).toBe(String(pdf.length));
    }
    expect(await publication()).toEqual(published);
    expect(await immutablePublication()).toEqual(sealed);
    facts.push({
      mountedVisitId: visitRecord.id,
      exactVisitVersionId: file.versionId,
      unrelatedPublicationUnchanged: true,
    });
  });
  it.each(ROLES)(
    'full AppModule %s keeps operator and staff visit routes separate and director decisions read-only',
    async (who) => {
      const operator = await call('GET', base() + '/operator-visits/' + visitRecord.id, who);
      expect(operator.status).toBe(who === 'operator' ? 200 : 403);
      if (who === 'operator') {
        operatorVisitReadSchema.parse(operator.data);
        expect(operator.bytes.toString()).not.toMatch(/decision|decidedBy|decidedAt|operatorOrganizationName/);
      }
      const staff = await call('GET', base() + '/operator-visit-reviews/' + visitRecord.id, who);
      expect(staff.status).toBe(['expert', 'director'].includes(who) ? 200 : 403);
      if (['expert', 'director'].includes(who)) {
        operatorVisitReviewReadSchema.parse(staff.data);
        const listed = await call('GET', base() + '/operator-visit-reviews', who);
        expect(listed.status).toBe(200);
        expect(operatorVisitReviewsReadSchema.parse(listed.data).canDecide).toBe(who === 'expert');
      }
      if (who !== 'expert') {
        const forbidden = await call(
          'POST',
          base() + '/operator-visit-reviews/' + visitRecord.id + '/decision',
          who,
          { decision: 'validated', expectedDecision: 'waiting', expectedDecidedAt: null },
          randomUUID(),
        );
        expect(forbidden.status).toBe(403);
      }
    },
  );
  it('mounted SME decisions retain a historical sealed response after a later verdict and stale new CAS cannot mutate', async () => {
    const url = base() + '/operator-visit-reviews/' + visitRecord.id + '/decision';
    const input = { decision: 'validated', expectedDecision: 'waiting', expectedDecidedAt: null },
      key = randomUUID();
    const accepted = await call('POST', url, 'expert', input, key);
    expect(accepted.status).toBe(201);
    const first = operatorVisitReviewReadSchema.parse(accepted.data);
    const later = await call(
      'POST',
      url,
      'expert',
      { decision: 'rejected', expectedDecision: first.decision, expectedDecidedAt: first.decidedAt },
      randomUUID(),
    );
    expect(later.status).toBe(201);
    expect(operatorVisitReviewReadSchema.parse(later.data).decision).toBe('rejected');
    const operations = async () =>
      (await pool.query('select count(*)::int n from operator_visit_operation where visit_id=$1', [visitRecord.id]))
        .rows[0].n;
    const count = await operations();
    expect((await call('POST', url, 'expert', input, key)).data).toEqual(first);
    expect((await call('POST', url, 'expert', input, randomUUID())).status).toBe(409);
    expect(await operations()).toBe(count);
    const history = await call('GET', base() + '/operator-visit-reviews/' + visitRecord.id + '/history', 'director');
    expect(history.status).toBe(200);
    expect(operatorVisitHistorySchema.parse(history.data).items).toHaveLength(3);
    expect((await call('GET', base() + '/operator-visits/' + visitRecord.id, 'operator')).data).toEqual(visitRecord);
  });
  it('mounted current operator policy revokes both Visit DTO and private saved bytes before the SDK', async () => {
    const path = '/api/v1/files/' + visitRecord.file!.fileId + '/content?version=1';
    await pool.query("update policy_rule set effect='deny' where role='operator' and action='operator_marks.write'");
    try {
      const before = s3calls.length;
      expect((await call('GET', base() + '/operator-visits/' + visitRecord.id, 'operator')).status).toBe(403);
      expect((await call('GET', path, 'operator')).status).toBe(403);
      expect(s3calls.length).toBe(before);
      expect((await call('GET', base() + '/operator-visit-reviews/' + visitRecord.id, 'director')).status).toBe(200);
    } finally {
      await pool.query("update policy_rule set effect='allow' where role='operator' and action='operator_marks.write'");
    }
    expect((await call('GET', path, 'operator')).bytes).toEqual(pdf);
  });
  it('mounted Cooperation captures canonical organisation and replays the first pending request without a duplicate', async () => {
    cooperationActorBefore = actors.operator;
    const ncoc = (await pool.query("select organization_id id from canonical_major_operator where code='NCOC'")).rows[0]
      .id;
    await pool.query('update user_accounts set organization_id=$1 where id=$2', [ncoc, actors.operator.id]);
    actors.operator = { ...actors.operator, organizationId: ncoc };
    const path = base() + '/operator-cooperation';
    const own = await call('GET', path, 'operator');
    expect(own.status).toBe(200);
    expect(cooperationOwnReadSchema.parse(own.data)).toMatchObject({ confirmedMajorCount: 0, mark: null });
    const body = { requested: true, expectedRequestId: null, expectedUpdatedAt: null },
      key = (cooperationRequestKey = randomUUID());
    const first = await call('PUT', path, 'operator', body, key);
    expect(first.status).toBe(200);
    cooperationMark = cooperationOwnMarkSchema.parse(first.data);
    expect(cooperationMark).toMatchObject({
      operatorOrganizationId: ncoc,
      requested: true,
      confirmed: null,
      pending: true,
    });
    const before = (await pool.query('select count(*)::int n from works_with_mark_change')).rows[0].n;
    expect((await call('PUT', path, 'operator', body, key)).data).toEqual(cooperationMark);
    expect((await pool.query('select count(*)::int n from works_with_mark_change')).rows[0].n).toBe(before);
    expect(cooperationMark).not.toHaveProperty('decision');
    expect(cooperationMark).not.toHaveProperty('operatorOrganizationName');
  });
  it.each(ROLES)(
    'mounted %s Cooperation routes preserve own/staff separation and director cannot decide',
    async (who) => {
      const own = await call('GET', base() + '/operator-cooperation', who);
      expect(own.status).toBe(who === 'operator' ? 200 : 403);
      const staff = await call('GET', base() + '/operator-cooperation-reviews', who);
      expect(staff.status).toBe(['expert', 'director'].includes(who) ? 200 : 403);
      if (staff.status === 200) {
        const rows = cooperationReviewsSchema.parse(staff.data);
        expect(rows.items.find((x) => x.id === cooperationMark.id)?.decision).toBe('waiting');
        expect(rows.canDecide).toBe(who === 'expert');
      }
      if (who === 'director')
        expect(
          (
            await call(
              'POST',
              base() + '/operator-cooperation-reviews/' + cooperationMark.id + '/decision',
              who,
              {
                requestId: cooperationMark.requestId,
                decision: 'validated',
                expectedDecision: 'waiting',
                expectedDecidedAt: null,
              },
              randomUUID(),
            )
          ).status,
        ).toBe(403);
    },
  );
  it('mounted SME Cooperation decision publishes count once and historical request receipt stays unchanged', async () => {
    const path = base() + '/operator-cooperation-reviews/' + cooperationMark.id;
    const body = {
        requestId: cooperationMark.requestId,
        decision: 'validated',
        expectedDecision: 'waiting',
        expectedDecidedAt: null,
      },
      key = randomUUID();
    const first = await call('POST', path + '/decision', 'expert', body, key);
    expect(first.status).toBe(201);
    const accepted = cooperationReviewMarkSchema.parse(first.data);
    expect(accepted).toMatchObject({ confirmed: true, pending: false, decision: 'validated' });
    expect((await call('POST', path + '/decision', 'expert', body, key)).data).toEqual(accepted);
    expect(
      (
        await call(
          'PUT',
          base() + '/operator-cooperation',
          'operator',
          { requested: true, expectedRequestId: null, expectedUpdatedAt: null },
          cooperationRequestKey,
        )
      ).data,
    ).toEqual(cooperationMark);
    const own = await call('GET', base() + '/operator-cooperation', 'operator');
    expect(cooperationOwnReadSchema.parse(own.data).confirmedMajorCount).toBe(1);
    const company = await call('GET', '/api/v1/catalog/companies/' + g.profile, 'operator');
    expect(company.status).toBe(200);
    expect(company.data.worksWithCount).toBe(1);
    const history = await call('GET', path + '/history', 'director');
    expect(history.status).toBe(200);
    expect(cooperationHistorySchema.parse(history.data).items).toHaveLength(2);
  });
  it('mounted fresh Cooperation policy denial refuses the write and preserves sealed receipts', async () => {
    const own = cooperationOwnReadSchema.parse((await call('GET', base() + '/operator-cooperation', 'operator')).data);
    const before = (await pool.query('select count(*)::int n from works_with_mark_change')).rows[0].n;
    await pool.query("update policy_rule set effect='deny'where role='operator'and action='operator_marks.write'");
    try {
      expect((await call('GET', base() + '/operator-cooperation', 'operator')).status).toBe(403);
      expect(
        (
          await call(
            'PUT',
            base() + '/operator-cooperation',
            'operator',
            { requested: false, expectedRequestId: own.mark!.requestId, expectedUpdatedAt: own.mark!.updatedAt },
            randomUUID(),
          )
        ).status,
      ).toBe(403);
      expect((await pool.query('select count(*)::int n from works_with_mark_change')).rows[0].n).toBe(before);
      expect((await call('GET', base() + '/operator-cooperation-reviews', 'director')).status).toBe(200);
    } finally {
      await pool.query("update policy_rule set effect='allow'where role='operator'and action='operator_marks.write'");
    }
  });
  it('actual startup schema check refuses a disabled native cooperation seal and recovers only after restoration', async () => {
    const ready = app!.get(CooperationSchemaService);
    await ready.onModuleInit();
    await pool.query('alter table works_with_mark_change disable trigger works_with_change_seal');
    try {
      await expect(ready.onModuleInit()).rejects.toThrow(/cooperation migration0037 must be ready/i);
    } finally {
      await pool.query('alter table works_with_mark_change enable trigger works_with_change_seal');
    }
    await ready.onModuleInit();
    facts.push({ cooperationSchema37: true, disabledSealRefused: true, confirmedCanonicalCount: 1 });
  });
});
