import { catalogFilterSchema } from '@imbc/contracts';
import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { Redis } from 'ioredis';
import { drizzle } from 'drizzle-orm/node-postgres';
import { buffer } from 'node:stream/consumers';
import { AuditService } from '../src/common/audit.service.js';
import type { Env } from '../src/config/env.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { PortalExportWorkspaceService } from '../src/modules/catalog/portal-export-workspace.service.js';
import { ExportSubscriptionDownloadService } from '../src/modules/catalog/export-subscription-download.service.js';
import { CatalogDeliveryService } from '../src/modules/catalog/catalog-delivery.service.js';
import { CatalogService } from '../src/modules/catalog/catalog.service.js';
import { ExportSubscriptionsService } from '../src/modules/catalog/export-subscriptions.service.js';
import { assertSavedSelectionAllowed } from '../src/modules/catalog/catalog-overview.js';
import { auditDiff } from '../src/modules/audit/director-audit-projection.js';
import type { Database } from '../src/database/database.module.js';
import { MemoryObjectStorage } from './support/memory-storage.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';

describe.skipIf(!process.env.TEST_DATABASE_URL)('OP-06 personal subscriptions and unified history', () => {
  let pool: pg.Pool, actor: string, colleague: string, org: string;
  beforeAll(async () => {
    pool = openTestPool('portal-export-workspace');
    await resetDatabase(pool);
    await migrateThrough(pool);
    org = (
      await pool.query("insert into organizations(type,name) values('operator','Synthetic export owner') returning id")
    ).rows[0].id;
    [actor, colleague] = (
      await pool.query(
        "insert into user_accounts(organization_id,role,state,email) values($1,'operator','active','a@op06.local'),($1,'operator','active','b@op06.local') returning id",
        [org],
      )
    ).rows.map((r) => r.id);
  }, 120000);
  afterAll(async () => {
    await pool?.end();
  });
  it('edits only the owned subscription at its known version and preserves legacy independent matching', async () => {
    const created = (
      await pool.query(
        "select export_subscription_create($1,$2,$3,'Original', '{\"sort\":\"name\"}'::jsonb,'csv','weekly',$1,$2) result",
        [actor, org, randomUUID()],
      )
    ).rows[0].result.item;
    const id = created.id,
      key = randomUUID();
    const edit = (as: string, op: string, version: number) =>
      pool.query(
        'select portal_export_edit($1,$2,$1,$2,$3,$4,$5,\'Updated\',\'{"sort":"name","tnved":"0012"}\',\'xlsx\',\'monthly\') result',
        [as, org, id, op, version],
      );
    expect((await edit(actor, key, 1)).rows[0].result).toMatchObject({
      id,
      name: 'Updated',
      version: 2,
      groupAndType: 'independent',
      filters: { tnved: '0012' },
    });
    expect((await edit(actor, key, 1)).rows[0].result.version).toBe(2);
    await expect(edit(actor, randomUUID(), 1)).rejects.toMatchObject({ code: 'PES01' });
    await expect(edit(colleague, randomUUID(), 2)).rejects.toMatchObject({ code: 'PES02' });
    // P1-08 (0116): the previous signature records the same operation without an address and with its settings.
    const legacy = (
      await pool.query("select ip,diff from audit_entries where object_id=$1 and diff->>'change'='edited'", [id])
    ).rows;
    expect(legacy).toEqual([
      {
        ip: null,
        diff: {
          change: 'edited',
          version: 2,
          before: { format: 'csv', period: 'weekly' },
          after: { format: 'xlsx', period: 'monthly' },
          nameChanged: true,
          filtersChanged: true,
        },
      },
    ]);
  });
  it('P1-08: the edit through the service records the request address and the applicable before/after (AUD-01)', async () => {
    const created = (
      await pool.query(
        "select export_subscription_create($1,$2,$3,'Address check', '{\"sort\":\"name\"}'::jsonb,'csv','weekly',$1,$2) result",
        [actor, org, randomUUID()],
      )
    ).rows[0].result.item;
    const db = drizzle(pool, { schema }) as never;
    const service = new PortalExportWorkspaceService(db, new AuditService(db), {} as never, {} as never, {} as never);
    const user = { id: actor, organizationId: org, role: 'operator', organizationType: 'operator' } as AuthUser;
    await service.edit(
      user,
      created.id,
      {
        expectedAccountId: actor,
        expectedOrganizationId: org,
        operationId: randomUUID(),
        expectedVersion: 1,
        name: 'Address check',
        filters: { sort: 'name' },
        format: 'csv',
        period: 'monthly',
      },
      '203.0.113.7',
    );
    expect(
      (await pool.query("select host(ip) ip,diff from audit_entries where object_id=$1 and diff->>'change'='edited'", [created.id]))
        .rows,
    ).toEqual([
      {
        ip: '203.0.113.7',
        diff: {
          change: 'edited',
          version: 2,
          before: { format: 'csv', period: 'weekly' },
          after: { format: 'csv', period: 'monthly' },
          nameChanged: false,
          // The canonical schema may add default selection keys; the value itself never enters the journal.
          filtersChanged: expect.any(Boolean),
        },
      },
    ]);
  });
  it('P1-08: one subscription id — create, edit, pause, resume and delete each record their operation; the deletion keeps the previous state (AUD-01, AUD-03)', async () => {
    const created = (
      await pool.query(
        "select export_subscription_create($1,$2,$3,'Lifecycle check', '{\"sort\":\"name\"}'::jsonb,'csv','weekly',$1,$2) result",
        [actor, org, randomUUID()],
      )
    ).rows[0].result.item;
    await pool.query(
      "insert into audit_entries(user_id,organization_id,action,object_type,object_id,outcome,ip,diff) values($1,$2,'subscriptions.manage','export_subscription',$3,'ok','203.0.113.9',$4)",
      [actor, org, created.id, JSON.stringify({ change: 'created', format: 'csv', period: 'weekly' })],
    );
    const db = drizzle(pool, { schema }) as never, audit = new AuditService(db);
    const portal = new PortalExportWorkspaceService(db, audit, {} as never, {} as never, {} as never);
    const manage = new ExportSubscriptionsService(db, audit);
    const user = { id: actor, organizationId: org, role: 'operator', organizationType: 'operator' } as AuthUser;
    const identity = { expectedAccountId: actor, expectedOrganizationId: org };
    await portal.edit(user, created.id, { ...identity, operationId: randomUUID(), expectedVersion: 1, name: 'Lifecycle check',
      filters: { sort: 'name' }, format: 'xlsx', period: 'weekly' }, '203.0.113.9');
    await manage.change(user, created.id, { ...identity, state: 'paused' }, '203.0.113.9');
    await manage.change(user, created.id, { ...identity, state: 'active' }, '203.0.113.9');
    await manage.delete(user, created.id, identity, '203.0.113.9');
    const rows = (await pool.query(
      "select host(ip) ip,diff from audit_entries where object_id=$1 and action='subscriptions.manage' order by at,id", [created.id])).rows;
    expect(rows.map((r) => [r.ip, r.diff.change])).toEqual([
      ['203.0.113.9', 'created'], ['203.0.113.9', 'edited'], ['203.0.113.9', 'paused'], ['203.0.113.9', 'active'], ['203.0.113.9', 'deleted'],
    ]);
    // The deletion records the state it removed; nothing remains after it.
    expect(rows[4].diff).toEqual({ change: 'deleted', before: { state: 'active', format: 'xlsx', period: 'weekly' } });
    expect(auditDiff('export_subscription.deleted', rows[4].diff)).toEqual({
      before: { state: 'active', format: 'xlsx', period: 'weekly' }, after: null,
    });
    expect(auditDiff('export_subscription.paused', rows[2].diff)).toEqual({ before: { state: 'active' }, after: { state: 'paused' } });
    expect(auditDiff('export_subscription.resumed', rows[3].diff)).toEqual({ before: { state: 'paused' }, after: { state: 'active' } });
    expect(auditDiff('export_subscription.updated', rows[1].diff)).toMatchObject({
      before: { format: 'csv', period: 'weekly' }, after: { format: 'xlsx', period: 'weekly', version: 2 },
    });
  });
  it('ABAY-OP-03b: personal subscription can save and reread the actual ungrouped criterion',async()=>{
    const name='ABAY ungrouped '+randomUUID(), selection={group:['none'],sort:'name'};
    await pool.query("select export_subscription_create($1,$2,$3,$4,$5::jsonb,'csv','weekly',$1,$2)",
      [actor,org,randomUUID(),name,JSON.stringify(selection)]);
    const {data}=(await pool.query("select portal_export_workspace($1,$2,$1,$2,$3::jsonb) as data",
      [actor,org,JSON.stringify({q:name,lang:'ru'})])).rows[0];
    expect(data.items).toHaveLength(1);expect(data.items[0].filters).toEqual(selection);
  });
  it('renders and searches translated selection labels without changing the stored codes',async()=>{
    const code='QA-'+randomUUID().slice(0,8),region=(await pool.query("insert into dictionary_entry(dictionary_id,code) select id,$1 from dictionary where code='region' returning id",[code])).rows[0].id;
    await pool.query("insert into dictionary_entry_translation(dictionary_entry_id,language,name) values($1,'ru','Испытательный регион'),($1,'en','Synthetic test region')",[region]);
    const filters={region:[code],updateStatus:['outdated'],sort:'name'};
    await pool.query("select export_subscription_create($1,$2,$3,'Neutral title',$4::jsonb,'csv','weekly',$1,$2)",[actor,org,randomUUID(),JSON.stringify(filters)]);
    const read=async(q:string,lang:string)=> (await pool.query("select portal_export_workspace($1,$2,$1,$2,$3::jsonb) as data",[actor,org,JSON.stringify({q,lang})])).rows[0].data;
    const ru=await read('Испытательный регион','ru');
    expect(ru.total).toBe(1);expect(ru.items[0].filters.region).toEqual([code]);expect(ru.items[0].filterLabels.region[code]).toBe('Испытательный регион');
    expect((await read('Требует обновления','ru')).total).toBe(1);
    const en=await read('Synthetic test region','en');expect(en.items[0].filterLabels.region[code]).toBe('Synthetic test region');
    await pool.query("select portal_export_allocate($1,$2,$1,$2,$3,'Neutral export','csv',$4::jsonb)",[actor,org,randomUUID(),JSON.stringify(filters)]);
    const history=(await pool.query("select portal_export_history($1,$2,$1,$2,$3::jsonb) as data",[actor,org,JSON.stringify({q:'Испытательный регион',lang:'ru'})])).rows[0].data;
    expect(history.items[0].filterLabels.region[code]).toBe('Испытательный регион');
  });
  it('P1-07: a subscription saves and reproduces the catalogue search with Tier 3, AGAR and Adata; staff filters stay out', async () => {
    const db = drizzle(pool, { schema, casing: 'snake_case' }),
      audit = new AuditService(db),
      storage = new MemoryObjectStorage();
    const env = { S3_BUCKET_FILES: 'op06-private' } as Env;
    const catalog = new CatalogDeliveryService(db, audit, new CatalogService(db, {} as Redis, audit), storage, env);
    const workspace = new PortalExportWorkspaceService(db, audit, catalog, storage, env);
    const manage = new ExportSubscriptionsService(db, audit);
    const me: AuthUser = { id: actor, organizationId: org, organizationType: 'operator', role: 'operator', email: 'a@op06.local', fullName: null, locale: 'en' };
    const ctx = { expectedAccountId: actor, expectedOrganizationId: org };
    // The catalogue's «Tier 3» sends both keys (company Tier 3 or a current Tier 3 product), as the search does.
    // OP-06: keep the exact same predicate in its established wire and scheduled-job format.
    const search = { tier: ['tier_3'], productTier3: true, agarYear: 2026, agarStatus: 'in_implementation', adata: 'yes', eondiris: 'yes', sort: 'name' };
    const created = await manage.create(me, { ...ctx, operationId: randomUUID(), groupAndType: 'same-product', name: 'Full catalogue search', format: 'csv', period: 'weekly', filters: search }, null);
    const {eondiris: _yes, ...baseSelection} = search;
    expect(created.filters).toEqual({...baseSelection, unifiedRegister:true});
    const listed = async () => (await workspace.list(me, { ...ctx, q: 'Full catalogue search' }, null)).items.find((x) => x.id === created.id)!;
    expect((await listed()).filters).toEqual({...baseSelection, unifiedRegister:true});
    const prepare = vi.spyOn(catalog, 'prepareExport');
    expect(await workspace.preview(me, created.id, { ...ctx, filters: search }, null)).toMatchObject({ contractVersion: 2 });
    expect(prepare.mock.calls.at(-1)?.[2]).toMatchObject({ productTier3: true, tier: ['tier_3'], agarYear: 2026, adata: 'yes', unifiedRegister: true });
    prepare.mockRestore();
    const changed = { ...search, adata: 'no', eondiris: 'no', agarStatus: 'ceased' };
    const edited = await workspace.edit(me, created.id, { ...ctx, operationId: randomUUID(), expectedVersion: 1, name: 'Full catalogue search', format: 'csv', period: 'weekly', filters: changed }, null);
    const {eondiris: _no,...editedSelection}=changed;
    expect(edited).toMatchObject({version:2,filters:{...editedSelection,unifiedRegister:false}});
    expect((await listed()).filters).toEqual({...editedSelection,unifiedRegister:false});
    // An old and a new client share one list; the previous strict subscription reader understands BOTH rows.
    const operationId=randomUUID(), common={...ctx,groupAndType:'same-product',format:'csv',period:'weekly'};
    const oldFilter={unifiedRegister:true,sort:'name'},newFilter={eondiris:'no',sort:'name'};
    const original=await manage.create(me,{...common,operationId:randomUUID(),name:'Compatibility pair old',filters:oldFilter},null);
    const newer=await manage.create(me,{...common,operationId,name:'Compatibility pair new',filters:newFilter},null);
    const replay=await manage.create(me,{...common,operationId,name:'Compatibility pair new',filters:{unifiedRegister:false,sort:'name'}},null);
    expect(replay.id).toBe(newer.id);
    const pair=await workspace.list(me,{...ctx,q:'Compatibility pair'},null);
    expect(pair.total).toBe(2);
    expect(pair.items.find(r=>r.id===original.id)?.filters).toEqual(oldFilter);
    expect(pair.items.find(r=>r.id===newer.id)?.filters).toEqual({unifiedRegister:false,sort:'name'});
    const stored=(await pool.query('select filters from export_subscriptions where id=$1',[newer.id])).rows[0].filters;
    expect(stored).toEqual({sort:'name',unifiedRegister:false});
    // PostgreSQL keeps its own allowlist: staff-only filters and unknown keys are still refused below the contract.
    for (const extra of [{ register: 'unpublished' }, { profileStatus: ['draft'] }, { tier3: true }])
      await expect(pool.query("select export_subscription_create($1,$2,$3,'Refused',$4::jsonb,'csv','weekly',$1,$2)",
        [actor, org, randomUUID(), JSON.stringify({ sort: 'name', ...extra })])).rejects.toMatchObject({ code: '22023' });
    // The same authority as the catalogue: a role without Tier 3 products cannot save Tier 3 or AGAR; Adata stays open.
    const check = (role: AuthUser['role'], filters: Record<string, unknown>) =>
      db.transaction((tx) => assertSavedSelectionAllowed(tx as unknown as Database, role, { sort: 'name', ...filters }));
    await expect(check('observer', { productTier3: true })).rejects.toMatchObject({ status: 403 });
    await expect(check('observer', { agarYear: 2026 })).rejects.toMatchObject({ status: 403 });
    await expect(check('observer', { adata: 'yes' })).resolves.toBeUndefined();
    await expect(check('operator', search)).resolves.toBeUndefined();
    // A one-off export from the workspace accepts the same selection, Adata included.
    const onceInput={...ctx,operationId:randomUUID(),name:'Once with Adata',format:'csv'};
    const once=await workspace.generate(me,{...onceInput,filters:{adata:'no',eondiris:'no'}},null);
    expect(once.filters).toEqual({adata:'no',unifiedRegister:false,sort:'name'});
    expect((await workspace.generate(me,{...onceInput,filters:{adata:'no',unifiedRegister:false}},null)).id).toBe(once.id);
    expect((await workspace.history(me,{...ctx,q:'Once with Adata'},null)).items.find(r=>r.id===once.id)?.filters).toEqual(once.filters);
  });
  it('keeps active one-off receipts personal and never publishes a file for a failed job', async () => {
    const key = randomUUID();
    const allocate = () =>
      pool.query("select portal_export_allocate($1,$2,$1,$2,$3,'On demand','csv','{\"sort\":\"name\"}') result", [
        actor,
        org,
        key,
      ]);
    const job = (await allocate()).rows[0].result;
    expect(job).toMatchObject({ claimed: true });
    expect((await allocate()).rows[0].result.claimed).toBe(false);
    await pool.query('select portal_export_fail($1,$2,$3)', [actor, org, job.id]);
    const history = (who: string) => pool.query("select portal_export_history($1,$2,$1,$2,'{}') result", [who, org]);
    expect((await history(actor)).rows[0].result.items).toContainEqual(
      expect.objectContaining({ id: job.id, name: 'On demand', state: 'failed', fileId: null }),
    );
    expect((await history(colleague)).rows[0].result.items).toEqual([]);
  });
  it('publishes a verified one-off file once, serves only its owner and expires the same snapshot at 2160 hours', async () => {
    const db = drizzle(pool, { schema, casing: 'snake_case' }),
      audit = new AuditService(db),
      storage = new MemoryObjectStorage();
    const env = { S3_BUCKET_FILES: 'op06-private' } as Env;
    const catalog = new CatalogDeliveryService(db, audit, new CatalogService(db, {} as Redis, audit), storage, env);
    const workspace = new PortalExportWorkspaceService(db, audit, catalog, storage, env);
    const downloads = new ExportSubscriptionDownloadService(db, storage, env, audit);
    const as = (id: string): AuthUser => ({
      id,
      organizationId: org,
      organizationType: 'operator',
      role: 'operator',
      email: 'system@export.local',
      fullName: null,
      locale: 'en',
    });
    const ctx = { expectedAccountId: actor, expectedOrganizationId: org },
      input = {
        ...ctx,
        operationId: randomUUID(),
        name: 'Empty selection',
        format: 'csv',
        filters: { q: 'no matching synthetic company' },
      };
    const sub = (
      await pool.query(
        "select export_subscription_create($1,$2,$3,'Legacy preview', '{\"sort\":\"name\"}'::jsonb,'csv','weekly',$1,$2) result",
        [actor, org, randomUUID()],
      )
    ).rows[0].result.item;
    const prepare = vi.spyOn(catalog, 'prepareExport');
    const previewInput = { ...ctx, filters: { q: 'synthetic preview' } };
    expect(await workspace.preview(as(actor), sub.id, previewInput, null)).toMatchObject({
      rowCount: 0,
      profileCount: 0,
      contractVersion: 2,
    });
    expect(prepare.mock.calls.at(-1)?.[4]).toBe('independent');
    prepare.mockClear();
    await expect(
      workspace.preview(as(colleague), sub.id, { ...previewInput, expectedAccountId: colleague }, null),
    ).rejects.toMatchObject({ code: 'subscription_not_available' });
    expect(prepare).not.toHaveBeenCalled();
    prepare.mockRestore();
    const receipt = await workspace.generate(as(actor), input, null);
    expect(receipt).toMatchObject({ state: 'ready', source: 'once', rowCount: 0 });
    expect(receipt.fileId).toBeTruthy();
    const again = await workspace.generate(as(actor), input, null);
    expect(again.fileId).toBe(receipt.fileId);
    expect(storage.objects.size).toBe(1);
    await expect(workspace.generate(as(actor), { ...input, name: 'Another request' }, null)).rejects.toMatchObject({
      code: 'subscription_operation_conflict',
    });
    await expect(downloads.open(as(colleague), receipt.fileId!, null, false)).rejects.toMatchObject({
      code: 'subscription_not_available',
    });
    const content = await downloads.open(as(actor), receipt.fileId!, null, false);
    const csv = await buffer(content.stream!);
    expect(csv.subarray(0, 3)).toEqual(Buffer.from([239, 187, 191]));
    expect(csv.toString('utf8')).toContain('"bin";"company_name_en"');
    const version = await pool.query(
      'select v.checksum from export_files f join file_version v on v.id=f.file_version_id where f.id=$1',
      [receipt.fileId],
    );
    expect(version.rows[0].checksum).toBe(createHash('sha256').update(csv).digest('hex'));
    await pool.query(
      "update export_files set created_at=now()-interval '89 days',expires_at=now()+interval '1 day' where id=$1",
      [receipt.fileId],
    );
    expect((await workspace.history(as(actor), ctx, null)).items.find((x) => x.id === receipt.id)?.state).toBe('ready');
    await pool.query("update export_files set created_at=now()-interval '90 days',expires_at=now() where id=$1", [
      receipt.fileId,
    ]);
    expect((await workspace.history(as(actor), ctx, null)).items.find((x) => x.id === receipt.id)).toBeUndefined();
    await expect(downloads.open(as(actor), receipt.fileId!, null, true)).rejects.toMatchObject({
      code: 'subscription_not_available',
    });
    const expired = await pool.query('select * from export_subscription_expired_remove_claim($1) key', [
      receipt.fileId,
    ]);
    expect(storage.keys(env.S3_BUCKET_FILES)).toContain(expired.rows[0].key);
  });
  it('QA-15 lists consumed catalogue streams exactly once for their owner and omits aborted downloads and receipts over 90 days', async () => {
    const db=drizzle(pool,{schema,casing:'snake_case'}), audit=new AuditService(db), storage=new MemoryObjectStorage();
    const env={S3_BUCKET_FILES:'op06-private'} as Env;
    const catalog=new CatalogDeliveryService(db,audit,new CatalogService(db,{} as Redis,audit),storage,env);
    const workspace=new PortalExportWorkspaceService(db,audit,catalog,storage,env);
    const as=(id:string):AuthUser=>({id,organizationId:org,organizationType:'operator',role:'operator',email:'download@history.local',locale:'ru',fullName:null});
    const filters=catalogFilterSchema.parse({q:'QA15 synthetic',page:2,pageSize:50});
    const history=(owner:string)=>workspace.history(as(owner),{expectedAccountId:owner,expectedOrganizationId:org,lang:'ru',state:'delivered'},null);
    const aborted=await catalog.export(as(actor),filters,'csv');aborted.stream.destroy();await expect(aborted.settled).rejects.toBeTruthy();
    for(const fmt of ['csv','xlsx'] as const){
      const outputFilters=fmt==='csv'?catalogFilterSchema.parse({...filters,unifiedRegister:true,eondiris:'no'}):filters;
      const out=await catalog.export(as(actor),outputFilters,fmt,undefined,'ru');
      const bytes=[];for await(const piece of out.stream)bytes.push(Buffer.from(piece));
      expect(Buffer.concat(bytes).length).toBeGreaterThan(0);await out.settled;
    }
    const first=await history(actor),second=await history(actor);expect(first.items).toHaveLength(2);
    expect(second.items).toEqual(first.items);expect(first.items.map(x=>x.format).sort()).toEqual(['csv','xlsx']);
    for(const row of first.items){expect(row).toMatchObject({source:'once',state:'delivered',name:'Выгрузка каталога',fileId:null,expiresAt:null,rowCount:0,filters:{q:'QA15 synthetic'}});expect(row.filters).not.toHaveProperty('page');}
    expect((await history(colleague)).items).toEqual([]);
    // Use a historical success event to exercise the window without editing the append-only audit journal.
    await pool.query(`insert into audit_entries(at,user_id,organization_id,action,object_type,outcome,diff)
      select now()-interval '2161 hours',user_id,organization_id,action,object_type,outcome,diff from audit_entries where id=$1`,[first.items[0]!.id]);
    expect((await history(actor)).items).toEqual(first.items);
  });
});
