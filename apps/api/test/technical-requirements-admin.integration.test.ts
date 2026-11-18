import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  preparedTechnicalRequirementsStatement,
  technicalRequirementsAdminDetailSchema,
  technicalRequirementsAdminListSchema,
  technicalRequirementsFileReceiptSchema,
  technicalRequirementsProductSchema,
} from '@imbc/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PgBoss } from 'pg-boss';
import pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import type { Env } from '../src/config/env.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import { applyMigrations } from '../src/database/migrator.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { reconcileLegacyFileStorage } from '../src/modules/files/file-storage-reconciliation.js';
import { FilesController } from '../src/modules/files/files.controller.js';
import { FilesService } from '../src/modules/files/files.service.js';
import { retireLegacyFileQueues } from '../src/modules/files/legacy-file-queues.js';
import {
  TechnicalRequirementsController,
  TechnicalRequirementsUploadGuard,
} from '../src/modules/technical-requirements/technical-requirements.controller.js';
import { TechnicalRequirementsService } from '../src/modules/technical-requirements/technical-requirements.service.js';
import { absentLegacyFixtureProcesses, MissingLegacyFixtureStorage } from './support/absent-file-cutover-fixture.js';
import { openTestPool, resetDatabase } from './support/database.js';
import { startHttp, type HttpStand } from './support/http.js';
import { MemoryObjectStorage } from './support/memory-storage.js';
import { writeNativeArtifact } from './support/native-artifacts.js';
import { nativeContext } from './support/native-cohort.js';

const folder = fileURLToPath(new URL('../drizzle', import.meta.url));
const api = '/api/v1/admin/technical-requirements/products';
const bucket = 'fixture-technical-requirements';
const fixture = (name: string) => readFileSync(new URL('./fixtures/files/' + name, import.meta.url));
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const pdf = fixture('sample.pdf');

describe.skipIf(!process.env.TEST_DATABASE_URL)('ADM-15, active owner and retained pinned documents', () => {
  it('extends 0050 without reset, gates private uploads/references, and retains stable products and exact PDF versions', async () => {
    expect(nativeContext().mode).toBe('current');
    const owner = openTestPool();
    let runtime: pg.Pool | undefined;
    let http: HttpStand | undefined;
    let roleCreated = false;
    const role = 'str_admin_' + randomUUID().replaceAll('-', '');
    const runtimeName = pg.escapeIdentifier(role);
    try {
      await resetDatabase(owner);
      const migrate = (untilTag: string) => applyMigrations(owner, folder, undefined, { untilTag });
      await migrate('0032_file_cutover_prepare');
      const drain = absentLegacyFixtureProcesses(owner);
      await retireLegacyFileQueues(owner, 'pgboss_auth_test', drain);
      await reconcileLegacyFileStorage(owner, new MissingLegacyFixtureStorage(), {
        filesBucket: bucket,
        legacyBucket: 'fixture-old-technical',
        drain,
      });
      await migrate('0050_forecast_filter_options');
      const journal = async () =>
        (
          await owner.query<{ hash: string; created_at: string }>(
            'select hash,created_at from drizzle.__drizzle_migrations order by id',
          )
        ).rows;
      const prefix = await journal();
      expect(prefix).toHaveLength(51);
      const org = (await owner.query<{ id: string }>("select id from organizations where type='imbc'")).rows[0]!.id;
      async function actor(role: 'administrator' | 'director', name: string = role): Promise<AuthUser> {
        const email = name + '@technical-fixture.local';
        const id = (
          await owner.query<{ id: string }>(
            "insert into user_accounts(organization_id,role,state,email) values($1,$2,'active',$3) returning id",
            [org, role, email],
          )
        ).rows[0]!.id;
        return { id, organizationId: org, organizationType: 'imbc', role, email, fullName: null, locale: 'ru' };
      }
      const [admin, director, peer] = await Promise.all([actor('administrator'), actor('director'), actor('administrator', 'peer')]);
      const manufacturer = (
        await owner.query<{ id: string }>(
          "insert into organizations(type,name) values('manufacturer','Synthetic independent company') returning id",
        )
      ).rows[0]!.id;
      async function dictionary(dictionaryCode: string, entryCode: string) {
        await owner.query(
          'insert into dictionary_entry(dictionary_id,code) select id,$2 from dictionary where code=$1 on conflict do nothing',
          [dictionaryCode, entryCode],
        );
        return (
          await owner.query<{ id: string }>(
            'select e.id from dictionary_entry e join dictionary d on d.id=e.dictionary_id where d.code=$1 and e.code=$2 and e.retired_at is null',
            [dictionaryCode, entryCode],
          )
        ).rows[0]!.id;
      }
      const [commodityGroupId, wrongDictionary] = await Promise.all([
        dictionary('commodity_group', 'A'),
        dictionary('unit', 'fixture-str-unit'),
      ]);
      const storage = new MemoryObjectStorage();
      async function registered(
        organizationId: string,
        options: { purpose?: string; type?: string; availability?: 'yes' | 'missing' | 'corrupt' | 'unverified' } = {},
      ) {
        const fileObjectId = (
          await owner.query<{ id: string }>(
            "insert into file_object(organization_id,purpose,data_class) values($1,$2,'f_forecast') returning id",
            [organizationId, options.purpose ?? 'technical_requirements'],
          )
        ).rows[0]!.id;
        const storageKey = randomUUID();
        const fileVersionId = (
          await owner.query<{ id: string }>(
            `insert into file_version(file_object_id,version_number,original_name,byte_size,declared_media_type,
              detected_media_type,checksum,storage_key,storage_verified_at,uploaded_by)
            values($1,1,'Synthetic prior label.pdf',$2,$3,$3,$4,$5,case when $6 then now() end,$7) returning id`,
            [
              fileObjectId,
              pdf.length,
              options.type ?? 'application/pdf',
              hash(pdf),
              storageKey,
              options.availability !== 'unverified',
              admin.id,
            ],
          )
        ).rows[0]!.id;
        if (options.availability !== 'missing') {
          const bytes = Buffer.from(pdf);
          if (options.availability === 'corrupt') bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
          await storage.put(bucket, storageKey, bytes, 'application/pdf');
        }
        return { fileObjectId, fileVersionId, storageKey };
      }
      const existing = await registered(org);
      const legacyId = (
        await owner.query<{ id: string }>(
          "insert into tech_spec_files(name,commodity_group,file_id) values('Synthetic legacy item','A',$1) returning id",
          [existing.fileObjectId],
        )
      ).rows[0]!.id;
      await migrate('0051_technical_requirements');
      const latest = await journal();
      expect(latest).toHaveLength(52);
      expect(latest.slice(0, 51)).toEqual(prefix);
      expect(latest[51]!.hash).toBe(hash(readFileSync(folder + '/0051_technical_requirements.sql')));
      await migrate('0051_technical_requirements');
      expect(await journal()).toEqual(latest);
      expect((await owner.query('select id from tech_spec_files')).rows).toEqual([{ id: legacyId }]);
      expect((await owner.query('select id from technical_requirements_product')).rows).toEqual([]);

      await owner.query(`create role ${runtimeName} nologin`);
      roleCreated = true;
      await applyAppRoleGrants(owner, role);
      runtime = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, options: `-c role=${role}`, max: 7 });
      const db = drizzle(runtime, { schema, casing: 'snake_case' });
      const audit = new AuditService(db);
      const env = { S3_BUCKET_FILES: bucket } as Env;
      const files = new FilesService(db, {} as PgBoss, storage, env, audit);
      const service = new TechnicalRequirementsService(runtime, audit, files, storage, env);
      const reads = vi.spyOn(storage, 'get');
      http = await startHttp({
        controllers: [TechnicalRequirementsController, FilesController],
        providers: [
          { provide: TechnicalRequirementsService, useValue: service },
          { provide: FilesService, useValue: files },
          TechnicalRequirementsUploadGuard,
        ],
        actors: { administrator: admin, director, observer: peer },
      });
      const stand = http;
      async function check(res: Response, status: number, code?: string) {
        expect(res.status).toBe(status);
        expect(res.headers.get('cache-control')).toBe('no-store');
        if (code) expect(await res.json()).toMatchObject({ code });
        return res;
      }
      async function send(path: string, body: unknown, status: number, code?: string) {
        return check(await stand.send('POST', path, 'administrator', body), status, code);
      }
      await check(await stand.get(api), 401, 'unauthenticated');
      await check(await stand.get(api, 'director'), 403, 'forbidden');
      await check(await stand.get(api, 'administrator'), 400, 'validation');
      const reviewer = { expectedAccountId: admin.id, expectedOrganizationId: org };
      const query = new URLSearchParams(reviewer).toString();
      await check(await stand.get(`${api}?${query}`, 'observer'), 409, 'technical_requirements_reviewer_changed');
      const empty = technicalRequirementsAdminListSchema.parse(
        await (await check(await stand.get(`${api}?${query}`, 'administrator'), 200)).json(),
      );
      expect(empty.items).toEqual([]);
      expect(empty.reviewer).toEqual(reviewer);
      const create = { ...reviewer, productLabel: 'Synthetic valve', commodityGroupId };
      await send(
        api,
        { ...create, expectedOrganizationId: manufacturer },
        409,
        'technical_requirements_reviewer_changed',
      );
      await send(api, { ...create, commodityGroupId: wrongDictionary }, 400, 'technical_requirements_invalid');
      const created = technicalRequirementsProductSchema.parse(await (await send(api, create, 201)).json());
      expect(created.files).toEqual([]);
      await send(api, create, 409, 'technical_requirements_product_exists');
      const path = api + '/' + created.id;
      const renamed = technicalRequirementsProductSchema.parse(
        await (
          await send(
            path + '/rename',
            {
              ...reviewer,
              expectedProductLabel: 'Synthetic valve',
              productLabel: 'Synthetic renamed valve',
            },
            200,
          )
        ).json(),
      );
      expect(renamed).toMatchObject({ id: created.id, commodityGroupId, productLabel: 'Synthetic renamed valve' });
      const reviewedProduct = { ...reviewer, expectedProductLabel: renamed.productLabel };
      await send(path + '/retire', { ...reviewedProduct, expectedStrFileId: null }, 400);
      await send(path + '/retire', { ...reviewedProduct, expectedKtreFileId: null }, 400);
      await send(
        path + '/retire',
        {
          ...reviewedProduct,
          expectedProductLabel: 'Synthetic valve',
          expectedStrFileId: null,
          expectedKtreFileId: null,
        },
        409,
        'technical_requirements_changed',
      );

      const form = (current: string | null, bytes = pdf, name = 'Prepared synthetic.pdf') => {
        const body = new FormData();
        for (const [key, value] of Object.entries(reviewer)) body.set(key, value);
        body.set('statement', preparedTechnicalRequirementsStatement);
        body.set('expectedCurrentFileId', current ?? 'none');
        body.set('file', new Blob([new Uint8Array(bytes)]), name);
        return body;
      };
      const str = path + '/files/str';
      const ktre = path + '/files/ktre';
      const originalKeys = storage.keys(bucket).length;
      await check(await stand.upload(str + '/upload', 'director', form(null)), 403, 'forbidden');
      await owner.query("update user_accounts set state='inactive' where id=$1", [admin.id]);
      await check(await stand.upload(str + '/upload', 'administrator', form(null)), 403, 'forbidden');
      await owner.query("update user_accounts set state='active' where id=$1", [admin.id]);
      const policy =
        "update policy_rule set effect=$1 where role='administrator' and data_class='f_forecast' and action='forecast.manage' and condition='none'";
      expect((await owner.query(policy, ['deny'])).rowCount).toBe(1);
      await check(await stand.get(`${path}?${query}`, 'administrator'), 403, 'forbidden');
      await check(await stand.upload(str + '/upload', 'administrator', form(null)), 403, 'forbidden');
      expect((await owner.query(policy, ['allow'])).rowCount).toBe(1);
      await check(
        await stand.upload(str + '/upload', 'administrator', form(null, fixture('sample.png'), 'Prepared.png')),
        415,
        'technical_requirements_pdf_required',
      );
      expect(storage.keys(bucket)).toHaveLength(originalKeys);

      async function reference(
        target: string,
        file: { fileObjectId: string; fileVersionId: string },
        expected: string | null,
        status: number,
        code?: string,
      ) {
        return send(
          target + '/reference',
          {
            ...reviewer,
            expectedCurrentFileId: expected,
            statement: preparedTechnicalRequirementsStatement,
            fileObjectId: file.fileObjectId,
            fileVersionId: file.fileVersionId,
          },
          status,
          code,
        );
      }
      const [foreign, wrongPurpose, notPdf, unverified, missing, corrupt] = await Promise.all([
        registered(manufacturer),
        registered(org, { purpose: 'agar_cdp_report' }),
        registered(org, { type: 'image/png' }),
        registered(org, { availability: 'unverified' }),
        registered(org, { availability: 'missing' }),
        registered(org, { availability: 'corrupt' }),
      ]);
      for (const candidate of [
        foreign,
        wrongPurpose,
        notPdf,
        unverified,
        { ...existing, fileVersionId: foreign.fileVersionId },
      ])
        await reference(str, candidate, null, 409, 'technical_requirements_pdf_unavailable');
      expect(reads).toHaveBeenCalledTimes(0);

      const initial = technicalRequirementsFileReceiptSchema.parse(
        await (await check(await stand.upload(str + '/upload', 'administrator', form(null)), 200)).json(),
      );
      expect(initial).toMatchObject({ productId: created.id, kind: 'str', file: { kind: 'str', removedAt: null } });
      const strOriginal = initial.file!.id;
      const previouslyStaged = technicalRequirementsFileReceiptSchema.parse(
        await (await reference(ktre, existing, null, 200)).json(),
      );
      expect(previouslyStaged.file).toMatchObject({ kind: 'ktre', removedAt: null });
      const ktreOriginal = previouslyStaged.file!.id;
      await reference(str, existing, strOriginal, 409, 'technical_requirements_pdf_already_used');
      for (const candidate of [missing, corrupt])
        await reference(str, candidate, strOriginal, 409, 'technical_requirements_pdf_unavailable');
      expect(reads).toHaveBeenCalledTimes(3);

      const liveRows = async () =>
        (
          await owner.query<{ id: string; file_object_id: string; file_version_id: string; kind: string }>(
            'select id,file_object_id,file_version_id,kind from technical_requirements_file where removed_at is null order by kind',
          )
        ).rows;
      await send(
        path + '/retire',
        { ...reviewedProduct, expectedStrFileId: strOriginal, expectedKtreFileId: null },
        409,
        'technical_requirements_changed',
      );
      expect((await liveRows()).map(({ id }) => id)).toEqual([strOriginal, ktreOriginal]);
      const originalPin = (await liveRows())[0]!;
      const beforeRaceObjects = storage.keys(bucket).length;
      const raced = await Promise.all(
        [1, 2].map(() => stand.upload(str + '/upload', 'administrator', form(strOriginal))),
      );
      expect(raced.map((res) => res.status).sort()).toEqual([200, 409]);
      await check(
        raced.find((res) => res.status === 409)!,
        409,
        'technical_requirements_changed',
      );
      expect(storage.keys(bucket)).toHaveLength(beforeRaceObjects + 1);
      const replacement = technicalRequirementsFileReceiptSchema.parse(
        await raced.find((res) => res.status === 200)!.json(),
      );
      const strCurrent = replacement.file!.id;
      expect(strCurrent).not.toBe(strOriginal);
      const reviewedFiles = { ...reviewedProduct, expectedStrFileId: strCurrent, expectedKtreFileId: ktreOriginal };
      await send(
        path + '/retire',
        { ...reviewedFiles, expectedStrFileId: strOriginal },
        409,
        'technical_requirements_changed',
      );
      expect((await liveRows()).map(({ id }) => id)).toEqual([strCurrent, ktreOriginal]);

      const direct = await check(
        await stand.get('/api/v1/files/' + originalPin.file_object_id + '/content', 'administrator'),
        403,
        'forbidden',
      );
      expect(direct.headers.get('content-disposition')).toBeNull();
      const currentPin = (await liveRows())[0]!;
      await check(
        await stand.get('/api/v1/files/' + currentPin.file_object_id + '/content', 'administrator'),
        403,
        'forbidden',
      );
      await expect(
        runtime.query("update file_object set purpose='agar_cdp_report' where id=$1", [currentPin.file_object_id]),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        runtime.query('update file_object set purge_requested_at=now() where id=$1', [currentPin.file_object_id]),
      ).rejects.toMatchObject({ code: '23514' });
      expect(reads).toHaveBeenCalledTimes(3);
      await check(await stand.get(str + '/download', 'administrator'), 404, 'http_404');

      const wrongSession = await stand.get(`${path}?${query}&size=2`, 'observer');
      await check(wrongSession.clone(), 409, 'technical_requirements_reviewer_changed');
      expect(await wrongSession.text()).not.toMatch(/Synthetic valve|history|uploadedAt/i);
      const page = technicalRequirementsAdminDetailSchema.parse(
        await (await check(await stand.get(`${path}?${query}&size=2`, 'administrator'), 200)).json(),
      );
      expect(page.history).toHaveLength(2);
      expect(page.nextAfter).not.toBeNull();
      const older = technicalRequirementsAdminDetailSchema.parse(
        await (await check(await stand.get(`${path}?${query}&size=2&after=${page.nextAfter}`, 'administrator'), 200)).json(),
      );
      expect(older.history).toMatchObject([{ id: strOriginal, removedAt: expect.any(String) }]);
      await send(ktre + '/remove', { ...reviewer, expectedCurrentFileId: ktreOriginal }, 200);
      await send(path + '/retire', reviewedFiles, 409, 'technical_requirements_changed');
      expect((await liveRows()).map(({ id }) => id)).toEqual([strCurrent]);
      const retired = technicalRequirementsProductSchema.parse(
        await (await send(path + '/retire', { ...reviewedFiles, expectedKtreFileId: null }, 200)).json(),
      );
      expect(retired).toMatchObject({ id: created.id, retiredAt: expect.any(String), files: [] });
      await check(
        await stand.upload(str + '/upload', 'administrator', form(null)),
        404,
        'technical_requirements_product_unavailable',
      );
      expect(await liveRows()).toEqual([]);

      expect(
        (await owner.query('select count(*)::int as n from technical_requirements_file where removed_at is not null'))
          .rows,
      ).toEqual([{ n: 3 }]);
      expect(
        (await owner.query('select file_version_id from technical_requirements_file where id=$1', [strOriginal])).rows,
      ).toEqual([{ file_version_id: originalPin.file_version_id }]);
      await expect(
        owner.query('delete from technical_requirements_file where id=$1', [strOriginal]),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        owner.query('delete from technical_requirements_product where id=$1', [created.id]),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(runtime.query('select * from technical_requirements_file')).rejects.toMatchObject({ code: '42501' });
      await expect(
        runtime.query("update technical_requirements_product set product_label='Other'"),
      ).rejects.toMatchObject({ code: '42501' });
      expect(
        (await runtime.query('select file_has_references($1) as referenced', [originalPin.file_object_id])).rows,
      ).toEqual([{ referenced: true }]);
      expect(
        (await runtime.query('select file_has_references($1) as referenced', [missing.fileObjectId])).rows,
      ).toEqual([{ referenced: false }]);
      expect(
        (
          await owner.query(
            "select action,count(*)::int as n from audit_entries where action in ('technical_requirements.file_replaced','technical_requirements.product_retired') group by action order by action",
          )
        ).rows,
      ).toEqual([
        { action: 'technical_requirements.file_replaced', n: 1 },
        { action: 'technical_requirements.product_retired', n: 1 },
      ]);
      writeNativeArtifact(
        'technical-requirements-adm15-mounted.json',
        JSON.stringify(
          {
            migrationsBefore: 51,
            migrationsAfter: 52,
            unchangedPrefix: true,
            oldSyntheticTechSpecRetained: true,
            safePdfReferenceAndAtomicReplacement: true,
            staleRetirementPreservesNewAndReplacedSlots: true,
            rollbackKeepsOldDocument: true,
            ownerSpecificUploadAndNoRawDownload: true,
            liveAfterRetirement: 0,
            retainedDocumentPins: 3,
            activeAdministratorAndCurrentClassF: true,
            storageMode: 'synthetic private memory double',
          },
          null,
          2,
        ),
      );
    } finally {
      await http?.close();
      await runtime?.end();
      if (roleCreated) await owner.query(`drop owned by ${runtimeName}; drop role ${runtimeName}`);
      await owner.end();
    }
  }, 120_000);
});
