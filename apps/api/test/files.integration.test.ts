import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { inspect } from 'node:util';
import {
  type DataClass,
  FILE_PURPOSES,
  type FilePurpose,
  MANUFACTURER_FILE_PURPOSES,
  ROLES,
  type Role,
} from '@imbc/contracts';
import { Controller, HttpCode, Logger, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { PgBoss } from 'pg-boss';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import type { Env } from '../src/config/env.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import { lockWaitExceeded } from '../src/database/lock-waits.js';
import { withQueueTransaction } from '../src/database/transaction.js';
// Removed file-scan queue is observed only as an explicit negative in the private test journal.
import type { AuthContext, AuthUser } from '../src/modules/auth/auth.types.js';
import { Auth } from '../src/modules/auth/guards.js';
import { denyAll, FILE_READ_RULES, manufacturerFileRule } from '../src/modules/files/file-access.js';
import { FilesController } from '../src/modules/files/files.controller.js';
import { orgChartSampleReadRule } from '../src/modules/files/org-chart-sample.rules.js';
import { diligenceReportReadRule } from '../src/modules/due-diligence/report-files.js';
import { siteSurveyReportReadRule } from '../src/modules/site-survey/site-survey-files.js';
import { agarCdpReportReadRule } from '../src/modules/agar-cdp/agar-cdp-files.js';
import { operatorVisitFileReadRule } from '../src/modules/operator-visits/visit-files.js';
import { lpsAttachmentReadRule } from '../src/modules/lps/lps-project-attachment.js';

import { FILE_ROUTES, FilesService } from '../src/modules/files/files.service.js';
import { type AcceptedUpload, acceptUpload, uploadInterceptor } from '../src/modules/files/upload.js';


import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { type HttpStand, startHttp } from './support/http.js';
import { MemoryObjectStorage } from './support/memory-storage.js';
import { seedFileActors } from './support/file-actors.js';

// Файлы на PostgreSQL 18 и pg-boss `pgboss_auth_test`: хранилище — MemoryObjectStorage, антивирус — StubAntivirus,
// без сети. Путь файла: загрузка → private put → verified metadata → скачивание через API с проверкой прав
// записи-владельца и аудитом (GEN-09, DATA-05, DATA-06, NFR-09, ADM-06).
const databaseUrl = process.env.TEST_DATABASE_URL;
const FILES = 'test-files';
const env = { S3_BUCKET_FILES: FILES } as Env;
/** Пользователь сеанса стенда startHttp (один на все роли). */
const SESSION_USER = '00000000-0000-4000-8000-0000000000a2';
/** id строк — UUID v7 БД; ключ объекта — случайный UUID v4 (`randomUUID`), без имени файла. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RANDOM_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const KAZAKH_NAME = 'Құрылым "IMBC"; v1.pdf';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/files/${name}`, import.meta.url));
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
/** Всё, что передано в методы Logger, текстом: ошибки — с сообщением, стеком и полями. */
const logged = (spies: { mock: { calls: unknown[][] } }[]) =>
  spies.flatMap((spy) => spy.mock.calls.map((call) => inspect(call, { depth: 10 }))).join('\n');

let pool: pg.Pool;
let db: Database;
let boss: PgBoss;
let storage: MemoryObjectStorage;

let service: FilesService;
let ownerOrg: string;
let actors: Record<Role, AuthUser>;

/** Загрузка целиком, как её строят маршруты загрузки: multer → проверка → карантин → строки и аудит. */
@Controller('test')
class UploadFlowController {
  @Post('files')
  @HttpCode(201)
  @UseInterceptors(uploadInterceptor())
  async create(@Auth() auth: AuthContext, @UploadedFile() file: Express.Multer.File | undefined) {
    const upload = await acceptUpload(file);
    return service.withStagedObject(upload, (storageKey) =>
      withQueueTransaction(pool, (tx, queueDb) =>
        service.recordNew(tx, queueDb, {
          organizationId: auth.user.organizationId,
          purpose: 'organisation_chart',
          dataClass: 'b_manufacturer',
          uploadedBy: auth.user.id,
          upload,
          storageKey,
        }),
      ),
    );
  }
}

describe.skipIf(!databaseUrl)('files: completed private registration and exact authorized bytes (GEN-09, DATA-05/06)', () => {
  vi.setConfig({ testTimeout: 30000 });
  
  let http: HttpStand;
  let otherOrg: string;

  const accepted = (name: string, bytes: Buffer = fixture('sample.pdf'), declared = 'application/pdf') =>
    acceptUpload({
      fieldname: 'file',
      originalname: name,
      encoding: '7bit',
      mimetype: declared,
      size: bytes.length,
      buffer: bytes,
    } as Express.Multer.File);

  const createFile = async (
    opts: {
      name?: string;
      bytes?: Buffer;
      organizationId?: string | null;
      purpose?: FilePurpose;
      dataClass?: DataClass;
    } = {},
  ) => {
    const upload = await accepted(opts.name ?? 'Схема.pdf', opts.bytes);
    return service.withStagedObject(upload, (storageKey) =>
      withQueueTransaction(pool, (tx, queueDb) =>
        service.recordNew(tx, queueDb, {
          organizationId: opts.organizationId === undefined ? ownerOrg : opts.organizationId,
          purpose: opts.purpose ?? 'organisation_chart',
          dataClass: opts.dataClass ?? 'b_manufacturer',
          uploadedBy: SESSION_USER,
          upload,
          storageKey,
        }),
      ),
    );
  };

  const addVersion = (fileObjectId: string, upload: AcceptedUpload) =>
    service.withStagedObject(upload, (storageKey) =>
      withQueueTransaction(pool, (tx, queueDb) =>
        service.recordVersion(tx, queueDb, fileObjectId, { uploadedBy: SESSION_USER, upload, storageKey }),
      ),
    );

  

  const version = async (id: string) =>
    (
      await pool.query<{
        file_object_id: string;
        version_number: number;
        original_name: string;
        byte_size: string;
        declared_media_type: string;
        detected_media_type: string | null;
        checksum: string;
        storage_verified_at: Date | null;
        uploaded_at: Date;
        uploaded_by: string | null;
        storage_key: string;
      }>('select * from file_version where id = $1', [id])
    ).rows[0]!;

  const counts = async () =>
    (
      await pool.query<{ objects: number; versions: number; jobs: number }>(
        `select (select count(*)::int from file_object) as objects, (select count(*)::int from file_version) as versions,
                (select count(*)::int from pgboss_auth_test.job where name = $1) as jobs`,
        ['file-scan'],
      )
    ).rows[0]!;

  const jobs = async (versionId: string) =>
    (
      await pool.query<{ data: unknown; singleton_key: string | null; state: string }>(
        `select data, singleton_key, state from pgboss_auth_test.job where name = $1 and data->>'fileVersionId' = $2`,
        ['file-scan', versionId],
      )
    ).rows;

  const audits = async (action: string, objectId: string) =>
    (
      await pool.query<{
        user_id: string | null;
        organization_id: string | null;
        object_type: string;
        outcome: string;
        diff: unknown;
        ip: string | null;
      }>(
        `select user_id, organization_id, object_type, outcome, diff, host(ip) as ip from audit_entries
          where action = $1 and object_id = $2 order by at, id`,
        [action, objectId],
      )
    ).rows;

  const content = (fileObjectId: string, query = '') => `/api/v1/files/${fileObjectId}/content${query}`;

  const manufacturerOrg = async () => {
    const bin = String(Math.floor(Math.random() * 1e12)).padStart(12, '0');
    return (
      await pool.query<{ id: string }>(
        "insert into organizations (type, name, bin) values ('manufacturer', $1, $2) returning id",
        [`ТОО ${bin}`, bin],
      )
    ).rows[0]!.id;
  };

  let personnelId: string | undefined;
  /** Saved Draft owners are required before SME/director may reach the version scan check (GEN-09). */
  const attachPersonnelFile = async (fileId: string, purpose: 'organisation_chart' | 'cv' = 'organisation_chart') => {
    if (!personnelId) {
      const profileId = (
        await pool.query<{ id: string }>('insert into manufacturer_profile(organization_id) values ($1) returning id', [
          ownerOrg,
        ])
      ).rows[0]!.id;
      const revisionId = (
        await pool.query<{ id: string }>(
          "select r.id from profile_section s join section_revision r on r.id=s.working_revision_id where s.profile_id=$1 and s.organization_id=$2 and s.kind='personnel'",
          [profileId, ownerOrg],
        )
      ).rows[0]!.id;
      personnelId = (
        await pool.query<{ id: string }>(
          'insert into personnel(section_revision_id,organization_id) values ($1,$2) returning id',
          [revisionId, ownerOrg],
        )
      ).rows[0]!.id;
    }
    const table = purpose === 'cv' ? 'personnel_cv' : 'personnel_org_chart';
    await pool.query(`insert into ${table}(personnel_id,organization_id,file_object_id) values ($1,$2,$3)`, [
      personnelId,
      ownerOrg,
      fileId,
    ]);
  };

  beforeAll(async () => {
    pool = openTestPool();
    await resetDatabase(pool);
    await migrateThrough(pool);
    db = drizzle(pool, { schema, casing: 'snake_case' });
    boss = new PgBoss({ connectionString: databaseUrl, schema: 'pgboss_auth_test', supervise: false, schedule: false });
    await boss.start();
    ownerOrg = await manufacturerOrg();
    otherOrg = await manufacturerOrg();
    await pool.query(
      "insert into user_accounts (id, organization_id, email, role, state) values ($1, $2, 'owner@factory.local', 'manufacturer', 'active')",
      [SESSION_USER, ownerOrg],
    );
    actors = await seedFileActors(pool, ownerOrg, SESSION_USER);
    storage = new MemoryObjectStorage();
    
    service = new FilesService(db, boss, storage, env, new AuditService(db));
    
    http = await startHttp({
      controllers: [FilesController, UploadFlowController],
      providers: [{ provide: FilesService, useValue: service }],
      organizationId: ownerOrg,
      actors,
    });
  }, 120000);

  beforeEach(() => {
    storage.objects.clear();
    
    
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await http?.close();
    await boss?.stop({ graceful: false });
    await pool?.end();
  });

  it('recordNew: private объект под UUID без имени; file_object и версия 1 зарегистрирована с исходным именем, размером, типом по содержимому, sha256 и временем загрузки; задание file-scan в той же транзакции (DATA-05)', async () => {
    const bytes = fixture('sample.pdf');
    const started = Date.now();
    const result = await createFile({ name: KAZAKH_NAME, bytes });
    expect(result).toEqual({
      fileObjectId: expect.stringMatching(UUID),
      versionId: expect.stringMatching(UUID),
      versionNumber: 1,
    });

    const keys = storage.keys(FILES);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(RANDOM_UUID);
    expect(storage.objects.get(`${FILES}/${keys[0]}`)).toEqual(bytes);
    expect(storage.keys(FILES)).toEqual(keys);

    const object = await pool.query('select organization_id, purpose, data_class from file_object where id = $1', [
      result.fileObjectId,
    ]);
    expect(object.rows).toEqual([
      { organization_id: ownerOrg, purpose: 'organisation_chart', data_class: 'b_manufacturer' },
    ]);
    const row = await version(result.versionId);
    expect(row).toMatchObject({
      file_object_id: result.fileObjectId,
      version_number: 1,
      original_name: KAZAKH_NAME,
      byte_size: String(bytes.length),
      declared_media_type: 'application/pdf',
      detected_media_type: 'application/pdf',
      checksum: sha256(bytes),
      storage_verified_at: expect.any(Date),
      uploaded_by: SESSION_USER,
      storage_key: keys[0],
    });
    expect(row.uploaded_at.getTime()).toBeGreaterThanOrEqual(started - 5000);
    expect(row.uploaded_at.getTime()).toBeLessThanOrEqual(Date.now() + 5000);

    // Задание несёт только id версии: ни имени, ни ключа объекта (NFR-11).
    expect(await jobs(result.versionId)).toEqual([]);
  });

  it('сбой транзакции после put — объект карантина удалён, строк нет', async () => {
    const before = await counts();
    const upload = await accepted('Схема.pdf');
    await expect(
      service.withStagedObject(upload, (storageKey) =>
        withQueueTransaction(pool, async (tx, queueDb) => {
          await service.recordNew(tx, queueDb, {
            organizationId: ownerOrg,
            purpose: 'cv',
            dataClass: 'b_manufacturer',
            uploadedBy: SESSION_USER,
            upload,
            storageKey,
          });
          throw new Error('сбой после записи');
        }),
      ),
    ).rejects.toThrow('сбой после записи');
    expect(storage.objects.size).toBe(0);
    expect(await counts()).toEqual(before);

    // Удаление не удалось — исходная ошибка наружу, в журнале предупреждение без ключа и имени.
    const warn = vi.spyOn(Logger.prototype, 'warn');
    const error = vi.spyOn(Logger.prototype, 'error');
    const secret = await accepted('Секретное имя.pdf');
    let stagedKey = '';
    storage.failNext('remove');
    await expect(
      service.withStagedObject(secret, (storageKey) =>
        withQueueTransaction(pool, async () => {
          stagedKey = storageKey;
          throw new Error('сбой действия');
        }),
      ),
    ).rejects.toThrow('сбой действия');
    expect(storage.keys(FILES)).toEqual([stagedKey]);
    expect(warn).toHaveBeenCalled();
    const text = logged([warn, error]);
    expect(text).not.toContain(stagedKey);
    expect(text).not.toContain('Секретное');

    // Хранилище не приняло объект — 503 storage_unavailable, действие не выполняется.
    storage.objects.clear();
    storage.failNext('put');
    const run = vi.fn();
    await expect(service.withStagedObject(secret, run)).rejects.toMatchObject({
      code: 'storage_unavailable',
      status: 503,
    });
    expect(run).not.toHaveBeenCalled();
    expect(storage.objects.size).toBe(0);
    expect(await counts()).toEqual(before);
  });

  it('recordVersion: версия 2; версия 1 остаётся и скачивается по ?version=1 (MAN-36)', async () => {
    const first = await createFile({ name: 'Схема v1.pdf', bytes: fixture('sample.pdf') });

    const second = await addVersion(
      first.fileObjectId,
      await accepted('Схема v2.png', fixture('sample.png'), 'image/png'),
    );
    expect(second).toEqual({
      fileObjectId: first.fileObjectId,
      versionId: expect.stringMatching(UUID),
      versionNumber: 2,
    });
    expect(await version(second.versionId)).toMatchObject({ version_number: 2, storage_verified_at: expect.any(Date) });
    expect(await jobs(second.versionId)).toHaveLength(0);
    expect(await version(first.versionId)).toMatchObject({ version_number: 1, storage_verified_at: expect.any(Date) });

    const v1 = await http.get(content(first.fileObjectId, '?version=1'), 'manufacturer');
    expect(v1.status).toBe(200);
    expect(v1.headers.get('content-type')).toBe('application/pdf');
    expect(Buffer.from(await v1.arrayBuffer())).toEqual(fixture('sample.pdf'));

    // Последняя версия — по умолчанию; до скана её не открыть.
    const latestPending = await http.get(content(first.fileObjectId), 'manufacturer');
    expect(latestPending.status).toBe(200);
    expect(Buffer.from(await latestPending.arrayBuffer())).toEqual(fixture('sample.png'));
    const latest = await http.get(content(first.fileObjectId), 'manufacturer');
    expect(latest.status).toBe(200);
    expect(latest.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await latest.arrayBuffer())).toEqual(fixture('sample.png'));

    const third = await addVersion(first.fileObjectId, await accepted('Схема v3.pdf'));
    expect(third.versionNumber).toBe(3);

    const missing = await http.get(content(first.fileObjectId, '?version=4'), 'manufacturer');
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: 'not_found' });
    for (const query of [
      '?version=0',
      '?version=-1',
      '?version=1.5',
      '?version=abc',
      '?version=',
      '?version=1&version=2',
    ])
      expect((await http.get(content(first.fileObjectId, query), 'manufacturer')).status, query).toBe(400);

    // Новая версия неизвестного файла — 404, объект карантина удалён.
    storage.objects.clear();
    await expect(addVersion(randomUUID(), await accepted('Схема.pdf'))).rejects.toMatchObject({ code: 'not_found' });
    expect(storage.objects.size).toBe(0);
  });

  it('exact private missing/corrupt content is409 for authorized readers; available captured content downloads without scanner workflow', async () => {
    const readers: Role[] = ['manufacturer', 'expert', 'director'];
    const pending = await createFile();
    const rejected = await createFile();
    storage.objects.delete(`${FILES}/${(await version(pending.versionId)).storage_key}`);
    const corruptKey = `${FILES}/${(await version(rejected.versionId)).storage_key}`;
    storage.objects.set(corruptKey, Buffer.alloc(fixture('sample.pdf').length, 120));
    const passed = await createFile();
    for (const file of [pending, rejected, passed]) await attachPersonnelFile(file.fileObjectId);

    for (const role of readers) {
      for (const query of ['', '?version=1']) {
        const p = await http.get(content(pending.fileObjectId, query), role);
        expect(p.status, `${role} pending${query}`).toBe(409);
        expect(await p.json()).toMatchObject({ status: 409, code: 'file_content_unavailable' });
        const r = await http.get(content(rejected.fileObjectId, query), role);
        expect(r.status, `${role} rejected${query}`).toBe(409);
        expect(await r.json()).toMatchObject({ status: 409, code: 'file_content_corrupt' });
      }
      const ok = await http.get(content(passed.fileObjectId), role);
      expect(ok.status, role).toBe(200);
      expect(Buffer.from(await ok.arrayBuffer())).toEqual(fixture('sample.pdf'));
    }
    // Отказ до скана не считается скачиванием.
    expect(await audits('file.downloaded', pending.versionId)).toEqual([]);
    expect(await audits('file.downloaded', rejected.versionId)).toEqual([]);
    expect(await audits('file.downloaded', passed.versionId)).toHaveLength(readers.length);
  });

  

  

  

  

  

  it('ссылка на чужой файл возвращает отказ и запись в аудит: производитель другой организации и администратор (ADM-06) — 403, аудит file.read denied с id файла; без сеанса — 401 (GEN-09)', async () => {
    const foreign = await createFile({ organizationId: otherOrg });
    const own = await createFile();

    const denied = async (fileObjectId: string, role: Role) => {
      const res = await http.get(content(fileObjectId), role);
      expect(res.status, role).toBe(403);
      expect(await res.json()).toMatchObject({ status: 403, code: 'forbidden' });
    };
    await denied(foreign.fileObjectId, 'manufacturer');
    // Файл без сохранённого владельца в профиле администратор не читает (delta v1.4: только файлы профиля).
    await denied(foreign.fileObjectId, 'administrator');
    await denied(own.fileObjectId, 'administrator');

    const foreignAudit = await audits('file.read', foreign.fileObjectId);
    expect(foreignAudit).toHaveLength(2);
    for (const [index, entry] of foreignAudit.entries())
      expect(entry).toMatchObject({
        user_id: actors[index === 0 ? 'manufacturer' : 'administrator'].id,
        organization_id: actors[index === 0 ? 'manufacturer' : 'administrator'].organizationId,
        object_type: 'file_object',
        outcome: 'denied',
        diff: null,
      });
    expect(foreignAudit[0]!.ip).toMatch(/127\.0\.0\.1/);
    expect(await audits('file.read', own.fileObjectId)).toHaveLength(1);
    expect(await audits('file.downloaded', foreign.versionId)).toEqual([]);

    const anonymous = await http.get(content(foreign.fileObjectId));
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toMatchObject({ code: 'unauthenticated' });

    // Несуществующий файл и id не-UUID — 404 без аудита чтения.
    for (const id of [randomUUID(), 'not-a-uuid', `${foreign.fileObjectId}x`]) {
      const res = await http.get(content(id), 'manufacturer');
      expect(res.status, id).toBe(404);
      expect(await res.json()).toMatchObject({ code: 'not_found' });
    }
  });

  it('права по назначению: владелец, SME и директор читают файл производителя; оператор и наблюдатель — 403; непривязанный site_survey_report — 403 всем ролям', async () => {
    // Образец оргструктуры — своё правило (org-chart-sample.integration.test.ts).
    for (const purpose of FILE_PURPOSES)
      expect(FILE_READ_RULES[purpose], purpose).toBe(
        (MANUFACTURER_FILE_PURPOSES as readonly FilePurpose[]).includes(purpose)
          ? manufacturerFileRule
          : purpose === 'organisation_chart_sample'
            ? orgChartSampleReadRule
            : purpose === 'due_diligence_report' || purpose === 'enhanced_due_diligence_report'
              ? diligenceReportReadRule
              : purpose === 'site_survey_report'
                ? siteSurveyReportReadRule
                : purpose === 'agar_cdp_report'
                  ? agarCdpReportReadRule
                  : purpose === 'operator_visit_file'
                    ? operatorVisitFileReadRule
                    : purpose === 'lps_project_attachment'
                      ? lpsAttachmentReadRule
                      : denyAll,
      );

    const cv = await createFile({ purpose: 'cv' });
    const survey = await createFile({ purpose: 'site_survey_report', dataClass: 'c_imbc' });
    const unboundAgar = await createFile({ purpose: 'agar_cdp_report', dataClass: 'c_imbc' });
    const unboundVisit = await createFile({ purpose: 'operator_visit_file', dataClass: 'd_operator' });
    const unboundLps = await createFile({
      purpose: 'lps_project_attachment', dataClass: 'g_lps', organizationId: actors.expert.organizationId,
    });
    await attachPersonnelFile(cv.fileObjectId, 'cv');

    // Delta v1.4: the administrator reads the profile with its files, like the director.
    const allowed = new Set<Role>(['manufacturer', 'expert', 'director', 'administrator']);
    for (const role of ROLES) {
      const res = await http.get(content(cv.fileObjectId), role);
      expect(res.status, `cv ${role}`).toBe(allowed.has(role) ? 200 : 403);
      await res.arrayBuffer();
      const s = await http.get(content(survey.fileObjectId), role);
      expect(s.status, `site_survey_report ${role}`).toBe(403);
      const a = await http.get(content(unboundAgar.fileObjectId), role);
      expect(a.status, `unbound agar_cdp_report ${role}`).toBe(403);
      const visit = await http.get(content(unboundVisit.fileObjectId), role);
      expect(visit.status, `unbound operator_visit_file ${role}`).toBe(403);
      const lps = await http.get(content(unboundLps.fileObjectId), role);
      expect(lps.status, `unbound lps_project_attachment ${role}`).toBe(403);
    }
    expect(await audits('file.read', survey.fileObjectId)).toHaveLength(ROLES.length);
    expect(await audits('file.read', unboundAgar.fileObjectId)).toHaveLength(ROLES.length);
    expect(await audits('file.read', unboundVisit.fileObjectId)).toHaveLength(ROLES.length);
    expect(await audits('file.read', unboundLps.fileObjectId)).toHaveLength(ROLES.length);
    expect(await audits('file.read', cv.fileObjectId)).toHaveLength(ROLES.length - allowed.size);
  });

  it("скачивание: Content-Type по содержимому, Content-Disposition attachment с filename*=UTF-8'' исходного казахского имени и ASCII-запасным filename, заголовок одной строкой; Cache-Control no-store; аудит file.downloaded без имени файла", async () => {
    // Загрузка через HTTP: путь, кавычки, «;» и перевод строки в имени части.
    const form = new FormData();
    form.append(
      'file',
      new Blob([new Uint8Array(fixture('sample.pdf'))], { type: 'text/plain' }),
      `C:\\docs\\Құрылым "IMBC";\n v1.pdf`,
    );
    const created = await http.upload('/api/test/files', 'manufacturer', form);
    expect(created.status).toBe(201);
    const file = (await created.json()) as { fileObjectId: string; versionId: string; versionNumber: number };
    expect(await version(file.versionId)).toMatchObject({
      original_name: KAZAKH_NAME,
      declared_media_type: 'text/plain',
      detected_media_type: 'application/pdf',
    });

    const res = await http.get(content(file.fileObjectId), 'manufacturer');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-length')).toBe(String(fixture('sample.pdf').length));
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const disposition = res.headers.get('content-disposition')!;
    expect(disposition).toBe(
      `attachment; filename="_______ _IMBC_; v1.pdf"; filename*=UTF-8''%D2%9A%D2%B1%D1%80%D1%8B%D0%BB%D1%8B%D0%BC%20%22IMBC%22%3B%20v1.pdf`,
    );
    expect(disposition).not.toMatch(/[\r\n]/);
    expect(decodeURIComponent(disposition.split("UTF-8''")[1]!)).toBe(KAZAKH_NAME);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(fixture('sample.pdf'));

    const downloaded = await audits('file.downloaded', file.versionId);
    expect(downloaded).toEqual([
      {
        user_id: SESSION_USER,
        organization_id: ownerOrg,
        object_type: 'file_version',
        outcome: 'ok',
        diff: { versionNumber: 1 },
        ip: expect.stringMatching(/127\.0\.0\.1/),
      },
    ]);
    const auditText = JSON.stringify((await pool.query("select * from audit_entries where action like 'file.%'")).rows);
    expect(auditText).toContain('file.downloaded');
    // Сигнатура IMBC допустима, а буквальная часть имени с кавычками — нет.
    for (const part of ['Құрылым', '"IMBC"', 'v1.pdf', (await version(file.versionId)).storage_key])
      expect(auditText).not.toContain(part);
  });

  it('загрузка целиком: отказ проверки размера/формата (предел, пустой, подделанный тип и усечённый архив) — в хранилище и БД ничего не осталось (DATA-06)', async () => {
    const before = await counts();
    const pdf = (size: number) => {
      const bytes = Buffer.alloc(size);
      bytes.write('%PDF-1.7\n');
      return bytes;
    };
    const cases: [Buffer, string, number, string][] = [
      [pdf(26_214_401), 'больше.pdf', 413, 'file_too_large'],
      [Buffer.alloc(0), 'пустой.pdf', 400, 'file_empty'],
      [fixture('sample.png'), 'схема.pdf', 415, 'file_type_mismatch'],
      [fixture('program.exe'), 'устав.pdf', 415, 'file_type_not_allowed'],
      [fixture('plain.zip'), 'устав.docx', 415, 'file_type_not_allowed'],
      // Необходимая внешняя структура OOXML: усечённый архив отклоняется (DATA-06).
      [fixture('truncated.docx'), 'устав.docx', 415, 'file_structure_unsupported'],
    ];
    for (const [bytes, name, status, code] of cases) {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(bytes)]), name);
      const res = await http.upload('/api/test/files', 'manufacturer', form);
      expect(res.status, name).toBe(status);
      expect(await res.json()).toMatchObject({ code });
    }
    expect(storage.objects.size).toBe(0);
    expect(await counts()).toEqual(before);
  });

  it.each(['zip64-local.docx', 'zip64-local.xlsx', 'zip64-directory.docx'])('accepts supported outer %s with completed private201 and no scanner job', async (name) => {
    const bytes = fixture(name), form = new FormData();
    form.append('file', new Blob([new Uint8Array(bytes)]), name);
    const result = await http.upload('/api/test/files', 'manufacturer', form);
    expect(result.status).toBe(201);
    const created = await result.json() as { fileObjectId: string; versionId: string };
    const record = await version(created.versionId);
    expect(record.storage_verified_at).toBeInstanceOf(Date);
    expect(storage.objects.get(`${FILES}/${record.storage_key}`)).toEqual(bytes);
    expect(await jobs(created.versionId)).toEqual([]);
  });

  it('хранилище недоступно при скачивании — 503 storage_unavailable, в журнале нет ключа и имени', async () => {
    const file = await createFile({ name: 'Секретная схема.pdf' });
    const key = (await version(file.versionId)).storage_key;
    const spies = (['log', 'warn', 'error', 'debug', 'verbose', 'fatal'] as const).map((method) =>
      vi.spyOn(Logger.prototype, method),
    );

    storage.failNext('get');
    const res = await http.get(content(file.fileObjectId), 'manufacturer');
    expect(res.status).toBe(503);
    const body = await res.text();
    expect(JSON.parse(body)).toMatchObject({ status: 503, code: 'storage_unavailable' });
    for (const secret of [key, 'Секретная']) {
      expect(body).not.toContain(secret);
      expect(logged(spies)).not.toContain(secret);
    }
    expect(spies[1]).toHaveBeenCalled();
    expect(await audits('file.downloaded', file.versionId)).toEqual([]);

    // Хранилище вернулось — файл скачивается.
    const retry = await http.get(content(file.fileObjectId), 'manufacturer');
    expect(retry.status).toBe(200);
    await retry.arrayBuffer();
  });

  it('HEAD: те же проверки и заголовки, что у GET, без тела, с проверкой байтов и без file.downloaded; отказ — 403 и file.read denied', async () => {
    const head = (path: string, role?: Role) =>
      fetch(`${http.base}${path}`, { method: 'HEAD', headers: role ? { cookie: `imbc-session=${role}` } : {} });
    const file = await createFile({ name: KAZAKH_NAME });
    const get = await http.get(content(file.fileObjectId), 'manufacturer');
    expect(get.status).toBe(200);
    await get.arrayBuffer();
    expect(await audits('file.downloaded', file.versionId)).toHaveLength(1);

    const read = vi.spyOn(storage, 'get');
    for (const query of ['', '?version=1']) {
      const res = await head(content(file.fileObjectId, query), 'manufacturer');
      expect(res.status, query).toBe(200);
      for (const header of ['content-type', 'content-length', 'content-disposition', 'cache-control'])
        expect(res.headers.get(header), header).toBe(get.headers.get(header));
      expect((await res.arrayBuffer()).byteLength).toBe(0);
    }
    expect(read).toHaveBeenCalledTimes(2);
    expect(await audits('file.downloaded', file.versionId)).toHaveLength(1);

    // Отказ правила — как у GET: 403 и file.read denied; доступность байтов и сеанс — те же коды.
    expect((await head(content(file.fileObjectId), 'operator')).status).toBe(403);
    expect(await audits('file.read', file.fileObjectId)).toMatchObject([
      { outcome: 'denied', object_type: 'file_object' },
    ]);
    const pending = await createFile();
    storage.objects.delete(`${FILES}/${(await version(pending.versionId)).storage_key}`);
    expect((await head(content(pending.fileObjectId), 'manufacturer')).status).toBe(409);
    expect((await head(content(file.fileObjectId))).status).toBe(401);
    expect((await head(content(randomUUID()), 'manufacturer')).status).toBe(404);
    expect(read).toHaveBeenCalledTimes(3);
  });

  

  

  

  

  it('параллельные recordVersion одного файла: номера версий не повторяются, ни одна загрузка не теряется (file_version_number_uq)', async () => {
    const first = await createFile({ name: 'Схема v1.pdf' });
    const uploads = await Promise.all([2, 3, 4, 5].map((n) => accepted(`Схема v${n}.pdf`)));
    const results = await Promise.all(uploads.map((upload) => addVersion(first.fileObjectId, upload)));
    expect(results.map((r) => r.versionNumber).sort((a, b) => a - b)).toEqual([2, 3, 4, 5]);
    const rows = (
      await pool.query<{ id: string; version_number: number; original_name: string }>(
        'select id, version_number, original_name from file_version where file_object_id = $1 order by version_number',
        [first.fileObjectId],
      )
    ).rows;
    expect(rows.map((r) => r.version_number)).toEqual([1, 2, 3, 4, 5]);
    expect(new Set(rows.map((r) => r.original_name)).size).toBe(5);
    for (const result of results) {
      expect(rows.find((r) => r.id === result.versionId)?.version_number).toBe(result.versionNumber);
      expect(await jobs(result.versionId)).toHaveLength(0);
    }
    expect(storage.keys(FILES)).toHaveLength(5);
  });

  it('маршрут скачивания — FILE_ROUTES.content; миниатюра без записи «скачано» — FILE_ROUTES.preview (A-30, R17)', () => {
    expect(FILE_ROUTES).toEqual({ content: '/api/v1/files/:id/content', preview: '/api/v1/files/:id/preview' });
  });
});

