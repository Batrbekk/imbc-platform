import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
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
    await bind(first, await file(admin.id, true));
    await expect(pub(first, 1, old)).rejects.toMatchObject({ code: 'PFD02' });
    await pub(first, 2, old);
    const r1 = (await history()).current;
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
    await runtime?.end();
    await owner.query('drop owned by ' + name).catch(() => {});
    await owner.query('drop role if exists ' + name);
    await owner.end();
  }
}, 120_000);
