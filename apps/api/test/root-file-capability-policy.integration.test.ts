import { nativeContext } from './support/native-cohort.js';
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { Readable, PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import { ProblemDetailsFilter } from '../src/common/problem.js';
import { applyMigrations } from '../src/database/migrator.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthContext, AuthUser } from '../src/modules/auth/auth.types.js';
import type { Env } from '../src/config/env.js';
import { FilesService } from '../src/modules/files/files.service.js';
import { FilesController } from '../src/modules/files/files.controller.js';
import { OrgChartSampleController } from '../src/modules/files/org-chart-sample.controller.js';
import { OrgChartSampleService } from '../src/modules/files/org-chart-sample.service.js';
import {
  FileReadBudget,
  FileReadCapacity,
  StoredContentCorrupt,
  verifyStoredContent,
} from '../src/modules/files/file-content.js';
import { ObjectStorageError, type ObjectStorage } from '../src/modules/files/object-storage.js';
import { ProfileUploadController, ProfileUploadGuard } from '../src/modules/profiles/profile-upload.controller.js';
import { ProfileUploadService } from '../src/modules/profiles/profile-upload.service.js';
import { ProfileSectionsController } from '../src/modules/profiles/profile-sections.controller.js';
import { ProfileSectionsService } from '../src/modules/profiles/profile-sections.service.js';
import { PersonnelHandler } from '../src/modules/profiles/personnel.handler.js';
import { defineSectionHandler } from '../src/modules/profiles/section-handler.js';
import { captureRevisionFileVersions } from '../src/modules/files/revision-file-snapshot.js';
import { UPLOAD_SLOTS, UploadSlots } from '../src/modules/files/upload-slots.js';
import { withQueueTransaction } from '../src/database/transaction.js';
import { openTestPool, resetDatabase } from './support/database.js';

const folder = fileURLToPath(new URL('../drizzle', import.meta.url));
const bytes = Buffer.from('%PDF-1.7\n1 0 obj<<>>endobj\n%%EOF\n');
const checksum = createHash('sha256').update(bytes).digest('hex');
const expected = { byteSize: bytes.length, checksum };
class Storage implements ObjectStorage {
  data = new Map<string, Buffer>();
  onStall?: () => void;
  reads = 0;
  removes = 0;
  mode = 'normal';
  active = new Set<Readable>();
  async put(bucket: string, key: string, body: Buffer) {
    this.data.set(bucket + '/' + key, Buffer.from(body));
  }
  async get(bucket: string, key: string) {
    this.reads++;
    if (this.mode === 'missing') throw new ObjectStorageError('get', 'NoSuchKey');
    if (this.mode === 'unavailable') throw new ObjectStorageError('get', 'TimeoutError');
    const original = this.data.get(bucket + '/' + key);
    if (!original) throw new ObjectStorageError('get', 'NoSuchKey');
    if (this.mode === 'body-error') {
      return Readable.from(
        (async function* () {
          yield original.subarray(0, 5);
          throw new ObjectStorageError('get', 'SocketError');
        })(),
      );
    }
    if (this.mode === 'stall') {
      const stream = new PassThrough();
      this.active.add(stream);
      stream.once('close', () => this.active.delete(stream));
      this.onStall?.();
      return stream;
    }
    const body =
      this.mode === 'trailing'
        ? Buffer.concat([original, Buffer.from('x')])
        : this.mode === 'truncate'
          ? original.subarray(0, -1)
          : this.mode === 'corrupt'
            ? Buffer.alloc(original.length, 120)
            : original;
    return Readable.from([body]);
  }
  async copy(from: string, key: string, to: string) {
    const body = this.data.get(from + '/' + key);
    if (!body) throw new ObjectStorageError('copy', 'NoSuchKey');
    await this.put(to, key, body);
  }
  async remove(bucket: string, key: string) {
    this.removes++;
    this.data.delete(bucket + '/' + key);
  }
}

// Actual controller + real business services + restricted PG. Synthetic session boundary only.
describe.skipIf(!process.env.TEST_DATABASE_URL)(
  '073fe16 verified private content/registration actual PG + HTTP',
  () => {
    let pool: pg.Pool,
      restricted: pg.Pool,
      db: Database,
      audit: AuditService,
      files: FilesService,
      sample: OrgChartSampleService;
    let app: INestApplication, base: string, actor: AuthUser, auth: AuthContext, storage: Storage, role: string;
    beforeAll(() => {
      if (new URL(process.env.TEST_DATABASE_URL!).port !== String(nativeContext().port)) throw new Error('Verified disposable native database required');
      pool = openTestPool();
    });
    beforeEach(async () => {
      await resetDatabase(pool);
      await applyMigrations(pool, folder);
      const org = (await pool.query("select id from organizations where type='imbc'")).rows[0].id;
      const id = (
        await pool.query(
          "insert into user_accounts(organization_id,email,role,state,full_name)values($1,'cutover-admin@example.invalid','administrator','active','Cutover Admin')returning id",
          [org],
        )
      ).rows[0].id;
      actor = {
        id,
        email: 'cutover-admin@example.invalid',
        fullName: 'Cutover Admin',
        role: 'administrator',
        organizationId: org,
        organizationType: 'imbc',
        locale: 'en',
      };
      auth = { sessionId: randomUUID(), user: actor, mfaPassed: true, responsibilityAccepted: true };
      role = 'imbc_cutover_' + randomUUID().replaceAll('-', '');
      const password = randomUUID();
      await pool.query(`create role ${pg.escapeIdentifier(role)} login password ${pg.escapeLiteral(password)}`);
      await applyAppRoleGrants(pool, role);
      const dsn = new URL(process.env.TEST_DATABASE_URL!);
      dsn.username = role;
      dsn.password = password;
      restricted = new pg.Pool({ connectionString: dsn.href, max: 8 });
      db = drizzle(restricted, { schema, casing: 'snake_case' }) as Database;
      audit = new AuditService(db);
      storage = new Storage();
      files = new FilesService(
        db,
        {
          send: () => {
            throw new Error('Removed file queue must never be used');
          },
        } as never,
        storage,
        { S3_BUCKET_FILES: 'files' } as Env,
        audit,
      );
      sample = new OrgChartSampleService(db, restricted, files, audit);
      @Module({
        controllers: [FilesController, ProfileUploadController, ProfileSectionsController, OrgChartSampleController],
        providers: [
          { provide: FilesService, useValue: files },
          { provide: OrgChartSampleService, useValue: sample },
          { provide: ProfileUploadService, useValue: new ProfileUploadService(restricted, files, audit) },
          ProfileUploadGuard,
          { provide: UPLOAD_SLOTS, useValue: new UploadSlots({ process: 4, account: 2 }) },
          {
            provide: ProfileSectionsService,
            useValue: new ProfileSectionsService(restricted, audit, [defineSectionHandler(new PersonnelHandler())]),
          },
        ],
      })
      class TestModule {}
      app = await NestFactory.create(TestModule, { logger: false });
      app.setGlobalPrefix('api');
      app.useGlobalFilters(new ProblemDetailsFilter());
      app.use((req: { auth?: AuthContext }, _res: unknown, next: () => void) => {
        req.auth = auth;
        next();
      });
      await app.listen(0, '127.0.0.1');
      base = await app.getUrl();
    });
    afterAll(async () => {
      await pool?.end();
    });
    // After each closes the actual server/pool before the next schema reset.
    const cleanup = async () => {
      await app?.close();
      await restricted?.end();
      if (role) {
        await pool.query(`drop owned by ${pg.escapeIdentifier(role)}`);
        await pool.query(`drop role ${pg.escapeIdentifier(role)}`);
      }
    };
    const upload = () =>
      sample.upload(
        actor,
        {
          bytes,
          checksum,
          originalName: 'Құрылым.pdf',
          declaredMediaType: 'application/pdf',
          mediaType: 'application/pdf',
        },
        null,
      );
    const response = async (id: string, method = 'GET') => fetch(base + '/api/v1/files/' + id + '/content', { method });

    it('Astra upload capability follows current read policy even when edit remains authorized', async () => {
      try {
        const org = (
          await pool.query(
            "insert into organizations(name,type,bin)values('Policy fixture','manufacturer','271000004545')returning id",
          )
        ).rows[0].id;
        const id = (
          await pool.query(
            "insert into user_accounts(organization_id,email,role,state)values($1,'policy@example.invalid','manufacturer','active')returning id",
            [org],
          )
        ).rows[0].id;
        await pool.query('insert into manufacturer_profile(organization_id)values($1)', [org]);
        auth.user = {
          id,
          email: 'policy@example.invalid',
          fullName: null,
          organizationId: org,
          organizationType: 'manufacturer',
          role: 'manufacturer',
          locale: 'en',
        };
        await pool.query("update policy_rule set effect='deny' where role='manufacturer' and action='profile.read'");
        const b = readFileSync(new URL('./fixtures/files/sample.pdf', import.meta.url)),
          form = new FormData();
        form.append('file', new Blob([b], { type: 'application/pdf' }), 'policy.pdf');
        const uploaded = await fetch(base + '/api/v1/profiles/own/sections/personnel/files/organisation_chart', {
          method: 'POST',
          body: form,
        });
        expect(uploaded.status).toBe(201);
        const receipt = (await uploaded.json()) as { upload: { fileId: string; canDownload: boolean } };
        expect((await response(receipt.upload.fileId)).status).toBe(403);
        expect(storage.reads).toBe(0);
        expect(
          receipt.upload.canDownload,
          'an available stored own upload is not downloadable when current read policy denies it',
        ).toBe(false);
      } finally {
        await cleanup();
      }
    });
    it('MAN36 completed own unbound upload remains immediately downloadable with the normal current read policy', async () => {
      try {
        const org = (
          await pool.query(
            "insert into organizations(name,type,bin)values('Policy fixture','manufacturer','271000004545')returning id",
          )
        ).rows[0].id;
        const id = (
          await pool.query(
            "insert into user_accounts(organization_id,email,role,state)values($1,'policy@example.invalid','manufacturer','active')returning id",
            [org],
          )
        ).rows[0].id;
        await pool.query('insert into manufacturer_profile(organization_id)values($1)', [org]);
        auth.user = {
          id,
          email: 'policy@example.invalid',
          fullName: null,
          organizationId: org,
          organizationType: 'manufacturer',
          role: 'manufacturer',
          locale: 'en',
        };
        const b = readFileSync(new URL('./fixtures/files/sample.pdf', import.meta.url)),
          form = new FormData();
        form.append('file', new Blob([b], { type: 'application/pdf' }), 'policy.pdf');
        const uploaded = await fetch(base + '/api/v1/profiles/own/sections/personnel/files/organisation_chart', {
          method: 'POST',
          body: form,
        });
        expect(uploaded.status).toBe(201);
        const receipt = (await uploaded.json()) as { upload: { fileId: string; canDownload: boolean } };
        const content = await response(receipt.upload.fileId);
        expect(content.status).toBe(200);
        expect(Buffer.from(await content.arrayBuffer())).toEqual(b);
        expect(storage.reads).toBe(1);
        expect(receipt.upload.canDownload).toBe(true);
      } finally {
        await cleanup();
      }
    });
  },
);
