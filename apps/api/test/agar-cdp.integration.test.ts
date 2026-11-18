import { nativeContext } from './support/native-cohort.js';
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import {
  ROLES,
  AGAR_CDP_STATUSES,
  agarCdpHistorySchema,
  agarCdpProductOptionsSchema,
  type Role,
  type AgarCdpRecordView,
} from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import { applyAgarCdpGrants } from '../src/database/agar-cdp-grants.js';
import { applyAgarCdpTier3Grants } from '../src/database/agar-cdp-tier3-grants.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import { withQueueTransaction, transactionWasRolledBack } from '../src/database/transaction.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { AgarCdpController } from '../src/modules/agar-cdp/agar-cdp.controller.js';
import { AgarCdpOwnStatusesController } from '../src/modules/agar-cdp/agar-cdp-own.controller.js';
import { AgarCdpPublicationService } from '../src/modules/agar-cdp/agar-cdp-publication.service.js';
import { AgarCdpService, type AgarCdpProjection } from '../src/modules/agar-cdp/agar-cdp.service.js';
import {
  agarViews,
  agarClock,
  normalizeAgarRow,
  lockedAgarRecord,
  type AgarNativeRow,
} from '../src/modules/agar-cdp/agar-cdp-store.js';
import { replaceAgarRecord } from '../src/modules/agar-cdp/agar-cdp-operation.js';
import { openTestPool, resetDatabase } from './support/database.js';
import { migrateAgarDraft } from './support/agar-database.js';
import { seedProfileGraph, type ProfileGraph } from './support/profile-graph.js';
import { startHttp, type HttpStand } from './support/http.js';
import { ORGANIZATION_TYPE } from './support/organization-type.js';

/** Actual PG+controller/guard/filter; auth, private-registration metadata and projection boundary are explicit local fixtures. */
describe.skipIf(!process.env.TEST_DATABASE_URL)('AGAR canonical sealed draft: actual restricted PG/HTTP', () => {
  vi.setConfig({ hookTimeout: 60000, testTimeout: 30000 });
  let pool: pg.Pool,
    appPool: pg.Pool,
    records: AgarCdpService,
    g: ProfileGraph,
    second: ProfileGraph,
    expert: AuthUser,
    other: AuthUser,
    producer: AuthUser;
  const actors = {} as Record<Role, AuthUser>,
    stands: HttpStand[] = [];
  const roleName = 'imbc_agar_' + randomUUID().replaceAll('-', ''),
    rolePassword = randomUUID();
  let roleCreated = false;
  const boundary: AgarCdpProjection = new AgarCdpPublicationService(); // Actual same-transaction Review/DD catalogue writer.
  const route = (p = g.profile) => `/api/v1/profiles/${p}/agar-cdp`;
  const base = { status: 'shortlisted', executionPercent: null, reportFileId: null, comment: null };
  const stand = async (a: AuthUser) => {
    const h = await startHttp({
      controllers: [AgarCdpController, AgarCdpOwnStatusesController],
      providers: [{ provide: AgarCdpService, useValue: records }],
      organizationId: a.organizationId,
      accountIds: { [a.role]: a.id },
    });
    stands.push(h);
    return h;
  };
  const send = (h: HttpStand, method: string, path: string, a: Role, payload: unknown, key: string | undefined) =>
    fetch(h.base + path, {
      method,
      headers: {
        origin: 'https://imbc.example.kz',
        'content-type': 'application/json',
        cookie: `imbc-session=${a}`,
        ...(key ? { 'idempotency-key': key } : {}),
      },
      body: JSON.stringify(payload),
    });
  const counts = async () =>
    (
      await pool.query(`select (select count(*)::int from agar_cdp_record) records,
  (select count(*)::int from agar_cdp_operation) operations,(select count(*)::int from audit_entries where action like 'agar_cdp.%') audits`)
    ).rows[0];
  const product = async () => {
    const fresh = await seedProfileGraph(pool);
    return { profile: fresh.profile, id: String(fresh.rows.product_line!.identity_id) };
  };
  const create = async (p: string, id: string, fields: Record<string, unknown> = {}) =>
    records.create(expert, p, { ...base, productLineIdentityId: id, ...fields }, randomUUID());
  const file = async (org: string, available = true, purpose = 'agar_cdp_report') => {
    const id = (
      await pool.query(
        "insert into file_object(organization_id,purpose,data_class) values($1,$2,'c_imbc') returning id",
        [org, purpose],
      )
    ).rows[0].id;
    const version = (
      await pool.query(
        `insert into file_version(file_object_id,version_number,original_name,byte_size,declared_media_type,detected_media_type,checksum,uploaded_at,storage_verified_at,storage_key)
   values($1,1,'fixture.pdf',16,'application/pdf','application/pdf',$2,now(),case when $3::boolean then now() else null end,$4) returning id`,
        [id, 'a'.repeat(64), available, randomUUID()],
      )
    ).rows[0].id;
    return { id, version };
  };
  beforeAll(async () => {
    if (new URL(process.env.TEST_DATABASE_URL!).port !== String(nativeContext().port))
      throw new Error('Verified disposable native database required');
    pool = openTestPool();
    await resetDatabase(pool);
    await migrateAgarDraft(pool, false);
    g = await seedProfileGraph(pool);
    second = await seedProfileGraph(pool);
    const legacy = (
      await pool.query(
        'insert into imbc_notes(profile_id,text,legacy) values($1,$2,$3::jsonb) returning id,text,legacy',
        [
          g.profile,
          'Unresolved historical fixture',
          JSON.stringify({ unknownAgarStatus: 'fixture_only', unconfirmedExecutionScale: '7' }),
        ],
      )
    ).rows[0];
    const old = (await pool.query('select count(*)::int n from file_version')).rows[0].n;
    await migrateAgarDraft(pool);
    expect((await pool.query('select id,text,legacy from imbc_notes where id=$1', [legacy.id])).rows[0]).toEqual(
      legacy,
    );
    expect((await pool.query('select count(*)::int n from file_version')).rows[0].n).toBe(old);
    const imbc = (await pool.query("select id from organizations where type='imbc'")).rows[0].id;
    for (const role of ROLES) {
      const org =
        ORGANIZATION_TYPE[role] === 'imbc'
          ? imbc
          : (
              await pool.query('insert into organizations(name,type) values($1,$2) returning id', [
                'Fixture ' + role,
                ORGANIZATION_TYPE[role],
              ])
            ).rows[0].id;
      const a = (
        await pool.query(
          "insert into user_accounts(organization_id,email,role,state,full_name) values($1,$2,$3,'active',$4) returning id",
          [org, randomUUID() + '@agar.local', role, 'Fixture ' + role],
        )
      ).rows[0];
      actors[role] = {
        id: a.id,
        organizationId: org,
        organizationType: ORGANIZATION_TYPE[role],
        role,
        email: role + '@agar.local',
        fullName: 'Fixture ' + role,
        locale: 'en',
      };
    }
    expert = actors.expert;
    const a = (
      await pool.query(
        "insert into user_accounts(organization_id,email,role,state) values($1,$2,'expert','active') returning id",
        [imbc, randomUUID() + '@agar.local'],
      )
    ).rows[0];
    other = { ...expert, id: a.id };
    const own = (
      await pool.query(
        "insert into user_accounts(organization_id,email,role,state) values($1,$2,'manufacturer','active') returning id",
        [g.org, randomUUID() + '@agar.local'],
      )
    ).rows[0];
    producer = { ...actors.manufacturer, id: own.id, organizationId: g.org };
    await pool.query(`create role ${pg.escapeIdentifier(roleName)} login password ${pg.escapeLiteral(rolePassword)}`);
    roleCreated = true;
    await applyAppRoleGrants(pool, roleName);
    const client = await pool.connect();
    try {
      await client.query('begin');
      await applyAgarCdpGrants(client, roleName);
      await applyAgarCdpTier3Grants(client, roleName);
      await client.query(
        `revoke all on file_scan_migration_archive,file_scan_queue_archive,file_storage_reconciliation,file_cutover_state from ${pg.escapeIdentifier(roleName)}`,
      );
      await client.query('commit');
    } finally {
      client.release();
    }
    const dsn = new URL(process.env.TEST_DATABASE_URL!);
    dsn.username = roleName;
    dsn.password = rolePassword;
    appPool = new pg.Pool({ connectionString: dsn.href, max: 5 });
    records = new AgarCdpService(
      appPool,
      new AuditService(drizzle(appPool, { schema, casing: 'snake_case' }) as Database),
      boundary,
    );
  });
  afterAll(async () => {
    for (const h of stands) await h.close();
    await appPool?.end();
    if (roleCreated) {
      await pool.query(`drop owned by ${pg.escapeIdentifier(roleName)}`);
      await pool.query(`drop role ${pg.escapeIdentifier(roleName)}`);
    }
    await pool?.end();
  });
  it('actual Class C six-role list/create boundaries and strict POST idempotency', async () => {
    for (const role of ROLES) {
      const h = await stand(actors[role]);
      expect((await h.get(route(), role)).status).toBe(['expert', 'director'].includes(role) ? 200 : 403);
    }
    const h = await stand(expert),
      id = String(g.rows.product_line!.identity_id),
      input = { ...base, productLineIdentityId: id };
    expect((await send(h, 'POST', route(), 'expert', input, undefined)).status).toBe(400);
    for (const forbidden of [
      { kind: 'cdp' },
      { source: 'migration' },
      { requestedByManufacturer: true },
      { status: 'requested' },
      { executionPercent: 101 },
    ])
      expect((await send(h, 'POST', route(), 'expert', { ...input, ...forbidden }, randomUUID())).status).toBe(400);
    const key = randomUUID(),
      response = await send(h, 'POST', route(), 'expert', input, key);
    expect(response.status).toBe(201);
    const row = (await response.json()) as AgarCdpRecordView;
    expect(row).toMatchObject({
      kind: 'agar',
      source: 'expert',
      recordedBy: expert.id,
      requestedByManufacturer: false,
      report: null,
    });
    expect(await (await send(h, 'POST', route(), 'expert', input, key)).json()).toEqual(row);
    expect((await send(h, 'POST', route(), 'expert', { ...input, comment: 'different' }, key)).status).toBe(409);
    expect(
      (
        await send(
          await stand(actors.director),
          'PUT',
          route() + '/' + row.id,
          'director',
          { ...base, expectedUpdatedAt: row.updatedAt },
          randomUUID(),
        )
      ).status,
    ).toBe(403);
  });
  it('exact status/percent/null-report semantics, UTC6 snapshots and immutable receipts/history', async () => {
    const p = await product(),
      row = await create(p.profile, p.id, { executionPercent: '12.3' });
    expect(row.executionPercent).toBe('12.30');
    expect(row.updatedAt).toMatch(/\.\d{6}Z$/);
    const stored = (
      await appPool.query('select after_record,response_receipt from agar_cdp_operation where record_id=$1', [row.id])
    ).rows[0];
    expect(stored.after_record.execution_percent).toBe('12.30');
    expect(stored.response_receipt).toEqual(row);
    let live = row;
    for (const status of AGAR_CDP_STATUSES.filter((s) => s !== 'requested'))
      live = await records.update(
        expert,
        p.profile,
        row.id,
        { ...base, status, executionPercent: '100.00', expectedUpdatedAt: live.updatedAt },
        randomUUID(),
      );
    expect(live.kind).toBe('agar');
    expect(live.reportFileId).toBeNull();
    await expect(
      records.update(
        expert,
        p.profile,
        row.id,
        { ...base, status: 'requested', expectedUpdatedAt: live.updatedAt },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ code: 'agar_cdp_request_required' });
    const history = agarCdpHistorySchema.parse(await records.history(expert, p.profile, row.id, {}));
    expect(history.items.length).toBe(9);
    expect(history.items.at(-1)!.after).toEqual(row);
    expect(history.items.every((e) => e.after.kind === 'agar' && e.after.recordedBy === expert.id)).toBe(true);
  });
  it('canonical meaning/tenant/orphan scopes, audited malformed IDs and current policy metadata', async () => {
    const id = (
      await pool.query('insert into product_line_identity(profile_id,organization_id) values($1,$2) returning id', [
        g.profile,
        g.org,
      ])
    ).rows[0].id;
    await expect(create(g.profile, id)).rejects.toMatchObject({ code: 'not_found' });
    await expect(create(g.profile, String(second.rows.product_line!.identity_id))).rejects.toMatchObject({
      code: 'not_found',
    });
    const before = (await pool.query("select count(*)::int n from audit_entries where outcome='denied'")).rows[0].n;
    expect((await (await stand(expert)).get(route('malformed'), 'expert')).status).toBe(404);
    expect((await pool.query("select count(*)::int n from audit_entries where outcome='denied'")).rows[0].n).toBe(
      before + 1,
    );
    await pool.query(
      "update policy_rule set effect='deny' where role='expert' and action='imbc_records.edit' and data_class='c_imbc'",
    );
    expect((await records.list(expert, g.profile, {})).canEdit).toBe(false);
    await expect(create(second.profile, String(second.rows.product_line!.identity_id))).rejects.toMatchObject({
      code: 'forbidden',
    });
    await pool.query(
      "update policy_rule set effect='allow' where role='expert' and action='imbc_records.edit' and data_class='c_imbc'",
    );
  });
  it('real two-SME CAS and identical-key race leave one complete receipt', async () => {
    const p = await product(),
      key = randomUUID(),
      input = { ...base, productLineIdentityId: p.id };
    const first = await Promise.all([
      records.create(expert, p.profile, input, key),
      records.create(expert, p.profile, input, key),
    ]);
    expect(first[0]).toEqual(first[1]);
    const outcomes = await Promise.allSettled([
      records.update(
        expert,
        p.profile,
        first[0]!.id,
        { ...base, comment: 'first', expectedUpdatedAt: first[0]!.updatedAt },
        randomUUID(),
      ),
      records.update(
        other,
        p.profile,
        first[0]!.id,
        { ...base, comment: 'second', expectedUpdatedAt: first[0]!.updatedAt },
        randomUUID(),
      ),
    ]);
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((o) => o.status === 'rejected')).toHaveLength(1);
    expect(await records.create(expert, p.profile, input, key)).toEqual(first[0]);
  });
  it('exact registered report pins survive newer candidates, replacement/clear history retains FKs', async () => {
    const p = await product(),
      org = (await pool.query('select organization_id from manufacturer_profile where id=$1', [p.profile])).rows[0]
        .organization_id;
    const a = await file(org),
      b = await file(org);
    let row = await create(p.profile, p.id, { status: 'report_issued', reportFileId: a.id });
    expect(row.reportFileVersionId).toBe(a.version);
    await pool.query(
      `insert into file_version(file_object_id,version_number,original_name,byte_size,declared_media_type,detected_media_type,checksum,uploaded_at,storage_verified_at,storage_key)
   values($1,2,'fixture-v2.pdf',16,'application/pdf','application/pdf',$2,now(),null,$3)`,
      [a.id, 'b'.repeat(64), randomUUID()],
    );
    row = await records.update(
      expert,
      p.profile,
      row.id,
      { ...base, status: 'recommendation_issued', reportFileId: a.id, expectedUpdatedAt: row.updatedAt },
      randomUUID(),
    );
    expect(row.reportFileVersionId).toBe(a.version);
    row = await records.update(
      expert,
      p.profile,
      row.id,
      { ...base, status: 'report_issued', reportFileId: b.id, expectedUpdatedAt: row.updatedAt },
      randomUUID(),
    );
    row = await records.update(
      expert,
      p.profile,
      row.id,
      { ...base, status: 'report_issued', expectedUpdatedAt: row.updatedAt },
      randomUUID(),
    );
    expect(row.report).toBeNull();
    expect((await pool.query('select file_has_references($1) as referenced', [a.id])).rows[0].referenced).toBe(true);
    await expect(pool.query('delete from file_version where id=$1', [a.version])).rejects.toMatchObject({
      code: '23503',
    });
    const wrong = await file(g.org);
    await expect(
      records.update(
        expert,
        p.profile,
        row.id,
        { ...base, reportFileId: wrong.id, expectedUpdatedAt: row.updatedAt },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ code: 'agar_cdp_report_unavailable' });
  });
  it('restricted native unsealed writes, full provenance seals, deferred omission and fault rollback', async () => {
    const p = await product(),
      row = await create(p.profile, p.id),
      beforeCounts = await counts();
    await expect(
      appPool.query('update agar_cdp_record set comment=$1 where id=$2', ['unsealed', row.id]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(appPool.query('delete from agar_cdp_record where id=$1', [row.id])).rejects.toMatchObject({
      code: '42501',
    });
    await expect(appPool.query('truncate agar_cdp_operation')).rejects.toMatchObject({ code: '42501' });
    const patches: Partial<AgarNativeRow>[] = [
      { kind: 'cdp' },
      { source: 'migration' },
      { recorded_by: other.id },
      { requested_by_manufacturer: true },
      { comment: '😀'.repeat(10001) },
    ];
    for (const patch of patches) {
      await expect(
        withQueueTransaction(appPool, async (tx) => {
          const scope = {
            profileId: p.profile,
            organizationId: (
              await pool.query('select organization_id from manufacturer_profile where id=$1', [p.profile])
            ).rows[0].organization_id,
            organizationName: 'Fixture',
            canEdit: true,
          };
          const before = (await lockedAgarRecord(tx, scope, row.id))!,
            after = await normalizeAgarRow(tx, { ...before, ...patch, updated_at: await agarClock(tx, before) });
          const afterView = (
            await tx.execute<{ view: AgarCdpRecordView }>(
              sql`select agar_cdp_record_view(${JSON.stringify(after)}::jsonb) as view`,
            )
          ).rows[0]!.view;
          await replaceAgarRecord(tx, {
            actorId: expert.id,
            ip: null,
            before,
            after,
            beforeView: (await agarViews(tx, scope, [before]))[0]!,
            afterView,
            idempotencyKey: randomUUID(),
            fingerprint: 'a'.repeat(64),
          });
        }),
      ).rejects.toMatchObject({ cause: { code: '23514' } });
    }
    for (const phase of ['audit', 'seal', 'row', 'projection']) {
      const hook = vi
        .spyOn(records as unknown as { mutationHook: (phase: string, tx: Database) => Promise<void> }, 'mutationHook')
        .mockImplementation(async (point) => {
          if (point === phase) throw new Error('fixture rollback');
        });
      await expect(
        records.update(
          expert,
          p.profile,
          row.id,
          { ...base, comment: 'rolled back', expectedUpdatedAt: row.updatedAt },
          randomUUID(),
        ),
      ).rejects.toThrow('fixture rollback');
      hook.mockRestore();
    }
    expect(await counts()).toEqual(beforeCounts);
  });
  it('additive expand replay retains previous legacy/native records and does not create notifications', async () => {
    const before = await counts(),
      old = (await pool.query('select id,text,legacy from imbc_notes order by id')).rows,
      files = (await pool.query('select count(*)::int n from file_version')).rows[0].n;
    await migrateAgarDraft(pool);
    expect(await counts()).toEqual(before);
    expect((await pool.query('select id,text,legacy from imbc_notes order by id')).rows).toEqual(old);
    expect((await pool.query('select count(*)::int n from file_version')).rows[0].n).toBe(files);
    expect((await pool.query('select count(*)::int n from site_survey_record')).rows[0].n).toBe(0);
  });
  it('historical CDP/request/unresolved pin fixtures retain original kind/author and never become a second AGAR', async () => {
    const p = await product(),
      org = (await pool.query('select organization_id from manufacturer_profile where id=$1', [p.profile])).rows[0]
        .organization_id;
    const report = await file(org),
      id = randomUUID(),
      client = await pool.connect();
    // Explicit isolated migration fixture, not a source importer/approval or manufacturer-request API.
    try {
      await client.query('begin');
      await client.query('alter table agar_cdp_record disable trigger a_agar_cdp_record_guard');
      await client.query(
        `insert into agar_cdp_record(id,product_line_identity_id,profile_id,organization_id,kind,status,report_file_id,
    requested_by_manufacturer,source,created_at,updated_at) values($1,$2,$3,$4,'cdp','recommendation_issued',$5,true,'migration','2001-01-01','2002-01-01')`,
        [id, p.id, p.profile, org, report.id],
      );
      await client.query('alter table agar_cdp_record enable trigger a_agar_cdp_record_guard');
      await client.query('commit');
    } finally {
      client.release();
    }
    let row = await records.read(expert, p.profile, id);
    expect(row).toMatchObject({
      kind: 'cdp',
      source: 'migration',
      recordedBy: null,
      needsReconciliation: true,
      reportFileVersionId: null,
    });
    expect(row.report?.canDownload).toBe(false);
    for (const status of AGAR_CDP_STATUSES)
      row = await records.update(
        expert,
        p.profile,
        id,
        { ...base, status, reportFileId: report.id, expectedUpdatedAt: row.updatedAt },
        randomUUID(),
      );
    expect(row.kind).toBe('cdp');
    expect(row.recordedBy).toBeNull();
    expect(row.needsReconciliation).toBe(true);
    await expect(create(p.profile, p.id)).rejects.toMatchObject({ code: 'agar_cdp_record_exists' });
    row = await records.update(
      expert,
      p.profile,
      id,
      { ...base, status: 'report_issued', expectedUpdatedAt: row.updatedAt },
      randomUUID(),
    );
    expect(row.needsReconciliation).toBe(false);
    const history = agarCdpHistorySchema.parse(await records.history(expert, p.profile, id, {}));
    expect(history.items.every((e) => e.after.kind === 'cdp' && e.after.recordedBy === null)).toBe(true);
    expect((await pool.query('select file_has_references($1) as referenced', [report.id])).rows[0].referenced).toBe(
      true,
    );
  });
  it('retains established records/history/replay after canonical product removal and scopes exact history cursors', async () => {
    const p = await product(),
      input = { ...base, productLineIdentityId: p.id },
      key = randomUUID(),
      row = await records.create(expert, p.profile, input, key);
    await pool.query(
      'delete from product_line_certificate where product_line_id in (select id from product_line where identity_id=$1)',
      [p.id],
    );
    await pool.query(
      'delete from product_line_kpved where product_line_id in (select id from product_line where identity_id=$1)',
      [p.id],
    );
    await pool.query('delete from product_line where identity_id=$1', [p.id]);
    expect(await records.read(expert, p.profile, row.id)).toEqual(row);
    expect(await records.create(expert, p.profile, input, key)).toEqual(row);
    const fresh = await records.update(
      other,
      p.profile,
      row.id,
      { ...base, comment: 'retained', expectedUpdatedAt: row.updatedAt },
      randomUUID(),
    );
    const page = agarCdpHistorySchema.parse(await records.history(expert, p.profile, row.id, { limit: 1 }));
    expect(page.items[0]!.after).toEqual(fresh);
    expect(page.nextCursor).not.toBeNull();
    expect(
      agarCdpHistorySchema.parse(
        await records.history(expert, p.profile, row.id, { limit: 1, beforeId: page.nextCursor }),
      ).items[0]!.after,
    ).toEqual(row);
    await expect(records.history(expert, g.profile, row.id, {})).rejects.toMatchObject({ code: 'not_found' });
    await expect(records.history(expert, p.profile, row.id, { beforeId: randomUUID() })).rejects.toMatchObject({
      code: 'not_found',
    });
  });
  it('fully valid native seal without final row fails deferred COMMIT and leaves no audit/operation residue', async () => {
    const p = await product(),
      row = await create(p.profile, p.id),
      beforeCounts = await counts();
    await expect(
      withQueueTransaction(appPool, async (tx) => {
        const org = (await pool.query('select organization_id from manufacturer_profile where id=$1', [p.profile]))
            .rows[0].organization_id,
          scope = { profileId: p.profile, organizationId: org, organizationName: 'Fixture', canEdit: true },
          before = (await lockedAgarRecord(tx, scope, row.id))!,
          after = await normalizeAgarRow(tx, {
            ...before,
            comment: 'deliberately not written',
            updated_at: await agarClock(tx, before),
          }),
          beforeView = (await agarViews(tx, scope, [before]))[0]!,
          afterView = (await agarViews(tx, scope, [after]))[0]!,
          op = randomUUID(),
          hash = 'b'.repeat(64);
        const diff = {
          operationId: op,
          actor: { type: 'user', id: expert.id },
          before,
          after,
          beforeView,
          afterView,
          requestFingerprint: hash,
        };
        const audit = (
          await tx.execute<{
            id: string;
          }>(sql`insert into audit_entries(at,user_id,organization_id,action,object_type,object_id,outcome,diff)
    values(${after.updated_at}::timestamptz,${expert.id},${org},'agar_cdp.updated','agar_cdp_record',${row.id},'ok',${JSON.stringify(diff)}::jsonb) returning id`)
        ).rows[0]!.id;
        await tx.execute(sql`insert into agar_cdp_operation(id,record_id,profile_id,organization_id,actor_id,action,idempotency_key,request_fingerprint,audit_entry_id,
    before_record,after_record,response_receipt,before_record_hash,after_record_hash,response_hash,recorded_at)
    values(${op},${row.id},${p.profile},${org},${expert.id},'agar_cdp.updated',${randomUUID()},${hash},${audit},${JSON.stringify(before)}::jsonb,
    ${JSON.stringify(after)}::jsonb,${JSON.stringify(afterView)}::jsonb,'derive','derive','derive',${after.updated_at}::timestamptz)`);
        // Seal INSERT succeeded; deliberately omit only the final DML, so the actual COMMIT must refuse it.
      }),
    ).rejects.toMatchObject({ cause: { code: '23514' } });
    expect(await counts()).toEqual(beforeCounts);
  });
  it('actual lost COMMIT/ROLLBACK acknowledgements preserve idempotent business retry semantics', async () => {
    const lose = (statement: string, failure: Error) =>
      ({
        connect: async () => {
          const client = await appPool.connect(),
            query = client.query,
            release = client.release;
          let seen = false;
          client.query = ((...args: unknown[]) => {
            const pending = Reflect.apply(query, client, args),
              first = args[0],
              text = typeof first === 'string' ? first : (first as { text?: string })?.text;
            if (!seen && text?.trim().toLowerCase() === statement) {
              seen = true;
              return Promise.resolve(pending).then(() => {
                throw failure;
              });
            }
            return pending;
          }) as typeof client.query;
          client.release = (...args) => {
            client.query = query;
            client.release = release;
            Reflect.apply(release, client, args);
          };
          return client;
        },
      }) as pg.Pool;
    const p = await product(),
      input = { ...base, productLineIdentityId: p.id },
      key = randomUUID(),
      failure = new Error('fixture lost COMMIT'),
      uncertain = new AgarCdpService(
        lose('commit', failure),
        new AuditService(drizzle(appPool, { schema, casing: 'snake_case' }) as Database),
        boundary,
      );
    const outcome = await uncertain.create(expert, p.profile, input, key).then(
      () => null,
      (error) => error,
    );
    expect(outcome.cause).toBe(failure);
    expect(transactionWasRolledBack(outcome)).toBe(false);
    const saved = (
      await pool.query('select response_receipt from agar_cdp_operation where actor_id=$1 and idempotency_key=$2', [
        expert.id,
        key,
      ])
    ).rows[0].response_receipt;
    expect(await records.create(expert, p.profile, input, key)).toEqual(saved);
    const next = await product(),
      nextInput = { ...base, productLineIdentityId: next.id },
      nextKey = randomUUID(),
      beforeCounts = await counts(),
      rollbackFailure = new Error('fixture lost ROLLBACK'),
      rollback = new AgarCdpService(
        lose('rollback', rollbackFailure),
        new AuditService(drizzle(appPool, { schema, casing: 'snake_case' }) as Database),
        boundary,
      );
    const hook = vi
      .spyOn(rollback as unknown as { mutationHook: (phase: string, tx: Database) => Promise<void> }, 'mutationHook')
      .mockImplementation(async (phase) => {
        if (phase === 'row') throw new Error('fixture write rollback');
      });
    const rolled = await rollback.create(expert, next.profile, nextInput, nextKey).then(
      () => null,
      (error) => error,
    );
    hook.mockRestore();
    expect(rolled.cause).toBe(rollbackFailure);
    expect(transactionWasRolledBack(rolled)).toBe(false);
    expect(await counts()).toEqual(beforeCounts);
    expect((await records.create(expert, next.profile, nextInput, nextKey)).productLineIdentityId).toBe(next.id);
  });
  it('actual mounted create/update and native row accept5001/10000 Unicode code points and reject10001', async () => {
    const p = await product(),
      h = await stand(expert),
      key = randomUUID(),
      input = { ...base, productLineIdentityId: p.id, comment: '😀'.repeat(5001) };
    const created = await send(h, 'POST', route(p.profile), 'expert', input, key);
    expect(created.status).toBe(201);
    const row = (await created.json()) as AgarCdpRecordView;
    expect(row.comment).toBe(input.comment);
    expect(
      (await pool.query('select length(comment)::int n from agar_cdp_record where id=$1', [row.id])).rows[0].n,
    ).toBe(5001);
    const changed = await send(
      h,
      'PUT',
      route(p.profile) + '/' + row.id,
      'expert',
      { ...base, comment: '😀'.repeat(10000), expectedUpdatedAt: row.updatedAt },
      randomUUID(),
    );
    expect(changed.status).toBe(200);
    const current = (await changed.json()) as AgarCdpRecordView;
    expect(current.comment?.length).toBe(20000);
    expect(
      (await pool.query('select length(comment)::int n from agar_cdp_record where id=$1', [row.id])).rows[0].n,
    ).toBe(10000);
    expect(
      (
        await send(
          h,
          'PUT',
          route(p.profile) + '/' + row.id,
          'expert',
          { ...base, comment: '😀'.repeat(10001), expectedUpdatedAt: current.updatedAt },
          randomUUID(),
        )
      ).status,
    ).toBe(400);
    const other = await product();
    expect(
      (
        await send(
          h,
          'POST',
          route(other.profile),
          'expert',
          { ...base, productLineIdentityId: other.id, comment: '😀'.repeat(10001) },
          randomUUID(),
        )
      ).status,
    ).toBe(400);
    expect(await records.create(expert, p.profile, input, key)).toEqual(row);
    expect((await records.read(expert, p.profile, row.id)).comment).toBe(current.comment);
  });
  it('manufacturer reads only its own status allowlist on a draft profile, with fresh Class A authority', async () => {
    const ownPath = '/api/v1/profiles/own/agar-cdp-statuses',
      http = await stand(producer),
      response = await http.get(ownPath, 'manufacturer');
    expect(response.status).toBe(200);
    const page = (await response.json()) as { profileId: string; items: Record<string, unknown>[] };
    expect(page.profileId).toBe(g.profile);
    expect(page.items).toHaveLength(1);
    expect(Object.keys(page.items[0]!).sort()).toEqual(['id', 'kind', 'productLineIdentityId', 'status']);
    expect((await pool.query('select status from manufacturer_profile where id=$1', [g.profile])).rows[0].status).toBe(
      'draft',
    );
    expect((await http.get(ownPath + '?organizationId=' + second.org, 'manufacturer')).status).toBe(400);
    expect(
      (
        await http.get(
          ownPath + '?productLineIdentityId=' + String(second.rows.product_line!.identity_id),
          'manufacturer',
        )
      ).status,
    ).toBe(400);
    for (const role of ROLES.filter((r) => r !== 'manufacturer'))
      expect((await (await stand(actors[role])).get(ownPath, role)).status).toBe(403);
    expect((await http.get(route(), 'manufacturer')).status).toBe(403);
    await pool.query(
      "update policy_rule set effect='deny' where role='manufacturer' and action='tier.read_products' and data_class='a_register'",
    );
    expect((await http.get(ownPath, 'manufacturer')).status).toBe(403);
    await pool.query(
      "update policy_rule set effect='allow' where role='manufacturer' and action='tier.read_products' and data_class='a_register'",
    );
    await pool.query("update user_accounts set state='blocked' where id=$1", [producer.id]);
    expect((await http.get(ownPath, 'manufacturer')).status).toBe(403);
    await pool.query("update user_accounts set state='active' where id=$1", [producer.id]);
  });
  it('actual HTTP resolves current and retained exact canonical product names on a hidden unassigned profile', async () => {
    const fresh = await seedProfileGraph(pool),
      id = String(fresh.rows.product_line!.identity_id),
      h = await stand(expert),
      path = route(fresh.profile) + '/product-options';
    await pool.query('update product_line set name_en=$1,name_ru=$2 where identity_id=$3', ['Valve', 'Клапан', id]);
    expect(
      (await pool.query('select status from manufacturer_profile where id=$1', [fresh.profile])).rows[0].status,
    ).toBe('draft');
    expect(
      (await pool.query('select count(*)::int n from review_assignment where profile_id=$1', [fresh.profile])).rows[0]
        .n,
    ).toBe(0);
    const first = agarCdpProductOptionsSchema.parse(await (await h.get(path, 'expert')).json());
    expect(first).toMatchObject({
      profileId: fresh.profile,
      organizationId: fresh.org,
      sectionRevisionId: fresh.revisions.products,
      total: 1,
    });
    expect(first.items[0]).toMatchObject({
      productLineIdentityId: id,
      nameEn: 'Valve',
      nameRu: 'Клапан',
      isCurrent: true,
      descriptorSource: 'current',
      recordId: null,
    });
    // A new canonical products revision retains old stable identities only through exact metadata selection or saved AGAR records.
    const section = (
      await pool.query("select id from profile_section where profile_id=$1 and kind='products'", [fresh.profile])
    ).rows[0].id;
    let next: string, currentId: string;
    const revisionClient = await pool.connect();
    try {
      await revisionClient.query('begin');
      await revisionClient.query("update section_revision set state='superseded' where id=$1", [
        fresh.revisions.products,
      ]);
      next = (
        await revisionClient.query(
          'insert into section_revision(profile_section_id,organization_id,revision_number) values($1,$2,2) returning id',
          [section, fresh.org],
        )
      ).rows[0].id;
      currentId = (
        await revisionClient.query(
          'insert into product_line_identity(profile_id,organization_id) values($1,$2) returning id',
          [fresh.profile, fresh.org],
        )
      ).rows[0].id;
      await revisionClient.query('insert into products_section(section_revision_id,organization_id) values($1,$2)', [
        next,
        fresh.org,
      ]);
      await revisionClient.query(
        'insert into product_line(section_revision_id,organization_id,identity_id,name_en,name_ru) values($1,$2,$3,$4,$5)',
        [next, fresh.org, currentId, 'Pump', 'Насос'],
      );
      await revisionClient.query('update profile_section set working_revision_id=$1 where id=$2', [next, section]);
      await revisionClient.query('commit');
    } catch (error) {
      await revisionClient.query('rollback');
      throw error;
    } finally {
      revisionClient.release();
    }
    const latest = agarCdpProductOptionsSchema.parse(await (await h.get(path, 'expert')).json());
    expect(latest.total).toBe(1);
    expect(latest.items[0]?.productLineIdentityId).toBe(currentId);
    const retained = agarCdpProductOptionsSchema.parse(
      await (await h.get(path + '?ids=' + id.toUpperCase(), 'expert')).json(),
    );
    expect(retained.items[0]).toMatchObject({
      productLineIdentityId: id,
      nameEn: 'Valve',
      nameRu: 'Клапан',
      sectionRevisionId: fresh.revisions.products,
      isCurrent: false,
      descriptorSource: 'retained',
    });
    const saved = await create(fresh.profile, id);
    expect((await records.productOptions(expert, fresh.profile, {})).total).toBe(2);
    expect((await records.productOptions(expert, fresh.profile, { ids: id })).items[0]?.recordId).toBe(saved.id);
    const one = await records.productOptions(expert, fresh.profile, { limit: 1 }),
      two = await records.productOptions(expert, fresh.profile, { limit: 1, offset: 1 });
    expect(one.total).toBe(2);
    expect(two.total).toBe(2);
    expect(new Set([...one.items, ...two.items].map((i) => i.productLineIdentityId)).size).toBe(2);
    // Removing editable current rows is permitted; frozen historical revisions remain immutable.
    const gone = await seedProfileGraph(pool),
      goneId = String(gone.rows.product_line!.identity_id),
      goneRecord = await create(gone.profile, goneId);
    await pool.query(
      'delete from product_line_certificate where product_line_id in (select id from product_line where identity_id=$1)',
      [goneId],
    );
    await pool.query(
      'delete from product_line_kpved where product_line_id in (select id from product_line where identity_id=$1)',
      [goneId],
    );
    await pool.query('delete from product_line where identity_id=$1', [goneId]);
    const removed = agarCdpProductOptionsSchema.parse(
      await (await h.get(route(gone.profile) + '/product-options?ids=' + goneId, 'expert')).json(),
    );
    expect(removed.items[0]).toEqual({
      productLineIdentityId: goneId,
      nameEn: null,
      nameRu: null,
      sectionRevisionId: null,
      isCurrent: false,
      descriptorSource: 'unavailable',
      recordId: goneRecord.id,
    });
  });
  it('product navigation excludes orphan/foreign IDs and checks all roles and current Class C policy', async () => {
    const h = await stand(expert),
      path = route() + '/product-options',
      orphan = (
        await pool.query('insert into product_line_identity(profile_id,organization_id) values($1,$2) returning id', [
          g.profile,
          g.org,
        ])
      ).rows[0].id,
      known = String(g.rows.product_line!.identity_id),
      foreign = String(second.rows.product_line!.identity_id);
    for (const ids of [orphan, foreign, randomUUID(), known + ',' + foreign])
      expect((await h.get(path + '?ids=' + ids, 'expert')).status).toBe(404);
    for (const suffix of [
      '?ids=bad',
      '?ids=' + known + ',' + known.toUpperCase(),
      '?ids=' + known + '&offset=0',
      '?organizationId=' + g.org,
      '?limit=101',
      '?ids=' + known + '&ids=' + known,
    ])
      expect((await h.get(path + suffix, 'expert')).status).toBe(400);
    for (const role of ROLES)
      expect((await (await stand(actors[role])).get(path, role)).status).toBe(
        ['expert', 'director'].includes(role) ? 200 : 403,
      );
    await pool.query(
      "update policy_rule set effect='deny' where role='expert' and action='imbc_records.read' and data_class='c_imbc'",
    );
    expect((await h.get(path, 'expert')).status).toBe(403);
    await pool.query(
      "update policy_rule set effect='allow' where role='expert' and action='imbc_records.read' and data_class='c_imbc'",
    );
    await pool.query("update user_accounts set state='blocked' where id=$1", [expert.id]);
    expect((await h.get(path, 'expert')).status).toBe(403);
    await pool.query("update user_accounts set state='active' where id=$1", [expert.id]);
  });
  it('product options use one coherent statement when another transaction changes the current product set before delivery', async () => {
    const fresh = await seedProfileGraph(pool),
      oldId = String(fresh.rows.product_line!.identity_id);
    let changed = false;
    const interposed = {
      connect: async () => {
        const client = await appPool.connect(),
          query = client.query,
          release = client.release;
        client.query = ((...args: unknown[]) => {
          const pending = Reflect.apply(query, client, args),
            first = args[0],
            text = typeof first === 'string' ? first : (first as { text?: string })?.text;
          if (!changed && text?.includes('with current_revision as')) {
            changed = true;
            return Promise.resolve(pending).then(async (result) => {
              const newId = (
                await pool.query(
                  'insert into product_line_identity(profile_id,organization_id) values($1,$2) returning id',
                  [fresh.profile, fresh.org],
                )
              ).rows[0].id;
              await pool.query(
                'insert into product_line(section_revision_id,organization_id,identity_id,name_en) values($1,$2,$3,$4)',
                [fresh.revisions.products, fresh.org, newId, 'Concurrent product'],
              );
              return result;
            });
          }
          return pending;
        }) as typeof client.query;
        client.release = (...args) => {
          client.query = query;
          client.release = release;
          Reflect.apply(release, client, args);
        };
        return client;
      },
    } as pg.Pool;
    const during = new AgarCdpService(
        interposed,
        new AuditService(drizzle(appPool, { schema, casing: 'snake_case' }) as Database),
        boundary,
      ),
      before = await during.productOptions(expert, fresh.profile, {});
    expect(changed).toBe(true);
    expect(before.total).toBe(1);
    expect(before.items.map((i) => i.productLineIdentityId)).toEqual([oldId]);
    const after = await records.productOptions(expert, fresh.profile, {});
    expect(after.total).toBe(2);
    expect(after.items).toHaveLength(2);
  });
  it('actual PG missing/restored exact report refreshes current/list/history/replay while preserving original seals and author metadata', async () => {
    const p = await product(), org = (await pool.query('select organization_id from manufacturer_profile where id=$1',[p.profile])).rows[0].organization_id;
    const a=await file(org), key=randomUUID(), input={...base,productLineIdentityId:p.id,reportFileId:a.id,status:'report_issued'};
    const row=await records.create(expert,p.profile,input,key), old=(await pool.query('select * from agar_cdp_operation where record_id=$1',[row.id])).rows;
    expect(row.report).toMatchObject({versionId:a.version,contentAvailable:true,canDownload:true});
    await pool.query('update file_version set storage_verified_at=null where id=$1',[a.version]);
    const missing={...row,report:{...row.report!,contentAvailable:false,canDownload:false}};
    expect(await records.read(expert,p.profile,row.id)).toEqual(missing);
    expect((await records.list(expert,p.profile,{})).items).toEqual([missing]);
    expect(await records.create(expert,p.profile,input,key)).toEqual(missing);
    expect((await records.history(expert,p.profile,row.id,{})).items[0]?.after).toEqual(missing);
    await pool.query("update user_accounts set full_name='Changed current name' where id=$1",[expert.id]);
    await pool.query('update file_version set storage_verified_at=clock_timestamp() where id=$1',[a.version]);
    expect(await records.create(expert,p.profile,input,key)).toEqual(row);
    expect((await records.history(expert,p.profile,row.id,{})).items[0]?.after).toEqual(row);
    expect((await pool.query('select * from agar_cdp_operation where record_id=$1',[row.id])).rows).toEqual(old);
    await pool.query("update user_accounts set full_name='Fixture expert' where id=$1",[expert.id]);
  });
  it('same saved unavailable report permits ordinary CAS update, but a newly missing binding fails API and a complete native seal', async () => {
    const p=await product(),org=(await pool.query('select organization_id from manufacturer_profile where id=$1',[p.profile])).rows[0].organization_id;
    const a=await file(org),missing=await file(org,false);let row=await create(p.profile,p.id,{reportFileId:a.id});
    await pool.query('update file_version set storage_verified_at=null where id=$1',[a.version]);
    row=await records.update(expert,p.profile,row.id,{...base,reportFileId:a.id,status:'report_issued',expectedUpdatedAt:row.updatedAt},randomUUID());
    expect(row.report).toMatchObject({versionId:a.version,contentAvailable:false,canDownload:false});
    const beforeCounts=await counts();
    await expect(records.update(expert,p.profile,row.id,{...base,reportFileId:missing.id,expectedUpdatedAt:row.updatedAt},randomUUID())).rejects.toMatchObject({code:'agar_cdp_report_unavailable'});
    await expect(withQueueTransaction(appPool,async tx=>{
      const scope={profileId:p.profile,organizationId:org,organizationName:'Fixture',canEdit:true},before=(await lockedAgarRecord(tx,scope,row.id))!;
      const after=await normalizeAgarRow(tx,{...before,report_file_id:missing.id,report_file_version_id:missing.version,updated_at:await agarClock(tx,before)});
      await replaceAgarRecord(tx,{actorId:expert.id,ip:null,before,after,beforeView:(await agarViews(tx,scope,[before]))[0]!,afterView:(await agarViews(tx,scope,[after]))[0]!,idempotencyKey:randomUUID(),fingerprint:'b'.repeat(64)});
    })).rejects.toMatchObject({cause:{code:'23514'}});
    expect(await counts()).toEqual(beforeCounts);
    await pool.query('update file_version set storage_verified_at=clock_timestamp() where id=$1',[a.version]);
    const history=await records.history(expert,p.profile,row.id,{});
    expect(history.items[0]?.before?.report?.contentAvailable).toBe(true);
    expect(history.items[0]?.after.report?.contentAvailable).toBe(true);
  });
  it('actual current Class C policy controls write-return/replay download capability while report availability remains true',async()=>{
    const p=await product(),org=(await pool.query('select organization_id from manufacturer_profile where id=$1',[p.profile])).rows[0].organization_id,a=await file(org),key=randomUUID(),input={...base,reportFileId:a.id,productLineIdentityId:p.id};
    const policy=(await pool.query("select id,effect from policy_rule where role='expert' and action='imbc_records.read' and data_class='c_imbc'")).rows;
    await pool.query("update policy_rule set effect='deny' where role='expert' and action='imbc_records.read' and data_class='c_imbc'");
    try {
      const h=await stand(expert),r=await send(h,'POST',route(p.profile),'expert',input,key);expect(r.status).toBe(201);
      const row=(await r.json()) as AgarCdpRecordView;expect(row.report).toMatchObject({contentAvailable:true,canDownload:false});
      expect(await records.create(expert,p.profile,input,key)).toEqual(row);
      expect((await h.get(route(p.profile)+'/'+row.id,'expert')).status).toBe(403);
      const read=(await records.read(actors.director,p.profile,row.id));expect(read.report?.canDownload).toBe(true);
    } finally {for(const rule of policy) await pool.query('update policy_rule set effect=$1 where id=$2',[rule.effect,rule.id]);}
    expect((await records.create(expert,p.profile,input,key)).report?.canDownload).toBe(true);
  });
  it('newer available v2 never changes old exact v1 capability or sealed historical metadata',async()=>{
    const p=await product(),org=(await pool.query('select organization_id from manufacturer_profile where id=$1',[p.profile])).rows[0].organization_id,a=await file(org),key=randomUUID(),input={...base,reportFileId:a.id,productLineIdentityId:p.id};
    const row=await records.create(expert,p.profile,input,key);
    await pool.query(`insert into file_version(file_object_id,version_number,original_name,byte_size,declared_media_type,detected_media_type,checksum,uploaded_at,storage_verified_at,storage_key)
      values($1,2,'new-name-v2.pdf',99,'application/pdf','application/pdf',$2,now(),now(),$3)`,[a.id,'b'.repeat(64),randomUUID()]);
    await pool.query('update file_version set storage_verified_at=null where id=$1',[a.version]);
    const replay=await records.create(expert,p.profile,input,key);expect(replay.report).toEqual({...row.report!,contentAvailable:false,canDownload:false});
    const current=await records.update(expert,p.profile,row.id,{...base,reportFileId:a.id,expectedUpdatedAt:row.updatedAt},randomUUID());
    expect(current.reportFileVersionId).toBe(a.version);expect(current.report?.originalName).toBe(row.report?.originalName);expect(current.report?.canDownload).toBe(false);
    expect((await records.history(expert,p.profile,row.id,{})).items.every(e=>e.after.report?.versionId===a.version)).toBe(true);
  });
  it('complete native operation rejects forged full report metadata with unchanged exact pins and rolls back audit/row',async()=>{
    const p=await product(),org=(await pool.query('select organization_id from manufacturer_profile where id=$1',[p.profile])).rows[0].organization_id,a=await file(org),row=await create(p.profile,p.id,{reportFileId:a.id}),prior=await counts();
    await expect(withQueueTransaction(appPool,async tx=>{
      const scope={profileId:p.profile,organizationId:org,organizationName:'Fixture',canEdit:true},before=(await lockedAgarRecord(tx,scope,row.id))!;
      const after=await normalizeAgarRow(tx,{...before,comment:'Native complete but forged report view',updated_at:await agarClock(tx,before)}),afterView=(await agarViews(tx,scope,[after]))[0]!;
      afterView.report={...afterView.report!,originalName:'Forged filename.pdf',byteSize:999};
      await replaceAgarRecord(tx,{actorId:expert.id,ip:null,before,after,beforeView:(await agarViews(tx,scope,[before]))[0]!,afterView,idempotencyKey:randomUUID(),fingerprint:'c'.repeat(64)});
    })).rejects.toMatchObject({cause:{code:'23514'}});
    expect(await counts()).toEqual(prior);expect(await records.read(expert,p.profile,row.id)).toEqual(row);
  });
  it('historical body or raw receipt tamper without reseal is refused before any capability overlay',async()=>{
    const p=await product(),key=randomUUID(),input={...base,productLineIdentityId:p.id},row=await records.create(expert,p.profile,input,key),op=(await pool.query('select * from agar_cdp_operation where record_id=$1',[row.id])).rows[0];
    const mutate=async(column:string,value:unknown)=>{
      const c=await pool.connect();try{await c.query('begin');await c.query('alter table agar_cdp_operation disable trigger agar_cdp_operation_append_only');await c.query(`update agar_cdp_operation set ${column}=$1::jsonb where id=$2`,[JSON.stringify(value),op.id]);await c.query('alter table agar_cdp_operation enable trigger agar_cdp_operation_append_only');await c.query('commit');}catch(e){await c.query('rollback');throw e;}finally{c.release();}
    };
    try {
      await mutate('response_receipt',{...op.response_receipt,comment:'Unsealed receipt change'});
      await expect(records.create(expert,p.profile,input,key)).rejects.toThrow('immutable audit seal');
      await expect(records.history(expert,p.profile,row.id,{})).rejects.toThrow('immutable audit seal');
      await mutate('response_receipt',op.response_receipt);
      await mutate('after_record',{...op.after_record,status:'paused'});
      await expect(records.create(expert,p.profile,input,key)).rejects.toThrow('immutable audit seal');
      await expect(records.history(expert,p.profile,row.id,{})).rejects.toThrow('immutable audit seal');
    }finally{await mutate('response_receipt',op.response_receipt);await mutate('after_record',op.after_record);}
    expect(await records.create(expert,p.profile,input,key)).toEqual(row);
  });

});
