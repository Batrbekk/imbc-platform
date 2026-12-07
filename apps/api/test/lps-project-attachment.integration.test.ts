import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { lpsEntryReadSchema, type Role } from '@imbc/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type { PgBoss } from 'pg-boss';
import { expect, it } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import type { Env } from '../src/config/env.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import * as schema from '../src/database/schema/index.js';
import { FilesController } from '../src/modules/files/files.controller.js';
import { FilesService } from '../src/modules/files/files.service.js';
import { LpsAttachmentController } from '../src/modules/lps/lps-attachment.controller.js';
import { LpsController } from '../src/modules/lps/lps.controller.js';
import { LpsOperatorController } from '../src/modules/lps/lps-operator.controller.js';
import { LpsOperatorService } from '../src/modules/lps/lps-operator.service.js';
import { LpsObserverProjectsController } from '../src/modules/lps/lps-role-projects.controller.js';
import { LpsObserverProjectsService } from '../src/modules/lps/lps-observer-projects.service.js';
import { LpsService } from '../src/modules/lps/lps.service.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { seedFileActors } from './support/file-actors.js';
import { startHttp, type HttpStand } from './support/http.js';
import { MemoryObjectStorage } from './support/memory-storage.js';

// Exact allowed keys of 9abe3772's strict GET /entries/:id DTO. New fields must not pass this reader.
const oldEntry = lpsEntryReadSchema
  .pick({
    id: true,
    company: true,
    sourceType: true,
    scopeDescription: true,
    status: true,
    potential: true,
    manufacturerProfileId: true,
    plannedLaunch: true,
    comment: true,
    investmentUsd: true,
    newJobs: true,
    lastUpdatedOn: true,
    commodityTypes: true,
    commodityGroups: true,
    locations: true,
    contacts: true,
    createdAt: true,
    createdBy: true,
    updatedAt: true,
    updatedBy: true,
  })
  .strict();

it.skipIf(!process.env.TEST_DATABASE_URL)(
  'LPS-03/P0-01: file and project commit atomically; only authorised IMBC staff read the current version',
  async () => {
    const owner = openTestPool(),
      role = 'lps_document_' + randomUUID().replaceAll('-', '');
    let runtime: pg.Pool | undefined,
      http: HttpStand | undefined,
      createdRole = false;
    try {
      await resetDatabase(owner);
      await migrateThrough(owner);
      const org = (
        await owner.query("insert into organizations(type,name) values('manufacturer','Document fixture') returning id")
      ).rows[0]!.id;
      const actors = await seedFileActors(owner, org),
        storage = new MemoryObjectStorage();
      const ref = async (dictionary: string, code: string) => {
        await owner.query(
          `insert into dictionary_entry(dictionary_id,code) select id,$2 from dictionary where code=$1 on conflict do nothing`,
          [dictionary, code],
        );
        return (
          await owner.query(
            'select e.id from dictionary_entry e join dictionary d on d.id=e.dictionary_id where d.code=$1 and e.code=$2',
            [dictionary, code],
          )
        ).rows[0]!.id;
      };
      const statusId = await ref('lps_status', 'planning');
      await ref('programme', 'LPS');
      await owner.query('create role ' + pg.escapeIdentifier(role) + ' nologin');
      createdRole = true;
      await applyAppRoleGrants(owner, role);
      runtime = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, options: '-c role=' + role });
      const db = drizzle(runtime, { schema, casing: 'snake_case' }),
        audit = new AuditService(db);
      const files = new FilesService(db, {} as PgBoss, storage, { S3_BUCKET_FILES: 'private-qa' } as Env, audit);
      http = await startHttp({
        controllers: [
          LpsAttachmentController,
          LpsController,
          FilesController,
          LpsOperatorController,
          LpsObserverProjectsController,
        ],
        actors,
        providers: [
          { provide: LpsOperatorService, useValue: new LpsOperatorService(runtime, audit) },
          { provide: LpsObserverProjectsService, useValue: new LpsObserverProjectsService(runtime, audit) },
          { provide: FilesService, useValue: files },
          { provide: LpsService, useValue: new LpsService(runtime, audit) },
        ],
      });
      const pdf = await readFile(new URL('./fixtures/files/sample.pdf', import.meta.url));
      const xlsx = await readFile(new URL('./fixtures/files/sample.xlsx', import.meta.url));
      const endpoint = '/api/v1/lps/entries',
        initial = { outsideCompanyName: 'Private project company', scopeDescription: 'private project', statusId };
      const submit = async (
        r: Role,
        entry: Record<string, unknown>,
        id: string | null = null,
        expectedVersionId: string | null = null,
        file = { name: 'project.pdf', bytes: pdf },
        override?: string,
      ) => {
        const form = new FormData();
        form.set(
          'input',
          JSON.stringify({
            entry,
            expectedVersionId,
            expectedAccountId: override ?? actors[r].id,
            expectedOrganizationId: actors[r].organizationId,
          }),
        );
        form.set('file', new Blob([new Uint8Array(file.bytes)]), file.name);
        return fetch(http!.base + endpoint + (id ? '/' + id : '') + '/with-attachment', {
          method: id ? 'PUT' : 'POST',
          headers: { origin: 'https://imbc.example.kz', cookie: 'imbc-session=' + r },
          body: form,
        });
      };
      const countCompanies = async () =>
        Number(
          (await owner.query('select count(*) n from lps_company where name=$1', [initial.outsideCompanyName])).rows[0]!
            .n,
        );
      for (const role of ['director', 'operator', 'observer', 'manufacturer'] as const)
        expect((await submit(role, initial)).status).toBe(403);
      expect((await submit('expert', initial, null, null, { name: 'bad.xlsx', bytes: pdf })).status).toBe(415);
      expect((await submit('expert', initial, null, null, undefined, actors.administrator.id)).status).toBe(409);
      expect((await submit('expert', { ...initial, statusId: randomUUID() })).status).toBe(400);
      expect(await countCompanies()).toBe(0);
      expect(storage.objects.size).toBe(0);
      const created = await submit('expert', initial);
      expect(created.status).toBe(201);
      const original = lpsEntryReadSchema.parse(await created.json()),
        first = original.attachment!;
      const url = (n: number) => '/api/v1/files/' + first.fileObjectId + '/content?version=' + n;
      const path = endpoint + '/' + original.id;
      const old = await http.get(path + '?locale=en', 'administrator');
      expect(old.status).toBe(200);
      const oldBody = await old.json();
      expect(oldEntry.parse(oldBody).id).toBe(original.id);
      expect(Object.hasOwn(oldBody, 'attachment')).toBe(false);
      const check = await http.get(path + '?locale=en&includeAttachment=1', 'administrator');
      expect(lpsEntryReadSchema.parse(await check.json()).attachment).toEqual(first);
      for (const role of ['director', 'administrator', 'expert'] as const) {
        const bytes = await http.get(url(1), role);
        expect(bytes.status).toBe(200);
        expect(Buffer.from(await bytes.arrayBuffer()).equals(pdf)).toBe(true);
      }
      for (const role of ['operator', 'observer', 'manufacturer'] as const) {
        expect((await http.get(url(1), role)).status).toBe(403);
        const denied = await http.get(path + '?includeAttachment=1', role);
        expect(denied.status).toBe(403);
        expect(await denied.text()).not.toContain(first.name);
      }
      for (const audience of ['operator', 'observer'] as const) {
        const projected = await http.get('/api/v1/lps/' + audience + '/projects/' + original.id, audience);
        expect(projected.status).toBe(200);
        const json = await projected.text();
        expect(json).not.toContain(first.name);
        expect(json).not.toContain(first.fileObjectId);
        expect(json).not.toContain(first.fileVersionId);
      }
      const empty = await http.send('POST', endpoint, 'expert', {
        companyId: original.company.id,
        scopeDescription: 'No uploaded file',
        statusId,
      });
      expect(empty.status).toBe(201);
      const emptyPath = endpoint + '/' + lpsEntryReadSchema.parse(await empty.json()).id;
      const oldEmpty = await (await http.get(emptyPath, 'administrator')).json();
      expect(oldEntry.parse(oldEmpty).id).toBeTruthy();
      expect(Object.hasOwn(oldEmpty, 'attachment')).toBe(false);
      expect(await (await http.get(emptyPath + '?includeAttachment=1', 'administrator')).json()).toHaveProperty(
        'attachment',
        null,
      );
      const replacement = { companyId: original.company.id, scopeDescription: 'updated', statusId },
        file = { name: 'project.xlsx', bytes: xlsx };
      const writes = await Promise.all([
        submit('administrator', replacement, original.id, first.fileVersionId, file),
        submit('expert', replacement, original.id, first.fileVersionId, file),
      ]);
      expect(writes.map((r) => r.status).sort()).toEqual([200, 409]);
      const current = lpsEntryReadSchema.parse(await writes.find((r) => r.ok)!.json()).attachment!;
      expect(current).toMatchObject({ fileObjectId: first.fileObjectId, versionNumber: 2, name: file.name });
      expect(storage.objects.size).toBe(2);
      expect(await countCompanies()).toBe(1);
      // A reader of the new version cannot tell if an older version exists.
      expect((await http.get(url(1), 'expert')).status).toBe(404);
      const latest = await http.get(url(2), 'director');
      expect(latest.status).toBe(200);
      expect(Buffer.from(await latest.arrayBuffer()).equals(xlsx)).toBe(true);
      expect((await http.send('DELETE', endpoint + '/' + original.id, 'administrator')).status).toBe(204);
      expect((await http.get(url(2), 'director')).status).toBe(403);
    } finally {
      await http?.close();
      await runtime?.end();
      if (createdRole)
        await owner.query('drop owned by ' + pg.escapeIdentifier(role) + ';drop role ' + pg.escapeIdentifier(role));
      await owner.end();
    }
  },
  120000,
);
