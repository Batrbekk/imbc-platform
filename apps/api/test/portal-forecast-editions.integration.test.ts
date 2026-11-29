import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { startHttp, type HttpStand } from './support/http.js';
import { startRequirementsRenderer } from './support/requirements-renderer.js';
import { MemoryObjectStorage } from './support/memory-storage.js';
import { FilesService } from '../src/modules/files/files.service.js';
import { PortalForecastService } from '../src/modules/forecast/portal-forecast.service.js';
import {
  ForecastPdfUploadGuard,
  PortalForecastAdminController,
  PortalForecastDocumentsController,
} from '../src/modules/forecast/portal-forecast.controller.js';
import { TechnicalRequirementsViewerService } from '../src/modules/technical-requirements/technical-requirements-viewer.service.js';
import type { AuthContext } from '../src/modules/auth/auth.types.js';
import type { SessionService } from '../src/modules/auth/session.service.js';
import type { Env } from '../src/config/env.js';

import ExcelJS from 'exceljs';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect, it } from 'vitest';
import { forecastPublicationStatement, forecastPreparationStatement } from '@imbc/contracts';
import { openTestPool, resetDatabase, migrateThrough } from './support/database.js';
import { AuditService } from '../src/common/audit.service.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { ForecastIntakeService } from '../src/modules/forecast/forecast-intake.service.js';
import { ForecastPublicationService } from '../src/modules/forecast/forecast-publication.service.js';
it('ADM-12–14/FC-06: upgrade preserves an actual published workbook; real XLSX→scope→PDF→release→restore, serialization, and no general file read', async () => {
  const owner = openTestPool(),
    name = 'fcdocs_' + randomUUID().replaceAll('-', '');
  let runtime: pg.Pool | undefined;
  let http: HttpStand | undefined;
  let renderer: Awaited<ReturnType<typeof startRequirementsRenderer>> | undefined;
  try {
    await resetDatabase(owner);
    await migrateThrough(owner, '0089_sme_agar_decision');
    const org = (await owner.query("select id from organizations where type='imbc'")).rows[0].id;
    async function account(role: 'administrator' | 'expert' | 'director') {
      const email = role + '@forecast-docs.local';
      return {
        id: (
          await owner.query(
            "insert into user_accounts(organization_id,role,state,email) values($1,$2,'active',$3) returning id",
            [org, role, email],
          )
        ).rows[0].id,
        organizationId: org,
        organizationType: 'imbc',
        role,
        email,
        locale: 'en',
        fullName: null,
      } satisfies AuthUser;
    }
    const admin = await account('administrator'),
      sme = await account('expert');
    async function dic(type: string, code: string, parent: string | null = null) {
      return (
        await owner.query(
          'insert into dictionary_entry(dictionary_id,code,parent_entry_id) select id,$2,$3 from dictionary where code=$1 returning id',
          [type, code, parent],
        )
      ).rows[0].id as string;
    }
    const c = await dic('forecast_commodity', 'QAFC'),
      sub = await dic('forecast_subcommodity', 'QASUB', c),
      unit = await dic('unit', 'FC_EACH');
    await owner.query(
      "insert into dictionary_entry_translation(dictionary_entry_id,language,name) values ($1,'en','QA Commodity')",
      [c],
    );
    await owner.query(
      "insert into dictionary_entry(dictionary_id,code) select id,'0848199999' from dictionary where code='tn_ved' on conflict do nothing",
    );
    const aliases = {
      commodities: [{ source: 'Commodity', dictionaryEntryId: c }],
      subcommodities: [{ source: 'Sub', dictionaryEntryId: sub, parentCommodityId: c }],
      units: [{ source: 'Each', dictionaryEntryId: unit }],
      kpved: [],
    };
    await owner.query('create role ' + name + ' nologin');
    await applyAppRoleGrants(owner, name);
    runtime = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, options: '-c role=' + name, max: 5 });
    const run = runtime,
      db = drizzle(run, { schema, casing: 'snake_case' }),
      audit = new AuditService(db),
      intake = new ForecastIntakeService(run, audit),
      ed = new ForecastPublicationService(run, audit);
    async function stage(marker: string) {
      const book = new ExcelJS.Workbook(),
        sh = book.addWorksheet('consolidated');
      sh.addRow([
        'id',
        'KPVED_code',
        'KPVED_name',
        'TNVED_code',
        'FPAL Code',
        'Commodity name',
        'sub_commodity_name',
        'Full Description',
        'Unit of Measure',
        'Total Estimated until 2031',
      ]);
      sh.addRow(['source-' + marker, null, null, '08481', null, 'Commodity', 'Sub', 'QA ' + marker, 'Each', 1]);
      const bytes = Buffer.from(await book.xlsx.writeBuffer()),
        input = { horizonEndYear: 2031, approvedAliases: aliases };
      const review = await intake.reviewPreparation(admin, bytes, input),
        approval = await intake.approvePreparation(admin, bytes, {
          ...input,
          reviewedSourceSha256: review.sourceSha256,
          reviewedReferenceSha256: review.referenceSha256,
          statement: forecastPreparationStatement,
        });
      return (await intake.stage(admin, bytes, { ...input, preparationApprovalId: approval.approvalId })).versionId;
    }
    const old = await stage('legacy'),
      pre = await ed.preview(admin, old);
    await ed.publish(admin, old, {
      operationKey: randomUUID(),
      expectedCurrentVersionId: null,
      reviewedScopeSha256: pre.scopeSha256,
      statement: forecastPublicationStatement,
    });
    await migrateThrough(owner, '0090_portal_forecast_editions');
    await applyAppRoleGrants(owner, name);
    const q = async (sql: string, params: unknown[] = []) => (await run.query(sql, params)).rows[0]?.v;
    const history = () => q('select portal_forecast_history($1,$2,0) v', [admin.id, org]);
    expect((await history()).current).toMatchObject({
      id: old,
      versionId: old,
      title: null,
      rowCount: 1,
      documents: 0,
    });
    const orig = await q('select portal_forecast_admin_desk($1,$2,$3,$4) v', [admin.id, org, old, 'en']);
    expect(orig.items[0]).toMatchObject({ available: false, document: null });
    await expect(q('select * from portal_forecast_release')).rejects.toMatchObject({ code: '42501' });
    async function file(who: string, verified: boolean, purpose = 'forecast_commodity_pdf') {
      const obj = (
        await owner.query(
          "insert into file_object(organization_id,purpose,data_class) values($1,$2,'f_forecast') returning id",
          [org, purpose],
        )
      ).rows[0].id;
      return (
        await owner.query(
          `insert into file_version(file_object_id,version_number,original_name,byte_size,declared_media_type,detected_media_type,checksum,storage_key,storage_verified_at,uploaded_by) values($1,1,'qa.pdf',150,'application/pdf','application/pdf',$2,$3,case when $4 then now() end,$5) returning id`,
          [obj, 'a'.repeat(64), 'staged/' + randomUUID(), verified, who],
        )
      ).rows[0].id as string;
    }
    const save = (v: string, rev: number = 0) =>
      q('select portal_forecast_save($1,$2,$3,$4,$5,$6,null) v', [
        admin.id,
        org,
        v,
        rev,
        'Edition ' + v.slice(0, 8),
        'Synthetic',
      ]);
    const bind = (v: string, f: string, revision = 1) =>
      q('select portal_forecast_bind($1,$2,$3,$4,$5,$6,null) v', [admin.id, org, v, c, f, revision]);
    const pub = async (v: string, revision: number, current: string) => {
      const p = await ed.preview(admin, v);
      return q('select portal_forecast_publish($1,$2,$3,$4,$5,$6,$7,$8,$9,null) v', [
        admin.id,
        org,
        v,
        randomUUID(),
        p.expectedCurrentVersionId,
        p.scopeSha256,
        forecastPublicationStatement,
        revision,
        current,
      ]);
    };
    const first = await stage('first');
    await save(first);
    await expect(pub(first, 1, old)).rejects.toMatchObject({ code: 'PFD01' });
    await expect(bind(first, await file(sme.id, true))).rejects.toMatchObject({ code: 'PFD01' });
    await expect(bind(first, await file(admin.id, false))).rejects.toMatchObject({ code: 'PFD01' });
    await expect(bind(first, await file(admin.id, true, 'technical_requirements'))).rejects.toMatchObject({
      code: 'PFD01',
    });
    // Real multipart BFF and private registration. The object adapter and Unix renderer are synthetic;
    // role policy, workbook, object/version, SHA, data-class pin and final handoff locks are PostgreSQL.
    const pdf = await readFile(new URL('./fixtures/files/sample.pdf', import.meta.url));
    let rendered = 0,
      revoked = false;
    renderer = await startRequirementsRenderer((_path, bytes) => {
      expect(bytes.equals(pdf)).toBe(true);
      rendered++;
    });
    const env = { S3_BUCKET_FILES: 'qa-private', TECHNICAL_REQUIREMENTS_RENDERER_SOCKET: renderer.socket } as Env,
      store = new MemoryObjectStorage();
    const files = new FilesService(db, null as never, store, env, audit),
      srv = new PortalForecastService(db, run, files),
      viewer = new TechnicalRequirementsViewerService(null as never, db, store, env);
    const resolve = async (k: string | undefined): Promise<AuthContext | null> => {
      const user = k === 'admin-fixture' ? admin : k === 'sme-fixture' ? sme : null;
      return user ? { user, sessionId: user.id, mfaPassed: true, responsibilityAccepted: true } : null;
    };
    const sessions: Pick<SessionService, 'resolve' | 'withCurrentSession'> = {
      resolve,
      async withCurrentSession(token, _before, use) {
        const current = await resolve(token);
        return current ? db.transaction((t) => use(current, t, () => !revoked)) : null;
      },
    };
    http = await startHttp({
      controllers: [PortalForecastAdminController, PortalForecastDocumentsController],
      providers: [
        { provide: PortalForecastService, useValue: srv },
        { provide: TechnicalRequirementsViewerService, useValue: viewer },
        ForecastPdfUploadGuard,
      ],
      sessions,
    });
    const hb = (a: AuthUser) => ({
      origin: 'https://imbc.example.kz',
      cookie: 'imbc-session=' + (a.id === admin.id ? 'admin-fixture' : 'sme-fixture'),
      'x-imbc-forecast-account': a.id,
      'x-imbc-forecast-organization': org,
    });
    const base = http.base + '/api/v1/';
    expect((await fetch(base + 'admin/forecast/editions', { headers: hb(sme) })).status).toBe(403);
    expect(
      (await fetch(base + 'admin/forecast/editions', { headers: { ...hb(admin), 'x-imbc-forecast-account': sme.id } }))
        .status,
    ).toBe(409);
    const form = new FormData();
    form.set('file', new Blob([Uint8Array.from(pdf)], { type: 'application/pdf' }), 'qa-reference.pdf');
    const url = base + 'admin/forecast/editions/' + first + '/commodities/' + c + '/pdf';
    const uploaded = await fetch(url, {
      method: 'POST',
      headers: { ...hb(admin), 'x-imbc-forecast-revision': '1' },
      body: form,
    });
    expect(uploaded.status, await uploaded.clone().text()).toBe(200);
    expect(await uploaded.json()).toMatchObject({
      versionId: first,
      revision: 2,
      items: [{ available: true, document: { name: 'qa-reference.pdf' } }],
    });
    expect(
      (await fetch(url, { method: 'POST', headers: { ...hb(admin), 'x-imbc-forecast-revision': '1' }, body: form }))
        .status,
    ).toBe(409);

    // Upgrade a real, privately registered draft in place. The cleanup role may ask if an
    // object is retained, but has no direct access to draft or file IDs for enumeration.
    const draftObject = (await owner.query('select file_object_id id from portal_forecast_document where version_id=$1 and commodity_id=$2', [first,c])).rows[0].id;
    const orphanVersion = await file(admin.id,true);
    const orphanObject = (await owner.query('select file_object_id id from file_version where id=$1',[orphanVersion])).rows[0].id;
    await migrateThrough(owner, '0093_forecast_file_reference_check');
    await applyAppRoleGrants(owner, name);
    expect(await q('select public.file_has_references($1) v',[draftObject])).toBe(true);
    expect(await q('select public.file_has_references($1) v',[orphanObject])).toBe(false);
    await expect(q('select file_object_id from public.portal_forecast_document')).rejects.toMatchObject({code:'42501'});
    await expect(q('select version_id from public.portal_forecast_document')).rejects.toMatchObject({code:'42501'});
    await expect(pub(first, 1, old)).rejects.toMatchObject({ code: 'PFD02' });
    await pub(first, 2, old);
    expect(await q('select public.file_has_references($1) v', [draftObject])).toBe(true);
    const r1 = (await history()).current;
    const page = (actor: AuthUser, path: string) =>
      fetch(base + path, {
        method: 'POST',
        headers: { ...hb(actor), 'content-type': 'application/json' },
        body: JSON.stringify({ expectedAccountId: actor.id, expectedOrganizationId: org, page: 1, zoom: 'fit' }),
      });
    const visible = await fetch(base + 'forecast/commodity-documents', { headers: hb(sme) });
    expect(visible.status).toBe(200);
    expect(JSON.stringify(await visible.json())).not.toMatch(/fileVersionId|storageKey|checksum/);
    const path = 'forecast/commodity-documents/' + r1.id + '/' + c + '/page';
    const png = await page(sme, path);
    expect(png.status, await png.clone().text()).toBe(200);
    expect(png.headers.get('content-type')).toBe('image/png');
    expect(png.headers.get('cache-control')).toContain('no-store');
    expect(png.headers.get('x-imbc-page-count')).toBe('3');
    const bytes = Buffer.from(await png.arrayBuffer());
    expect(bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    expect(bytes.includes(pdf)).toBe(false);
    const staffPage = await page(admin, 'admin/forecast/editions/' + first + '/commodities/' + c + '/page');
    expect(staffPage.status, await staffPage.clone().text()).toBe(200);
    expect(staffPage.headers.get('content-type')).toBe('image/png');
    await staffPage.arrayBuffer();
    revoked = true;
    const lost = await page(sme, path);
    expect(lost.status).toBe(409);
    expect(lost.headers.get('content-type')).not.toBe('image/png');
    revoked = false;
    expect(rendered).toBe(3);

    expect(r1).toMatchObject({ versionId: first, previousId: old, documents: 1 });
    await expect(save(first, 2)).rejects.toMatchObject({ code: 'PFP01' });
    const doc = () => q("select portal_forecast_documents('expert',$1,$2,'en',$3,null) v", [sme.id, org, r1.id]);
    expect(await doc()).toEqual({
      status: 'ok',
      releaseId: r1.id,
      versionId: first,
      items: [{ label: 'QA Commodity', commodityId: c, available: true }],
    });
    const second = await stage('second');
    await save(second);
    await bind(second, await file(admin.id, true));
    await pub(second, 2, r1.id);
    const r2 = (await history()).current;
    await expect(doc()).rejects.toMatchObject({ code: 'PFP05' });
    const restore = (actor: string, op: string, current: string, source = r1.id) =>
      q('select portal_forecast_restore($1,$2,$3,$4,$5,$6,null) v', [
        actor,
        org,
        source,
        current,
        op,
        'Reviewed restoration',
      ]);
    await expect(restore(sme.id, randomUUID(), r2.id)).rejects.toMatchObject({ code: '42501' });
    await expect(restore(admin.id, randomUUID(), r2.id, old)).rejects.toMatchObject({ code: 'PFD01' });
    const attempts = [randomUUID(), randomUUID()];
    const settled = await Promise.allSettled(attempts.map((k) => restore(admin.id, k, r2.id)));
    expect(settled.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(settled.filter((x) => x.status === 'rejected').map((x) => x.reason.code)).toEqual(['PFP05']);
    const r3 = (await history()).current;
    expect(r3).toMatchObject({ versionId: first, previousId: r2.id, restoredFrom: r1.id, documents: 1 });
    expect(r3.id).not.toEqual(r1.id);
    expect(await restore(admin.id, attempts[settled.findIndex((x) => x.status === 'fulfilled')]!, r2.id)).toEqual(
      r3.id,
    );
    expect((await history()).total).toBe(4);
    expect((await owner.query('select id from forecast_version where is_current')).rows.map((x) => x.id)).toEqual([
      first,
    ]);
    expect(
      (await owner.query("select count(*)::int n from audit_entries where action='forecast.restored'")).rows[0].n,
    ).toBe(1);
  } finally {
    await http?.close();
    await renderer?.close();
    await runtime?.end();
    await owner.query('drop owned by ' + name).catch(() => {});
    await owner.query('drop role if exists ' + name);
    await owner.end();
  }
}, 120_000);
