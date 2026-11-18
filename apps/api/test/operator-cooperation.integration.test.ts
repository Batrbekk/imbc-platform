import { companyPageSchema } from '@imbc/contracts';
import 'reflect-metadata';
import { sql } from 'drizzle-orm';
import { nativeContext, verifyNativeCohort } from './support/native-cohort.js';
import { writeNativeArtifact } from './support/native-artifacts.js';
import { OrganizationsService } from '../src/modules/admin/organizations.service.js';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import { ROLES, cooperationOwnReadSchema, cooperationReviewMarkSchema, type Role } from '@imbc/contracts';
import * as schema from '../src/database/schema/index.js';
import type { Database } from '../src/database/database.module.js';
import { AuditService } from '../src/common/audit.service.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { OperatorCooperationService } from '../src/modules/operator-cooperation/operator-cooperation.service.js';
import {
  OperatorCooperationController,
  OperatorCooperationReviewsController,
} from '../src/modules/operator-cooperation/operator-cooperation.controller.js';
import {
  prepareOperatorCooperationDatabase,
  migrateOperatorCooperation,
} from './support/operator-cooperation-database.js';
import { resetDatabase } from './support/database.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createPreFreshnessFixtureWorkflow as createVerifiedFixtureWorkflow } from './support/pre-freshness-verified-fixture.js';
import { ORGANIZATION_TYPE } from './support/organization-type.js';
import { startHttp, type HttpStand } from './support/http.js';
describe.skipIf(!process.env.TEST_DATABASE_URL)('OPR19/20 IMBC16 explicit cooperation', () => {
  vi.setConfig({ hookTimeout: 90000, testTimeout: 30000 });
  let pool: pg.Pool,
    app: pg.Pool,
    service: OperatorCooperationService,
    g: Awaited<ReturnType<typeof seedSubmissionProfile>>,
    hidden: typeof g,
    workflow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>;
  const actors = {} as Record<Role, AuthUser>;
  let other: AuthUser, colleague: AuthUser, third: AuthUser, unlisted: AuthUser;
  const stands: HttpStand[] = [],
    rn = 'imbc_cooperation_' + randomUUID().replaceAll('-', ''),
    password = randomUUID();
  let roleCreated = false;
  const root = (staff = false, p = g.profile) =>
    '/api/v1/profiles/' + p + '/' + (staff ? 'operator-cooperation-reviews' : 'operator-cooperation');
  async function h(a: AuthUser) {
    const stand = await startHttp({
      controllers: [OperatorCooperationController, OperatorCooperationReviewsController],
      providers: [{ provide: OperatorCooperationService, useValue: service }],
      actors: { [a.role]: a },
    });
    stands.push(stand);
    return stand;
  }
  const write = (stand: HttpStand, path: string, role: Role, body: unknown, key = randomUUID(), method = 'PUT') =>
    fetch(stand.base + path, {
      method,
      headers: {
        origin: 'https://imbc.example.kz',
        'content-type': 'application/json',
        cookie: 'imbc-session=' + role,
        'idempotency-key': key,
      },
      body: JSON.stringify(body),
    });
  const request = async (a = actors.operator, value = true) => {
    const own = await service.own(a, g.profile);
    return service.request(
      a,
      g.profile,
      {
        requested: value,
        expectedRequestId: own.mark?.requestId ?? null,
        expectedUpdatedAt: own.mark?.updatedAt ?? null,
      },
      randomUUID(),
    );
  };
  const decide = async (id: string, value: 'validated' | 'rejected' = 'validated') => {
    const row = await service.read(actors.expert, g.profile, id);
    return service.decide(
      actors.expert,
      g.profile,
      id,
      { requestId: row.requestId, decision: value, expectedDecision: row.decision, expectedDecidedAt: row.decidedAt },
      randomUUID(),
    );
  };
  const counts = async () =>
    (
      await pool.query(
        "select(select count(*)::int from works_with_mark)m,(select count(*)::int from works_with_mark_change)op,(select count(*)::int from audit_entries where action like 'works_with.%')audit",
      )
    ).rows[0];
  beforeAll(async () => {
    const u = new URL(process.env.TEST_DATABASE_URL!);
    if (u.hostname !== '127.0.0.1' || u.port !== String(nativeContext().port) || u.pathname !== '/imbc_auth_test')
      throw Error('Verified disposable native cooperation fixture required');
    pool = new pg.Pool({ connectionString: u.href, max: 8 });
    await resetDatabase(pool);
    await prepareOperatorCooperationDatabase(pool);
    g = await seedSubmissionProfile(pool);
    hidden = await seedSubmissionProfile(pool);
    const imbc = (await pool.query("select id from organizations where type='imbc'")).rows[0].id;
    for (const role of ROLES) {
      const org =
        role === 'operator'
          ? (await pool.query("select id from organizations where name='NCOC'and type='operator'")).rows[0].id
          : ORGANIZATION_TYPE[role] === 'imbc'
            ? imbc
            : (
                await pool.query('insert into organizations(name,type)values($1,$2)returning id', [
                  'Cooperation ' + role,
                  ORGANIZATION_TYPE[role],
                ])
              ).rows[0].id;
      const row = (
        await pool.query(
          "insert into user_accounts(organization_id,email,role,state,full_name)values($1,$2,$3,'active',$4)returning id",
          [org, randomUUID() + '@cooperation.local', role, 'Fixture ' + role],
        )
      ).rows[0];
      actors[role] = {
        id: row.id,
        organizationId: org,
        organizationType: ORGANIZATION_TYPE[role],
        role,
        email: role + '@cooperation.local',
        fullName: 'Fixture ' + role,
        locale: 'en',
      };
    }
    async function operator(org: string, name: string) {
      const row = (
        await pool.query(
          "insert into user_accounts(organization_id,email,role,state,full_name)values($1,$2,'operator','active',$3)returning id",
          [org, randomUUID() + '@cooperation.local', name],
        )
      ).rows[0];
      return { ...actors.operator, id: row.id, organizationId: org, fullName: name };
    }
    colleague = await operator(actors.operator.organizationId, 'Colleague');
    other = await operator(
      (await pool.query("select id from organizations where name='TCO'and type='operator'")).rows[0].id,
      'Other private user',
    );
    third = await operator(
      (await pool.query("select id from organizations where name='KPO'and type='operator'")).rows[0].id,
      'Third private user',
    );
    const old = (
      await pool.query(
        "insert into works_with_marks(operator_org_id,profile_id,works_with,state,requested_by)values($1,$2,true,'validated',$3)returning to_jsonb(works_with_marks)row",
        [actors.operator.organizationId, g.profile, actors.operator.id],
      )
    ).rows[0].row;
    const excessive = (
      await pool.query(
        "insert into organizations(name,type,is_major_operator)values('Excess legacy major','operator',true)returning id",
      )
    ).rows[0].id;
    await expect(migrateOperatorCooperation(pool)).rejects.toMatchObject({
      cause: { code: '23514', constraint: 'major_operator_limit' },
    });
    expect((await pool.query("select to_regclass('public.works_with_mark')t")).rows[0].t).toBeNull();
    await pool.query('update organizations set is_major_operator=false where id=$1', [excessive]);
    unlisted = await operator(excessive, 'Unlisted operator');
    await pool.query("update organizations set name='NCOC altered legacy'where id=$1", [
      actors.operator.organizationId,
    ]);
    await expect(migrateOperatorCooperation(pool)).rejects.toMatchObject({
      cause: { constraint: 'canonical_major_operator_bootstrap' },
    });
    await pool.query("update organizations set name='NCOC'where id=$1", [actors.operator.organizationId]);
    const alias = (await pool.query("insert into organizations(name,type)values(' ncoc ','operator')returning id"))
      .rows[0].id;
    await expect(migrateOperatorCooperation(pool)).rejects.toMatchObject({
      cause: { constraint: 'canonical_major_operator_bootstrap' },
    });
    await pool.query('delete from organizations where id=$1', [alias]);
    await pool.query('update organizations set is_major_operator=false where id=$1', [actors.operator.organizationId]);
    await pool.query('update organizations set is_major_operator=true where id=$1', [excessive]);
    await expect(migrateOperatorCooperation(pool)).rejects.toMatchObject({
      cause: { constraint: 'major_operator_not_canonical' },
    });
    await pool.query('update organizations set is_major_operator=false where id=$1', [excessive]);
    await pool.query('update organizations set is_major_operator=true where id=$1', [actors.operator.organizationId]);

    await migrateOperatorCooperation(pool);
    expect(
      (await pool.query('select to_jsonb(w)row from works_with_marks w where id=$1', [old.id])).rows[0].row,
    ).toEqual(old);
    await migrateOperatorCooperation(pool);
    expect((await counts()).m).toBe(0);
    workflow = await createVerifiedFixtureWorkflow(pool);
    await workflow.verify(g);
    await workflow.green(g);
    await pool.query(`create role ${pg.escapeIdentifier(rn)}login password ${pg.escapeLiteral(password)}`);
    roleCreated = true;
    await applyAppRoleGrants(pool, rn);
    u.username = rn;
    u.password = password;
    app = new pg.Pool({ connectionString: u.href, max: 8 });
    service = new OperatorCooperationService(
      app,
      new AuditService(drizzle(app, { schema, casing: 'snake_case' }) as Database),
    );
  });
  afterAll(async () => {
    for (const stand of stands) await stand.close();
    await app?.end();
    await workflow?.close();
    if (roleCreated) {
      await pool.query(`drop owned by ${pg.escapeIdentifier(rn)}`);
      await pool.query(`drop role ${pg.escapeIdentifier(rn)}`);
    }
    await pool?.end();
  });
  it('six-role native HTTP reads, writes, decision secrecy and director readonly', async () => {
    for (const role of ROLES) {
      const stand = await h(actors[role]),
        own = await stand.get(root(), role),
        staff = await stand.get(root(true), role);
      expect(own.status).toBe(role === 'operator' ? 200 : 403);
      expect(staff.status).toBe(['expert', 'director'].includes(role) ? 200 : 403);
      if (role === 'operator') expect(cooperationOwnReadSchema.parse(await own.json()).mark).toBeNull();
      if (role !== 'operator')
        expect(
          (await write(stand, root(), role, { requested: true, expectedRequestId: null, expectedUpdatedAt: null }))
            .status,
        ).toBe(403);
    }
    const r = await request();
    const dh = await h(actors.director);
    expect(
      (
        await write(
          dh,
          root(true) + '/' + r.id + '/decision',
          'director',
          { requestId: r.requestId, decision: 'validated', expectedDecision: 'waiting', expectedDecidedAt: null },
          randomUUID(),
          'POST',
        )
      ).status,
    ).toBe(403);
  });
  it('first pending is not counted; validation counts only major organizations', async () => {
    await pool.query('update organizations set is_major_operator=true where id=$1', [actors.operator.organizationId]);
    const r = (await service.own(actors.operator, g.profile)).mark!;
    expect(r.confirmed).toBeNull();
    expect((await service.own(actors.operator, g.profile)).confirmedMajorCount).toBe(0);
    await decide(r.id);
    expect((await service.own(actors.operator, g.profile)).confirmedMajorCount).toBe(1);
    const theirs = await request(other);
    expect((await service.own(actors.operator, g.profile)).confirmedMajorCount).toBe(1);
    await decide(theirs.id);
    expect((await service.own(actors.operator, g.profile)).confirmedMajorCount).toBe(2);
    await pool.query('update organizations set is_major_operator=false where id=$1', [other.organizationId]);
    expect((await service.own(actors.operator, g.profile)).confirmedMajorCount).toBe(1);
    await pool.query('update organizations set is_major_operator=true where id=$1', [other.organizationId]);
  });
  it('pending removal and rejected removal retain last confirmed yes and count', async () => {
    const r = await request(actors.operator, false);
    expect(r).toMatchObject({ requested: false, confirmed: true, pending: true });
    expect((await service.own(actors.operator, g.profile)).confirmedMajorCount).toBe(2);
    const rejected = await decide(r.id, 'rejected');
    expect(rejected).toMatchObject({ requested: false, confirmed: true, pending: false, decision: 'rejected' });
    expect((await service.own(actors.operator, g.profile)).confirmedMajorCount).toBe(2);
    const pending = await request(actors.operator, false);
    await decide(pending.id);
    expect((await service.own(actors.operator, g.profile)).confirmedMajorCount).toBe(1);
  });
  it('own projection never exposes foreign names/verdicts and unique organization not users determines mark/count', async () => {
    const own = await service.own(colleague, g.profile);
    expect(own.mark?.operatorOrganizationId).toBe(actors.operator.organizationId);
    expect(JSON.stringify(own)).not.toContain('Other private');
    expect(own.mark).not.toHaveProperty('decision');
    expect(own.mark).not.toHaveProperty('decidedBy');
    await request(colleague, true);
    await decide(own.mark!.id);
    expect((await service.own(actors.operator, g.profile)).confirmedMajorCount).toBe(2);
    expect(
      (
        await pool.query(
          'select count(*)::int n from works_with_mark where profile_id=$1 and operator_organization_id=$2',
          [g.profile, actors.operator.organizationId],
        )
      ).rows[0].n,
    ).toBe(1);
    expect(
      (await service.list(actors.director, g.profile, {})).items.some((x) => x.operatorOrganizationName === 'TCO'),
    ).toBe(true);
  });
  it('request and verdict replay return original receipts after later changes, no duplicate audit', async () => {
    const own = await service.own(actors.operator, g.profile),
      b = { requested: false, expectedRequestId: own.mark!.requestId, expectedUpdatedAt: own.mark!.updatedAt },
      key = randomUUID(),
      first = await service.request(actors.operator, g.profile, b, key),
      body = { requestId: first.requestId, decision: 'rejected', expectedDecision: 'waiting', expectedDecidedAt: null },
      dk = randomUUID(),
      d = await service.decide(actors.expert, g.profile, first.id, body, dk);
    await request(actors.operator, true);
    const before = await counts();
    expect(await service.request(actors.operator, g.profile, b, key)).toEqual(first);
    expect(await service.decide(actors.expert, g.profile, first.id, body, dk)).toEqual(d);
    expect(await counts()).toEqual(before);
    await expect(service.request(actors.operator, g.profile, { ...b, requested: true }, key)).rejects.toMatchObject({
      code: 'conflict',
    });
  });
  it('concurrent same-key request is one mark/change; competing cursor or stale decision conflicts', async () => {
    const own = await service.own(actors.operator, g.profile),
      b = { requested: false, expectedRequestId: own.mark!.requestId, expectedUpdatedAt: own.mark!.updatedAt },
      key = randomUUID(),
      before = await counts(),
      results = await Promise.all([
        service.request(actors.operator, g.profile, b, key),
        service.request(actors.operator, g.profile, b, key),
      ]);
    expect(results[0]).toEqual(results[1]);
    expect((await counts()).op).toBe(before.op + 1);
    await expect(service.request(colleague, g.profile, b, randomUUID())).rejects.toMatchObject({ code: 'conflict' });
    const old = await service.read(actors.expert, g.profile, results[0]!.id),
      next = await request();
    await expect(
      service.decide(
        actors.expert,
        g.profile,
        next.id,
        {
          requestId: old.requestId,
          decision: 'validated',
          expectedDecision: old.decision,
          expectedDecidedAt: old.decidedAt,
        },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ code: 'conflict' });
  });
  it('paged immutable history preserves request and verdict snapshots plus opaque cursor scope', async () => {
    const r = (await service.own(actors.operator, g.profile)).mark!,
      first = await service.history(actors.director, g.profile, r.id, { limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const next = await service.history(actors.expert, g.profile, r.id, { beforeId: first.nextCursor!, limit: 2 });
    expect(next.items.every((x) => !first.items.some((y) => y.id === x.id))).toBe(true);
    expect(first.items[0]!.after.requestId).toBe(r.requestId);
    await expect(service.history(actors.expert, g.profile, r.id, { beforeId: randomUUID() })).rejects.toMatchObject({
      code: 'not_found',
    });
  });
  it('fresh policy/org/type/account changes refuse actual cached sessions and cannot leak staff lists', async () => {
    const stand = await h(actors.operator);
    await pool.query("update policy_rule set effect='deny' where role='operator'and action='operator_marks.write'");
    try {
      expect((await stand.get(root(), 'operator')).status).toBe(403);
    } finally {
      await pool.query("update policy_rule set effect='allow'where role='operator'and action='operator_marks.write'");
    }
    const ordinaryStand = await h(unlisted);
    await pool.query("update organizations set type='observer'where id=$1", [unlisted.organizationId]);
    try {
      expect((await ordinaryStand.get(root(), 'operator')).status).toBe(403);
    } finally {
      await pool.query("update organizations set type='operator'where id=$1", [unlisted.organizationId]);
    }
    await pool.query("update user_accounts set state='blocked'where id=$1", [actors.expert.id]);
    try {
      await expect(service.list(actors.expert, g.profile, {})).rejects.toMatchObject({ code: 'forbidden' });
    } finally {
      await pool.query("update user_accounts set state='active'where id=$1", [actors.expert.id]);
    }
  });
  it('wrong/non-visible/deleted manufacturer and foreign mark remain opaque', async () => {
    const r = (await service.own(actors.operator, g.profile)).mark!;
    await expect(service.own(actors.operator, hidden.profile)).rejects.toMatchObject({ code: 'not_found' });
    await expect(service.read(actors.expert, hidden.profile, r.id)).rejects.toMatchObject({ code: 'not_found' });
    await expect(service.list(actors.expert, randomUUID(), {})).rejects.toMatchObject({ code: 'not_found' });
    await expect(pool.query('delete from manufacturer_profile where id=$1', [g.profile])).rejects.toBeDefined();
  });
  it('native guards prevent unaudited changes, forged current actor, deletion/history tamper', async () => {
    const r = (await service.own(actors.operator, g.profile)).mark!,
      before = await counts();
    await expect(app.query('update works_with_mark set confirmed=false where id=$1', [r.id])).rejects.toMatchObject({
      code: '23514',
    });
    await expect(app.query('delete from works_with_mark where id=$1', [r.id])).rejects.toMatchObject({ code: '42501' });
    await expect(app.query('update works_with_mark_change set response_receipt=after_record')).rejects.toMatchObject({
      code: '42501',
    });
    expect(await counts()).toEqual(before);
  });
  it('author organization move preserves original history but old session has no access', async () => {
    const r = (await service.own(actors.operator, g.profile)).mark!,
      history = await service.history(actors.director, g.profile, r.id, {});
    await pool.query('update user_accounts set organization_id=$1 where id=$2', [
      other.organizationId,
      actors.operator.id,
    ]);
    try {
      await expect(service.own(actors.operator, g.profile)).rejects.toMatchObject({ code: 'forbidden' });
      expect(await service.history(actors.director, g.profile, r.id, {})).toEqual(history);
    } finally {
      await pool.query('update user_accounts set organization_id=$1 where id=$2', [
        actors.operator.organizationId,
        actors.operator.id,
      ]);
    }
  });
  it('fresh canonical catalog count/filter agrees after decision and major-organisation changes', async () => {
    const { CatalogService } = await import('../src/modules/catalog/catalog.service.js'),
      { catalogFilterSchema } = await import('@imbc/contracts'),
      db = drizzle(app, { schema, casing: 'snake_case' }) as Database,
      catalog = new CatalogService(db, {} as never);
    const before = await service.own(actors.operator, g.profile),
      r = await request(actors.operator, false);
    const pending = await catalog.search(
      catalogFilterSchema.parse({ worksWith: String(before.confirmedMajorCount) }),
      'visible',
    );
    expect(pending.items.find((x) => x.profileId === g.profile)?.worksWithCount).toBe(before.confirmedMajorCount);
    await decide(r.id);
    const current = await service.own(actors.operator, g.profile),
      page = await catalog.search(
        catalogFilterSchema.parse({ worksWith: String(current.confirmedMajorCount) }),
        'visible',
      );
    expect(page.items.find((x) => x.profileId === g.profile)?.worksWithCount).toBe(current.confirmedMajorCount);
    expect(JSON.stringify(page)).not.toContain('Other private');
  });
  it('actual current actor-row lock wait observes policy/role change before business write', async () => {
    const own = await service.own(actors.operator, g.profile),
      body = { requested: true, expectedRequestId: own.mark!.requestId, expectedUpdatedAt: own.mark!.updatedAt },
      before = await counts(),
      locker = await pool.connect();
    await locker.query('begin');
    await locker.query('select id from user_accounts where id=$1 for update', [actors.operator.id]);
    const pending = service.request(actors.operator, g.profile, body, randomUUID());
    const wait = await pool.query(
      "select count(*)::int n from pg_stat_activity where usename=$1 and wait_event_type='Lock'",
      [rn],
    );
    if (!wait.rows[0].n) await new Promise((r) => setTimeout(r, 25));
    await locker.query("update user_accounts set state='blocked' where id=$1", [actors.operator.id]);
    await locker.query('commit');
    locker.release();
    try {
      await expect(pending).rejects.toMatchObject({ code: 'forbidden' });
      expect(await counts()).toEqual(before);
    } finally {
      await pool.query("update user_accounts set state='active'where id=$1", [actors.operator.id]);
    }
  });
  it('actual lost request COMMIT acknowledgement replays original receipt after subsequent changes', async () => {
    const failure = Error('Lost cooperation COMMIT ACK'),
      wrapped = {
        connect: async () => {
          const c = await app.connect(),
            q = c.query,
            release = c.release;
          let once = false;
          c.query = ((...args: unknown[]) => {
            const result = Reflect.apply(q, c, args),
              first = args[0],
              text = typeof first === 'string' ? first : (first as { text?: string })?.text;
            if (!once && text?.trim().toLowerCase() === 'commit') {
              once = true;
              return Promise.resolve(result).then(() => {
                throw failure;
              });
            }
            return result;
          }) as typeof c.query;
          c.release = (...args) => {
            c.query = q;
            c.release = release;
            Reflect.apply(release, c, args);
          };
          return c;
        },
      } as pg.Pool,
      uncertain = new OperatorCooperationService(
        wrapped,
        new AuditService(drizzle(app, { schema, casing: 'snake_case' }) as Database),
      ),
      own = await service.own(actors.operator, g.profile),
      body = { requested: true, expectedRequestId: own.mark!.requestId, expectedUpdatedAt: own.mark!.updatedAt },
      key = randomUUID();
    await expect(uncertain.request(actors.operator, g.profile, body, key)).rejects.toBeDefined();
    const receipt = (
      await pool.query('select response_receipt from works_with_mark_change where actor_id=$1 and idempotency_key=$2', [
        actors.operator.id,
        key,
      ])
    ).rows[0].response_receipt;
    await request(actors.operator, false);
    const before = await counts();
    expect(await service.request(actors.operator, g.profile, body, key)).toEqual(receipt);
    expect(await counts()).toEqual(before);
  });
  it('same SME request/decision key replay remains exact after an actual lost acknowledgement and later verdict', async () => {
    const r = await request(),
      row = await service.read(actors.expert, g.profile, r.id),
      body = {
        requestId: row.requestId,
        decision: 'validated',
        expectedDecision: row.decision,
        expectedDecidedAt: row.decidedAt,
      },
      key = randomUUID(),
      wrapped = {
        connect: async () => {
          const c = await app.connect(),
            q = c.query,
            release = c.release;
          let once = false;
          c.query = ((...args: unknown[]) => {
            const result = Reflect.apply(q, c, args),
              first = args[0],
              text = typeof first === 'string' ? first : (first as { text?: string })?.text;
            if (!once && text?.trim().toLowerCase() === 'commit') {
              once = true;
              return Promise.resolve(result).then(() => {
                throw Error('Lost decision ACK');
              });
            }
            return result;
          }) as typeof c.query;
          c.release = (...args) => {
            c.query = q;
            c.release = release;
            Reflect.apply(release, c, args);
          };
          return c;
        },
      } as pg.Pool;
    await expect(
      new OperatorCooperationService(
        wrapped,
        new AuditService(drizzle(app, { schema, casing: 'snake_case' }) as Database),
      ).decide(actors.expert, g.profile, r.id, body, key),
    ).rejects.toBeDefined();
    const receipt = (
      await pool.query('select response_receipt from works_with_mark_change where actor_id=$1 and idempotency_key=$2', [
        actors.expert.id,
        key,
      ])
    ).rows[0].response_receipt;
    await decide(r.id, 'rejected');
    expect(await service.decide(actors.expert, g.profile, r.id, body, key)).toEqual(receipt);
  });

  it('all three seeded majors produce the same raw count in own, staff, company and filter projections', async () => {
    for (const a of [actors.operator, other, third]) await decide((await request(a, true)).id);
    const own = await service.own(actors.operator, g.profile),
      staff = await service.list(actors.director, g.profile, {});
    expect(own.confirmedMajorCount).toBe(3);
    expect(staff.confirmedMajorCount).toBe(3);
    const { CatalogService } = await import('../src/modules/catalog/catalog.service.js'),
      { catalogFilterSchema } = await import('@imbc/contracts'),
      db = drizzle(app, { schema, casing: 'snake_case' }) as Database,
      c = new CatalogService(db, {} as never);
    const page = await c.search(catalogFilterSchema.parse({ worksWith: '3' }), 'visible');
    expect(page.items.find((x) => x.profileId === g.profile)?.worksWithCount).toBe(3);
    expect(companyPageSchema.parse(await c.company(g.profile, 'operator', actors.operator)).worksWithCount).toBe(3);
  });
  it('admin promotion cannot replace a demoted canonical identity even while a slot is vacant', async () => {
    const { OrganizationsService } = await import('../src/modules/admin/organizations.service.js'),
      admin = new OrganizationsService(
        drizzle(app, { schema, casing: 'snake_case' }) as Database,
        new AuditService(drizzle(app, { schema, casing: 'snake_case' }) as Database),
      );
    await pool.query('update organizations set is_major_operator=false where id=$1', [third.organizationId]);
    const ordinary = await admin.create(actors.administrator, {
        name: 'Fourth ordinary A',
        type: 'operator',
        isMajorOperator: false,
      }),
      result = await Promise.allSettled([
        admin.setMajorOperator(actors.administrator, third.organizationId, true),
        admin.setMajorOperator(actors.administrator, ordinary.organization.id, true),
      ]);
    expect(result.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(result.filter((x) => x.status === 'rejected').map((x) => (x as PromiseRejectedResult).reason.code)).toEqual([
      'major_operator_not_canonical',
    ]);
    expect((await pool.query('select count(*)::int n from organizations where is_major_operator')).rows[0].n).toBe(3);
    await expect(
      admin.create(actors.administrator, { name: 'Forbidden ordinary major', type: 'operator', isMajorOperator: true }),
    ).rejects.toMatchObject({ status: 409, code: 'major_operator_not_canonical' });
  });
  it('native direct and bulk changes cannot bypass three-major invariant or alter its serialization row', async () => {
    const fourth = (
      await pool.query("insert into organizations(name,type)values('Native ordinary fourth','operator')returning id")
    ).rows[0].id;
    await expect(
      app.query('update organizations set is_major_operator=true where id=$1', [fourth]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'major_operator_not_canonical' });
    await expect(
      pool.query(
        "insert into organizations(name,type,is_major_operator)values('Bulk major1','operator',true),('Bulk major2','operator',true)",
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'major_operator_not_canonical' });
    expect(
      (await pool.query("select count(*)::int n from organizations where name like 'Bulk major%'")).rows[0].n,
    ).toBe(0);
    await expect(app.query('update major_operator_set_guard set revision=0')).rejects.toMatchObject({ code: '42501' });
    await expect(
      app.query(
        "update canonical_major_operator set organization_id=$1where code='NCOC'".replace('$1where', '$1 where'),
        [fourth],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(pool.query("update canonical_major_operator set source_revision='tampered'")).rejects.toMatchObject({
      code: '23514',
    });
    expect((await pool.query('select count(*)::int n from organizations where is_major_operator')).rows[0].n).toBe(3);
  });
  it('independent canonical promotions serialize and stale repeatable-read cannot change the current set', async () => {
    await pool.query('update organizations set is_major_operator=false where id=any($1::uuid[])', [
      [other.organizationId, third.organizationId],
    ]);
    const result = await Promise.allSettled(
      [other.organizationId, third.organizationId].map((id) =>
        app.query('update organizations set is_major_operator=true where id=$1', [id]),
      ),
    );
    expect(result.every((x) => x.status === 'fulfilled')).toBe(true);
    await pool.query('update organizations set is_major_operator=false where id=$1', [third.organizationId]);
    const old = await app.connect();
    await old.query('begin isolation level repeatable read');
    await old.query('select count(*) from organizations where is_major_operator');
    await pool.query('update organizations set is_major_operator=true where id=$1', [third.organizationId]);
    try {
      await expect(
        old.query('update organizations set is_major_operator=true where id=$1', [actors.operator.organizationId]),
      ).rejects.toMatchObject({ code: '40001' });
    } finally {
      await old.query('rollback');
      old.release();
    }
    expect((await pool.query('select count(*)::int n from organizations where is_major_operator')).rows[0].n).toBe(3);
  });
  it('actual admin HTTP creation/promotion limit returns409 and fresh policy denial preserves all rows', async () => {
    const { OrganizationsService } = await import('../src/modules/admin/organizations.service.js'),
      { OrganizationsController } = await import('../src/modules/admin/organizations.controller.js'),
      admin = new OrganizationsService(
        drizzle(app, { schema, casing: 'snake_case' }) as Database,
        new AuditService(drizzle(app, { schema, casing: 'snake_case' }) as Database),
      ),
      stand = await startHttp({
        controllers: [OrganizationsController],
        providers: [{ provide: OrganizationsService, useValue: admin }],
        actors,
      });
    stands.push(stand);
    const create = await stand.send('POST', '/api/v1/admin/organizations', 'administrator', {
      name: 'HTTP fourth major',
      type: 'operator',
      isMajorOperator: true,
    });
    expect(create.status).toBe(409);
    expect(((await create.json()) as { code: string }).code).toBe('major_operator_not_canonical');
    const normal = await stand.send('POST', '/api/v1/admin/organizations', 'administrator', {
      name: 'HTTP ordinary fourth',
      type: 'operator',
      isMajorOperator: false,
    });
    expect(normal.status).toBe(201);
    const id = ((await normal.json()) as { organization: { id: string } }).organization.id,
      promote = await stand.send('PUT', '/api/v1/admin/organizations/' + id + '/major-operator', 'administrator', {
        isMajorOperator: true,
      });
    expect(promote.status).toBe(409);
    expect(((await promote.json()) as { code: string }).code).toBe('major_operator_not_canonical');
    await pool.query("update policy_rule set effect='deny'where role='administrator'and action='accounts.manage'");
    try {
      await expect(admin.setMajorOperator(actors.administrator, third.organizationId, false)).rejects.toMatchObject({
        code: 'forbidden',
      });
    } finally {
      await pool.query("update policy_rule set effect='allow'where role='administrator'and action='accounts.manage'");
    }
    expect((await pool.query('select count(*)::int n from organizations where is_major_operator')).rows[0].n).toBe(3);
  });
  it('durable canonical IDs survive display rename and reject reserved alias spoof or type reassignment', async () => {
    const before = await service.history(
        actors.director,
        g.profile,
        (await service.own(actors.operator, g.profile)).mark!.id,
        {},
      ),
      registry = (await pool.query('select code,organization_id from canonical_major_operator order by code')).rows,
      countsBefore = (await service.own(actors.operator, g.profile)).confirmedMajorCount;
    await pool.query("update organizations set name='NCOC renamed display'where id=$1", [
      actors.operator.organizationId,
    ]);
    try {
      expect((await service.own(actors.operator, g.profile)).confirmedMajorCount).toBe(countsBefore);
      expect(
        await service.history(actors.director, g.profile, (await service.own(actors.operator, g.profile)).mark!.id, {}),
      ).toEqual(before);
      await expect(pool.query("insert into organizations(name,type)values(' NCOC ','operator')")).rejects.toMatchObject(
        { code: '23514', constraint: 'canonical_major_operator_alias' },
      );
      await expect(
        pool.query("update organizations set type='observer'where id=$1", [actors.operator.organizationId]),
      ).rejects.toMatchObject({ code: '23514', constraint: 'major_operator_not_canonical' });
      const { OrganizationsService } = await import('../src/modules/admin/organizations.service.js'),
        admin = new OrganizationsService(
          drizzle(app, { schema, casing: 'snake_case' }) as Database,
          new AuditService(drizzle(app, { schema, casing: 'snake_case' }) as Database),
        );
      await expect(
        admin.create(actors.administrator, { name: 'NCOC', type: 'operator', isMajorOperator: false }),
      ).rejects.toMatchObject({ code: 'organization_exists' });
      await admin.setMajorOperator(actors.administrator, actors.operator.organizationId, false);
      await admin.setMajorOperator(actors.administrator, actors.operator.organizationId, true);
      expect((await service.own(actors.operator, g.profile)).confirmedMajorCount).toBe(countsBefore);
      expect(
        (await pool.query('select code,organization_id from canonical_major_operator order by code')).rows,
      ).toEqual(registry);
    } finally {
      await pool.query("update organizations set name='NCOC'where id=$1", [actors.operator.organizationId]);
    }
  });
  for (const phase of ['audit', 'seal', 'row'])
    it('atomic ' + phase + ' rollback leaves count/audit/receipt unchanged', async () => {
      const before = await counts(),
        spy = vi
          .spyOn(service as unknown as { mutationHook: (p: string, tx: Database) => Promise<void> }, 'mutationHook')
          .mockImplementation(async (p) => {
            if (p === phase) throw Error('Cooperation rollback');
          });
      try {
        await expect(request()).rejects.toThrow('Cooperation rollback');
      } finally {
        spy.mockRestore();
      }
      expect(await counts()).toEqual(before);
    });

  describe('original Astra canonical membership controls', () => {
    let db: Database, actor: AuthUser, ncoc: string;
    const observed: unknown[] = [];
    const rollback = Error('Deliberate own fixture rollback');
    const facts = async () =>
      (
        await pool.query(
          `select jsonb_build_object('org',(select md5(coalesce(string_agg(to_jsonb(o)::text,'|' order by id),''))from organizations o),'guard',(select to_jsonb(g)from major_operator_set_guard g),'audit',(select count(*)from audit_entries),'marks',(select count(*)from works_with_mark),'changes',(select count(*)from works_with_mark_change))facts`,
        )
      ).rows[0].facts;
    beforeAll(async () => {
      await verifyNativeCohort(pool);
      db = drizzle(pool, { schema, casing: 'snake_case' }) as Database;
      actor = (
        await pool.query(
          `select a.id,a.organization_id "organizationId",o.type "organizationType",a.role,a.email,a.full_name "fullName",a.locale from user_accounts a join organizations o on o.id=a.organization_id where a.role='administrator'and a.state='active' limit1`.replace(
            'limit1',
            'limit 1',
          ),
        )
      ).rows[0];
      ncoc = (await pool.query("select id from organizations where name='NCOC'and is_major_operator")).rows[0].id;
    });
    afterAll(() =>
      writeNativeArtifact('cooperation-canonical-identity.json', JSON.stringify(observed, null, 2) + '\n'),
    );
    async function trial(kind: 'full' | 'raw' | 'service') {
      const before = await facts();
      let result: unknown;
      try {
        await db.transaction(async (raw) => {
          const tx = raw as unknown as Database;
          const service = new OrganizationsService(tx, new AuditService(tx));
          const ordinary = (
            await tx.execute<{ id: string }>(
              sql`insert into organizations(name,type,is_major_operator)values(${'Astra ordinary ' + kind},'operator',false)returning id`,
            )
          ).rows[0]!.id;
          if (kind !== 'full') await service.setMajorOperator(actor, ncoc, false);
          try {
            if (kind === 'service') {
              const response = await service.setMajorOperator(actor, ordinary, true);
              result = { rejected: false, returnedMajor: response.organization.isMajorOperator };
            } else {
              await tx.execute(sql`update organizations set is_major_operator=true where id=${ordinary}`);
              result = { rejected: false };
            }
          } catch (e) {
            const x = e as { code?: string; cause?: { code?: string; constraint?: string } };
            result = { rejected: true, code: x.code ?? x.cause?.code, constraint: x.cause?.constraint };
          }
          throw rollback;
        });
      } catch (e) {
        if (e !== rollback) throw e;
      }
      const after = await facts();
      observed.push({ kind, result, rollbackPreserved: JSON.stringify(before) === JSON.stringify(after) });
      expect(after).toEqual(before);
      return result as { rejected: boolean; returnedMajor?: boolean };
    }
    it('control: three occupied canonical slots reject a fourth ordinary major', async () => {
      expect((await trial('full')).rejected).toBe(true);
    });
    it('canonical identity: vacant slot must not let raw SQL replace NCOC with ordinary organisation', async () => {
      expect((await trial('raw')).rejected).toBe(true);
    });
    it('canonical identity: actual admin service must reject ordinary promotion after NCOC demotion', async () => {
      expect((await trial('service')).rejected).toBe(true);
    });
  });
});
