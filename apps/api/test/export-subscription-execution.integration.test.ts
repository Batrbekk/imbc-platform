// OPR-15–17, DATA-09–13, NOT-09/35 on actual PostgreSQL and loopback Mailpit.
import 'reflect-metadata';
import { catalogFilterSchema } from '@imbc/contracts';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { drizzle } from 'drizzle-orm/node-postgres';
import nodemailer from 'nodemailer';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import type { Env } from '../src/config/env.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import { applyMigrations } from '../src/database/migrator.js';
import * as schema from '../src/database/schema/index.js';
import { MailService } from '../src/mail/mail.service.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { CatalogDeliveryService } from '../src/modules/catalog/catalog-delivery.service.js';
import { CatalogExportWorkLimit } from '../src/modules/catalog/catalog-export-facts.js';
import { catalogSnapshot } from '../src/modules/catalog/catalog-reader.js';
import { CatalogService } from '../src/modules/catalog/catalog.service.js';
import { ExportSubscriptionDownloadsController } from '../src/modules/catalog/export-subscription-download.controller.js';
import { ExportSubscriptionDownloadService } from '../src/modules/catalog/export-subscription-download.service.js';
import { ExportSubscriptionExecutionService, subscriptionDownloadPath } from '../src/modules/catalog/export-subscription-execution.service.js';
import { ExportSubscriptionsService } from '../src/modules/catalog/export-subscriptions.service.js';
import { reconcileLegacyFileStorage } from '../src/modules/files/file-storage-reconciliation.js';
import { retireLegacyFileQueues } from '../src/modules/files/legacy-file-queues.js';
import { ObjectStorageError, type ObjectStorage } from '../src/modules/files/object-storage.js';
import { absentLegacyFixtureProcesses, MissingLegacyFixtureStorage } from './support/absent-file-cutover-fixture.js';
import { openTestPool, resetDatabase } from './support/database.js';
import { startHttp, type HttpStand } from './support/http.js';
import { writeNativeArtifact } from './support/native-artifacts.js';
import { assertNativeMailpit } from './support/native-cohort.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

const migrations = fileURLToPath(new URL('../drizzle', import.meta.url));
const freshPrefix = '0053_technical_requirements_manufacturer';
const newMigration = '0054_export_subscription_execution';
const expected = (account: AuthUser) => ({ expectedAccountId: account.id, expectedOrganizationId: account.organizationId });

class LocalGeneratedStorage implements ObjectStorage {
  readonly data = new Map<string, Buffer>();
  gets = 0;
  puts = 0;
  failPut = false;
  failRemove = false;
  async put(_bucket: string, id: string, body: Buffer): Promise<void> {
    this.puts++;
    this.data.set(id, Buffer.from(body));
    if (this.failPut) throw new ObjectStorageError('put', 'TimeoutError');
  }
  async get(_bucket: string, id: string): Promise<Readable> {
    this.gets++;
    const bytes = this.data.get(id);
    if (!bytes) throw new ObjectStorageError('get', 'NoSuchKey');
    return Readable.from([bytes]);
  }
  async copy(): Promise<void> { throw new Error('No copies in this fixture'); }
  async remove(_bucket: string, id: string): Promise<void> {
    if (this.failRemove) throw new ObjectStorageError('remove', 'TimeoutError');
    this.data.delete(id);
  }
}

describe.skipIf(!process.env.TEST_DATABASE_URL)('owned subscription execution and mail', () => {
  it('generates an exact catalog file once, delivers only to the current owner, and erases expired bytes', async () => {
    const owner = openTestPool();
    const role = 'subscription_delivery_' + randomUUID().replaceAll('-', '');
    const roleSql = pg.escapeIdentifier(role);
    let runtime: pg.Pool | undefined;
    let http: HttpStand | undefined;
    let created = false;
    let transport: ReturnType<typeof nodemailer.createTransport> | undefined;
    let workflow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>> | undefined;
    try {
      await resetDatabase(owner);
      const apply = (untilTag: string) => applyMigrations(owner, migrations, undefined, { untilTag });
      await apply('0032_file_cutover_prepare');
      const drain = absentLegacyFixtureProcesses(owner);
      await retireLegacyFileQueues(owner, 'pgboss_auth_test', drain);
      await reconcileLegacyFileStorage(owner, new MissingLegacyFixtureStorage(), {
        filesBucket: 'subscription-execution-fixture-files', legacyBucket: 'subscription-execution-fixture-legacy', drain,
      });
      await apply(freshPrefix);
      const history = () => owner.query<{ hash: string }>('select hash from drizzle.__drizzle_migrations order by id');
      const prefix = (await history()).rows;
      await apply(newMigration);
      expect((await history()).rows).toEqual([...prefix, {
        hash: createHash('sha256').update(await readFile(`${migrations}/${newMigration}.sql`)).digest('hex'),
      }]);
      workflow = await createVerifiedFixtureWorkflow(owner);
      const product = await seedSubmissionProfile(owner);
      await workflow.verify(product);
      await workflow.green(product);
      const operatorOrg = (await owner.query<{ id: string }>(
        "insert into organizations(type,name) values('operator','Synthetic execution operator') returning id",
      )).rows[0]!.id;
      async function account(label: string): Promise<AuthUser> {
        const email = `${label}@subscription-execution.local`;
        const row = await owner.query<{ id: string }>(
          "insert into user_accounts(organization_id,role,state,email,locale) values($1,'operator','active',$2,'en') returning id",
          [operatorOrg, email],
        );
        return { id: row.rows[0]!.id, organizationId: operatorOrg, organizationType: 'operator', role: 'operator', email, locale: 'en', fullName: null };
      }
      const subscriber = await account('subscriber');
      const colleague = await account('colleague');
      // OPR-04: migrate an actual old saved search; its operation key and rule survive the additive migration.
      const legacyOperation=randomUUID();
      const preMigration=(await owner.query(`select export_subscription_create($1,$2,$3,'Pre-migration CSV','{}','csv','daily',$1,$2) created`,
        [subscriber.id,operatorOrg,legacyOperation])).rows[0]!.created.item.id;
      await apply('0064_subscription_product_match');
      expect((await owner.query('select group_and_type from export_subscriptions where id=$1',[preMigration])).rows)
        .toEqual([{group_and_type:'independent'}]);
      const password = randomUUID();
      await owner.query(`create role ${roleSql} login password ${pg.escapeLiteral(password)}`);
      created = true;
      await applyAppRoleGrants(owner, role);
      const url = new URL(process.env.TEST_DATABASE_URL!);
      url.username = role;
      url.password = password;
      runtime = new pg.Pool({ connectionString: url.href, max: 6 });
      const db = drizzle(runtime, { schema, casing: 'snake_case' });
      const storage = new LocalGeneratedStorage();
      const audit = new AuditService(db);
      const smtp = assertNativeMailpit(process.env.SURVEY_NOTICE_TEST_SMTP_URL, 'smtp');
      const preview = assertNativeMailpit(process.env.SURVEY_NOTICE_TEST_MAILPIT_URL, 'http');
      const env = { MAIL_FROM: 'imbc@subscription-execution.local', PUBLIC_URL: 'http://imbc-subscription.local',
        S3_BUCKET_FILES: 'subscription-execution-fixture-files', SMTP_URL: smtp } as Env;
      transport = nodemailer.createTransport(smtp);
      const mail = new MailService(transport, env, db);
      const catalog = new CatalogDeliveryService(db, audit, new CatalogService(db, {} as never, audit), storage, env);
      const worker = new ExportSubscriptionExecutionService(db, audit, catalog, storage, env, mail);
      const manage = new ExportSubscriptionsService(db, audit);
      const download = new ExportSubscriptionDownloadService(db, storage, env, audit);
      http = await startHttp({ controllers: [ExportSubscriptionDownloadsController],
        providers: [{ provide: ExportSubscriptionDownloadService, useValue: download }],
        actors: { operator: subscriber }, actorsBySession: { 'operator-colleague': colleague } });
      const due = async (format: 'csv' | 'xlsx', name: string, actor = subscriber, filters: { group?: string[]; type?: string[] } = {}, groupAndType?: 'same-product'|'independent', operationId=randomUUID()) => {
        const item = await manage.create(actor, {
          ...expected(actor), operationId, name, format, period: 'daily', filters, ...(groupAndType?{groupAndType}:{}),
        }, null);
        await owner.query(`with t as (select clock_timestamp()-interval '10 seconds' as slot)
          update export_subscriptions set next_due_at=t.slot,created_at=t.slot-interval '24 hours' from t where id=$1`, [item.id]);
        return item;
      };
      const prepareWithLimit = (rows: number, factBytes: number) => catalogSnapshot(db, audit, subscriber,
        'catalog.export', 'subscription_fixture', tx => catalog.prepareExport(tx, subscriber, catalogFilterSchema.parse({}), 'visible', 'independent', { rows, factBytes }));
      await expect(prepareWithLimit(0, 1024 * 1024)).rejects.toBeInstanceOf(CatalogExportWorkLimit);
      await expect(prepareWithLimit(1, 1)).rejects.toBeInstanceOf(CatalogExportWorkLimit);
      // The saved selection and the generated cells must use the same pre-0095 survey-derived company Tier.
      const previewTier = (tier: string) => catalogSnapshot(db, audit, subscriber, 'catalog.export', 'subscription_fixture',
        tx => catalog.prepareExport(tx, subscriber, catalogFilterSchema.parse({ tier }), 'visible', 'independent'));
      expect((await previewTier('tier_1')).eligibleIds).toEqual([product.profile]);
      expect((await previewTier('tier_3')).rows).toEqual([]);
      expect((await prepareWithLimit(1, 1024 * 1024)).rows).toHaveLength(1);
      const csv = await due('csv', 'Scheduled CSV');
      const result = await Promise.all([worker.runDue(), worker.runDue()]);
      const publicationCount = result.reduce((count, run) => count + run.published, 0);
      if (publicationCount !== 1) {
        const attempts = (await owner.query(`select phase, a.policy_sha=export_subscription_policy_sha(a.generation_owner_id,
          a.generation_organization_id) as policy_current,
          a.requires_focal,a.requires_tier3 from export_subscription_attempt a where subscription_id=$1`, [csv.id])).rows;
        const runs = (await owner.query('select result,error from subscription_run where export_subscription_id=$1', [csv.id])).rows;
        expect(publicationCount, JSON.stringify({ result, attempts, runs, storagePuts: storage.puts })).toBe(1);
      }
      expect(storage.puts).toBe(1);
      const csvHistory = (await manage.runs(subscriber, csv.id, expected(subscriber), null)).items[0]!;
      expect(csvHistory).toMatchObject({ outcome: 'success', rowCount: 1, file: { id: expect.any(String) } });
      const fileId = csvHistory.file!.id;
      const fileRoute = (file: string) => `/api/v1/catalog/subscriptions/files/${file}/content`;
      expect((await http.get(fileRoute(fileId))).status).toBe(401);
      const priorGets = storage.gets;
      const other = await fetch(http.base + fileRoute(fileId), { headers: { cookie: 'imbc-session=operator-colleague' } });
      expect(other.status).toBe(404);
      expect(storage.gets).toBe(priorGets);
      const response = await http.get(fileRoute(fileId), 'operator');
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toContain('no-store');
      const bytes = Buffer.from(await response.arrayBuffer());
      expect(bytes.subarray(0, 3).toString('hex')).toBe('efbbbf');
      const csvText = bytes.toString('utf8');
      expect(csvText).toContain('"bin";"company_name_en"');
      expect(csvText.trim().split('\r\n')).toHaveLength(2);
      const [columns, productRow] = csvText.trim().split('\r\n');
      const tierColumn = columns!.split(';').indexOf('"profile_tier"');
      expect(tierColumn).toBeGreaterThanOrEqual(0);
      expect(productRow!.split(';')[tierColumn]).toBe('"tier_1"');
      expect(csvText).not.toContain('due_diligence_result');
      expect(csvText).not.toContain('operator_notes');

      const currentAddress = 'updated@subscription-execution.local';
      await owner.query('update user_accounts set email=$2 where id=$1', [subscriber.id, currentAddress]);
      const notices = await Promise.all([worker.deliverNotices(), worker.deliverNotices()]);
      expect(notices.reduce((count, result) => count + result.sent, 0)).toBe(1);
      const messages = async () => (await (await fetch(preview + '/api/v1/messages')).json()) as {
        messages: Array<{ ID: string; To: Array<{ Address: string }> }>;
      };
      const firstMail = (await messages()).messages;
      expect(firstMail).toHaveLength(1);
      expect(firstMail[0]!.To.map(address => address.Address)).toEqual([currentAddress]);
      const message = await (await fetch(preview + '/api/v1/message/' + firstMail[0]!.ID)).json() as {
        Text: string; Attachments?: unknown[];
      };
      expect(message.Text).toContain(env.PUBLIC_URL + subscriptionDownloadPath(fileId));
      expect(message.Text).not.toContain('/api/');
      expect(message.Attachments ?? []).toEqual([]);

      await owner.query("update policy_rule set effect='deny' where role='operator' and action='focal_point.read' and data_class='b_manufacturer'");
      expect((await http.get(fileRoute(fileId), 'operator')).status).toBe(404);
      expect((await manage.runs(subscriber, csv.id, expected(subscriber), null)).items[0]).toMatchObject({ outcome: 'success', file: null });
      await owner.query("update policy_rule set effect='allow' where role='operator' and action='focal_point.read' and data_class='b_manufacturer'");

      const xlsx = await due('xlsx', 'Scheduled XLSX');
      expect(await worker.runDue()).toMatchObject({ published: 1 });
      const xlsxRun = (await manage.runs(subscriber, xlsx.id, expected(subscriber), null)).items[0]!;
      const xlsxResponse = await http.get(fileRoute(xlsxRun.file!.id), 'operator');
      expect(xlsxResponse.status).toBe(200);
      const wb = new ExcelJS.Workbook();
      const sheetBytes = Buffer.from(await xlsxResponse.arrayBuffer());
      await wb.xlsx.load(sheetBytes as unknown as Parameters<typeof wb.xlsx.load>[0]);
      expect(wb.getWorksheet('Manufacturers')?.actualRowCount).toBe(2);
      expect(wb.getWorksheet('Metadata')?.getCell('B1').value).toBe('2');
      expect(wb.getWorksheet('Metadata')?.getCell('B3').value).toBe(1);
      expect(await worker.deliverNotices()).toEqual({ sent: 1, failed: 0 });

      const failing = await due('csv', 'Failed storage');
      storage.failPut = true;
      expect(await worker.runDue()).toMatchObject({ published: 0 });
      storage.failPut = false;
      const failed = (await manage.runs(subscriber, failing.id, expected(subscriber), null)).items;
      expect(failed).toEqual([expect.objectContaining({ outcome: 'failure', error: 'storage_unavailable', file: null })]);
      expect(await worker.deliverNotices()).toEqual({ sent: 0, failed: 0 });
      expect((await messages()).messages).toHaveLength(2);

      const bindings = async () => (await owner.query<{ file_version_id: string | null }>(
        'select file_version_id from export_files where id=$1', [fileId],
      )).rows[0]!.file_version_id;
      const originalVersion = await bindings();
      await owner.query(`with t as (select clock_timestamp()-interval '1 second' as cutoff)
        update export_files set created_at=t.cutoff-interval '2160 hours',expires_at=t.cutoff from t where id=$1`, [fileId]);
      await owner.query(`update export_subscription_attempt set created_at=created_at-interval '1 day',
        lease_until=lease_until-interval '1 day' where subscription_id=$1 and phase='abandoned'`, [failing.id]);
      expect((await http.get(fileRoute(fileId), 'operator')).status).toBe(404);
      storage.failRemove = true;
      expect(await worker.purgeExpiredAndAbandoned()).toEqual({ purged: 0, failed: 2 });
      expect(await bindings()).toBe(originalVersion);
      expect(storage.data.size).toBe(3);
      storage.failRemove = false;
      expect(await worker.purgeExpiredAndAbandoned(1)).toEqual({ purged: 0, failed: 0 });
      await owner.query(`with t as (select clock_timestamp()-interval '1 second' as cutoff)
        update export_files set created_at=t.cutoff-interval '2160 hours',expires_at=t.cutoff from t where id=$1`, [xlsxRun.file!.id]);
      // One-item batches: the old persistent failures cannot occupy the newer eligible expiry's slot.
      expect(await worker.purgeExpiredAndAbandoned(1)).toEqual({ purged: 1, failed: 0 });
      expect(await bindings()).toBe(originalVersion);
      await owner.query(`update export_files set purge_retry_at=clock_timestamp()-interval '1 second' where id=$1`, [fileId]);
      await owner.query(`update export_subscription_attempt set purge_retry_at=clock_timestamp()-interval '1 second'
        where subscription_id=$1 and phase='abandoned'`, [failing.id]);
      expect(await worker.purgeExpiredAndAbandoned()).toEqual({ purged: 2, failed: 0 });
      expect(await worker.purgeExpiredAndAbandoned()).toEqual({ purged: 0, failed: 0 });
      expect(await bindings()).toBeNull();
      expect((await owner.query('select 1 from file_version where id=$1', [originalVersion])).rowCount).toBe(0);
      expect(storage.data.size).toBe(0);
      expect((await owner.query('select 1 from subscription_run where export_file_id=$1', [fileId])).rowCount).toBe(1);

      const scope = [subscriber.id, subscriber.organizationId] as const;
      const stageVerified = async (subscriptionId: string) => {
        const claim = (await runtime!.query<{ claim: { attemptId: string; authoritySha: string } }>(
          'select export_subscription_claim($1,$2,$3) claim', [...scope,subscriptionId],
        )).rows[0]!.claim;
        const ctx = await runtime!.connect();
        try {
          await ctx.query('begin');
          expect((await ctx.query('select export_subscription_upload_gate($1,$2,$3) ok',
            [...scope,claim.attemptId])).rows[0]?.ok).toBe(true);
          await storage.put(env.S3_BUCKET_FILES, claim.attemptId, bytes);
          const checksum = createHash('sha256').update(bytes).digest('hex');
          expect((await ctx.query(`select export_subscription_upload_record($1,$2,$3,$4,
            $5,1,clock_timestamp(),$6,true,true) ok`, [...scope,claim.attemptId,bytes.length,checksum,claim.authoritySha])).rows[0]?.ok).toBe(true);
          await ctx.query('commit'); // Simulate process exit after the private upload commits and before publication.
          return claim.attemptId;
        } catch (error) {
          await ctx.query('rollback');
          throw error;
        } finally { ctx.release(); }
      };
      const short = await due('csv','Still within upload lease');
      const old = await due('csv','Interrupted upload after its lease');
      const shortKey = await stageVerified(short.id);
      const oldKey = await stageVerified(old.id);
      await owner.query("update policy_rule set effect='deny' where role='operator' and action='catalog.export'");
      await expect(runtime.query('select export_subscription_publish($1,$2,$3)', [...scope,shortKey]))
        .rejects.toMatchObject({ code: '42501' });
      await owner.query(`update export_subscription_attempt set created_at=created_at-interval '21 minutes',
        lease_until=lease_until-interval '21 minutes' where id=$1`, [oldKey]);
      expect(await worker.runDue()).toEqual({ published: 0, failed: 0 });
      expect(await worker.purgeExpiredAndAbandoned()).toEqual({ purged: 1, failed: 0 });
      expect(storage.data.has(oldKey)).toBe(false);
      expect(storage.data.has(shortKey)).toBe(true);
      await owner.query("update policy_rule set effect='allow' where role='operator' and action='catalog.export'");
      // Even an identical grant restored within the lease advances the authority epoch and rejects the old bytes.
      expect((await runtime.query('select export_subscription_publish($1,$2,$3) id', [...scope,shortKey])).rows[0]?.id).toBeNull();
      const putsBeforeRestart = storage.puts;
      expect(await worker.runDue()).toEqual({ published: 2, failed: 0 });
      expect(storage.puts - putsBeforeRestart).toBe(2);
      const reRendered = await owner.query<{ key: string }>(`select v.storage_key as key from export_files f
        join file_version v on v.id=f.file_version_id where f.subscription_id=any($1::uuid[])`, [[short.id,old.id]]);
      expect(reRendered.rows).toHaveLength(2);
      expect(reRendered.rows.map(row => row.key)).not.toContain(shortKey);
      expect(reRendered.rows.map(row => row.key)).not.toContain(oldKey);

      const oldUnavailable = [short.id,old.id];
      for (let i = 0; i < 18; i++) oldUnavailable.push((await due('csv', `Old unavailable file ${i}`)).id);
      expect((await worker.runDue()).published + (await worker.runDue()).published + (await worker.runDue()).published).toBe(18);
      expect((await owner.query(`update file_version v set storage_verified_at=null from export_files f
        where f.file_version_id=v.id and f.subscription_id=any($1::uuid[])`, [oldUnavailable])).rowCount).toBe(20);
      const invalidRecipient = await due('csv','Legacy invalid recipient',colleague);
      const newest = await due('csv','New eligible export');
      expect(await worker.runDue()).toEqual({ published: 2, failed: 0 });
      await owner.query("update user_accounts set email='missing-at-example.local' where id=$1", [colleague.id]);
      const nextMail = await worker.deliverNotices();
      expect(nextMail).toEqual({ sent: 1, failed: 0 });
      expect((await messages()).messages).toHaveLength(3);
      expect((await owner.query(`select n.status,n.next_attempt_at>clock_timestamp() as deferred from export_subscription_notice n
        join export_files f on f.id=n.file_id where f.subscription_id=$1`, [invalidRecipient.id])).rows[0])
        .toMatchObject({ status: 'pending', deferred: true });
      expect((await owner.query(`select n.status from export_subscription_notice n
        join export_files f on f.id=n.file_id where f.subscription_id=$1`, [newest.id])).rows[0]?.status).toBe('sent');

      // Legacy saved filters select companies by independent group and type facets. Unlike the portal,
      // a subscription must retain a company where these two facets belong to different products.
      const mixed = await seedSubmissionProfile(owner);
      const mixedBin = (await owner.query<{ bin: string }>('select bin from organizations where id=$1', [mixed.org])).rows[0]!.bin;
      const secondType = 'subscription_test_type_b';
      await owner.query("insert into dictionary_entry(dictionary_id,code) select id,'B' from dictionary where code='commodity_group' on conflict do nothing");
      const typeId = (await owner.query<{ id: string }>(`insert into dictionary_entry(dictionary_id,code,parent_entry_id)
        select types.id,$1,parent.id from dictionary types cross join dictionary groups
        join dictionary_entry parent on parent.dictionary_id=groups.id and parent.code='B'
        where types.code='commodity_type' and groups.code='commodity_group' returning id`, [secondType])).rows[0]!.id;
      const identity = (await owner.query<{ id: string }>('insert into product_line_identity(profile_id,organization_id) values($1,$2) returning id',
        [mixed.profile, mixed.org])).rows[0]!.id;
      await owner.query(`insert into product_line(section_revision_id,organization_id,identity_id,name_en,name_ru,
        commodity_type_id,tn_ved_entry_id,tn_ved_code,capacity_quantity,capacity_unit_id,production_site_identity_id,position_in_list)
        select section_revision_id,organization_id,$1,'Second subscription product','Второй тестовый товар',$2,
          tn_ved_entry_id,tn_ved_code,capacity_quantity,capacity_unit_id,production_site_identity_id,1
        from product_line where id=$3`, [identity, typeId, mixed.rows.product_line!.id]);
      await workflow.verify(mixed);
      await workflow.green(mixed);
      const saved = await due('csv', 'Independent product facets', subscriber, { group: ['A'], type: [secondType] });
      expect(await worker.runDue()).toEqual({ published: 1, failed: 0 });
      const savedRun = (await manage.runs(subscriber, saved.id, expected(subscriber), null)).items[0]!;
      expect(savedRun).toMatchObject({ outcome: 'success', rowCount: 2 });
      const savedDownload = await http.get(fileRoute(savedRun.file!.id), 'operator');
      expect(savedDownload.status).toBe(200);
      const [savedHeader,...dataRows] = (await savedDownload.text()).trim().split('\r\n');
      // The original one-product company matches group A only and must not leak into this file.
      expect(dataRows.map(row => row.split(';', 1)[0])).toEqual(['"' + mixedBin + '"', '"' + mixedBin + '"']);

      // OPR-04: the actual downloaded CSV must reproduce the saved portal selection, including zero matches.
      for(const [group,count] of [['A',0],['B',2]] as const){
        const key=randomUUID();
        const filters={ group:[group], type:[secondType] };
        const name='Portal '+group;
        const item=await due('csv',name,subscriber,filters,'same-product',key);
        // OPR-04: a waiting portal file cannot block older workers' bounded queue of legacy subscriptions.
        expect((await runtime.query('select subscription_id from export_subscription_due(8)')).rows.map(row=>row.subscription_id))
          .not.toContain(item.id);
        const oldWorker=await runtime.query('select export_subscription_claim($1,$2,$3) as claim',[subscriber.id,operatorOrg,item.id]);
        expect(oldWorker.rows[0]?.claim).toBeNull();
        await expect(manage.create(subscriber,{...expected(subscriber),operationId:key,name,format:'csv',period:'daily',filters},null))
          .rejects.toMatchObject({status:409});
        expect(await worker.runDue()).toEqual({published:1,failed:0});
        const run=(await manage.runs(subscriber,item.id,expected(subscriber),null)).items[0]!;
        expect(run).toMatchObject({outcome:'success',rowCount:count});
        const file=await http.get(fileRoute(run.file!.id),'operator');
        expect(file.status).toBe(200);
        const lines=(await file.text()).trim().split('\r\n');
        expect(lines[0]).toBe(savedHeader);
        expect(lines.slice(1).map(row=>row.split(';',1)[0])).toEqual(Array<string>(count).fill('"'+mixedBin+'"'));
      }

      writeNativeArtifact('subscription-execution.json', JSON.stringify({
        previousJournalCount: prefix.length, exclusiveSuccessSlot: true, standardExports: ['csv', 'xlsx'],
        allowedRows: 1, signedInOwnerOnly: true, colleagueTouchedStorage: false, capabilityRevocationHidden: true,
        loopbackMailpitMessages: 3, attachments: 0, currentOwnerRecipientOnly: true, failureMail: 0,
        successfulPurges: 4, failedPurgeRetainedReceiptAndBytes: true, runAuditRetained: true,
        oldProofRejectedAfterSameGrantRestored: true, expiredProofCleanedWhileRevoked: true, freshExportCountAfterRegrant: 2,
        olderUnavailableNotices: 20, newestEligibleDelivered: true, invalidRecipientDeferred: true, purgeCooldownAllowsNewer: true,
        sqlTransferRowLimit: true, sqlTransferByteLimit: true,
      }, null, 2) + '\n');
    } finally {
      await http?.close();
      transport?.close();
      await workflow?.close();
      await runtime?.end();
      if (created) await owner.query(`drop owned by ${roleSql}; drop role ${roleSql}`);
      await owner.end();
    }
  }, 120_000);
});
