import "reflect-metadata";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import nodemailer from "nodemailer";
import pg from "pg";
import { PgBoss } from "pg-boss";
import { drizzle } from "drizzle-orm/node-postgres";
import { beforeAll, afterAll, it, describe, expect, vi } from "vitest";
import { RELEASE_POLICY_RULES, ROLES, type Role } from "@imbc/contracts";
import * as schema from "../src/database/schema/index.js";
import type { Env } from "../src/config/env.js";
import type { Database } from "../src/database/database.module.js";
import type { AuthUser } from "../src/modules/auth/auth.types.js";
import { SessionService } from "../src/modules/auth/session.service.js";
import { AuditService } from "../src/common/audit.service.js";
import { applyReleasePolicyRules } from "../src/database/policy-data.js";
import { applyAppRoleGrants } from "../src/database/app-role.js";
import { OperatorRequestsService } from "../src/modules/operator-requests/operator-requests.service.js";
import * as controllers from "../src/modules/operator-requests/operator-requests.controller.js";
import { resetDatabase } from "./support/database.js";
import { expectCurrentPolicyUpgrade, type StoredPolicy } from "./support/policy-upgrade.js";
import { writeNativeArtifact } from "./support/native-artifacts.js";
import { assertNativeMailpit, assertNativeTestUrl } from "./support/native-cohort.js";
import {
  prepareOperatorRequestsDatabase,
  migrateOperatorRequests,
  REQUESTS_RELEASE_ONE_BOUND,
} from "./support/operator-requests-database.js";
import { seedSubmissionProfile } from "./support/profile-submit.js";
import { createVerifiedFixtureWorkflow } from "./support/verified-fixture.js";
import { ORGANIZATION_TYPE } from "./support/organization-type.js";
import { startHttp, type HttpStand } from "./support/http.js";
import { QUEUES } from "../src/jobs/queues.js";
// Drizzle wraps native PG errors; expose their SQLSTATE/constraint for exact causal assertions only.
function nativeRequestError(error: unknown): unknown {
  let current = error;
  const seen = new Set<object>();
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    if ("code" in current && typeof current.code === "string") return current;
    current = "cause" in current ? current.cause : undefined;
  }
  return error;
}
const uuid = () => randomUUID();
describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "OPR25–30 IMBC17/18 Requests across the historical Release 1 boundary on the current journal",
  () => {
    vi.setConfig({ hookTimeout: 120000, testTimeout: 30000 });
    let smtpUrl: string, mailpitUrl: string;
    let pool: pg.Pool,
      app: pg.Pool,
      boss: PgBoss,
      s: OperatorRequestsService,
      g: Awaited<ReturnType<typeof seedSubmissionProfile>>,
      hidden: typeof g,
      workflow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>,
      colleague: AuthUser;
    const actors = {} as Record<Role, AuthUser>,
      stands: HttpStand[] = [],
      rn = "imbc_requests_" + uuid().replaceAll("-", ""),
      pw = uuid();
    let roleCreated = false;
    const legacy: Record<string, unknown>[] = [];
    let originalPolicies: StoredPolicy[];
    let firstRelease: StoredPolicy[];
    let accountTruncateDenial = "NDA evidence and links are append-only";
    const counts = async () =>
      (
        await pool.query(
          "select(select count(*)::int from imbc_request)i,(select count(*)::int from operator_request)m,(select count(*)::int from request_operation)o,(select count(*)::int from request_notification_outbox)n,(select count(*)::int from pgboss_auth_test.job where name='notify'and data->'related'->>'type'='request_operation')j,(select count(*)::int from audit_entries where outcome='ok'and(action like 'imbc_request.%'or action like 'operator_request.%'))a",
        )
      ).rows[0];
    const sendImbc = (
      body: unknown = {
        subject: "Fixture subject",
        message: "Fixture message",
        profileId: null,
      },
      key = uuid(),
    ) => s.create(actors.operator, "imbc_request", body, key);
    const sendMfg = (key = uuid()) =>
      s.create(
        actors.operator,
        "operator_request",
        { sectionKind: "products", freeText: "Fixture ask" },
        key,
        g.profile,
      );
    const reply = (id: string, at: string, key = uuid()) =>
      s.answer(
        actors.manufacturer,
        "operator_request",
        id,
        { reply: "Fixture reply", expectedUpdatedAt: at },
        key,
      );
    function requestsTransport() {
      const transport = nodemailer.createTransport(smtpUrl);
      const sendMail = transport.sendMail.bind(transport);
      // This assertion also surrounds writes through transport spies in the overlap tests.
      transport.sendMail = ((options: { to?: unknown }, ...rest: unknown[]) => {
        expect(options.to).toMatch(/\.local$/);
        return Reflect.apply(sendMail, transport, [options, ...rest]);
      }) as typeof transport.sendMail;
      return transport;
    }
    async function clearRequestsMail() {
      expect((await fetch(mailpitUrl + '/api/v1/messages', {
        method: 'DELETE', signal: AbortSignal.timeout(5_000),
      })).ok).toBe(true);
    }
    const migrations = async () => (await pool.query<{ hash: string; created_at: string }>(
      'select hash,created_at from drizzle.__drizzle_migrations order by id',
    )).rows;
    const policies = async () => (await pool.query<{ value: StoredPolicy[] }>(
      'select jsonb_agg(to_jsonb(p) order by role,data_class,action,condition) value from policy_rule p',
    )).rows[0]!.value;
    const legacyEvidence = async () => (await pool.query(`select
      (select jsonb_agg(to_jsonb(c) order by source_table,source_id) from request_legacy_capture c) captures,
      (select jsonb_agg(to_jsonb(m) order by source_table,source_id) from request_legacy_mapping m) mappings`
    )).rows[0];
    beforeAll(async () => {
      const u = new URL(assertNativeTestUrl(process.env.TEST_DATABASE_URL));
      smtpUrl = assertNativeMailpit(process.env.SURVEY_NOTICE_TEST_SMTP_URL, 'smtp');
      mailpitUrl = assertNativeMailpit(process.env.SURVEY_NOTICE_TEST_MAILPIT_URL, 'http');
      await clearRequestsMail();
      pool = new pg.Pool({ connectionString: u.href, max: 8 });
      await resetDatabase(pool);
      await prepareOperatorRequestsDatabase(pool);
      g = await seedSubmissionProfile(pool);
      hidden = await seedSubmissionProfile(pool);
      actors.manufacturer = g.actor;
      const imbc = (
        await pool.query("select id from organizations where type='imbc'")
      ).rows[0].id;
      for (const role of ROLES) {
        if (role === "manufacturer") continue;
        const org =
          role === "operator"
            ? (
                await pool.query(
                  "select id from organizations where name='NCOC'and type='operator'",
                )
              ).rows[0].id
            : ORGANIZATION_TYPE[role] === "imbc"
              ? imbc
              : (
                  await pool.query(
                    "insert into organizations(name,type)values($1,$2)returning id",
                    ["Request " + role, ORGANIZATION_TYPE[role]],
                  )
                ).rows[0].id;
        const a = (
          await pool.query(
            "insert into user_accounts(organization_id,email,role,state,full_name)values($1,$2,$3,'active',$4)returning id",
            [org, uuid() + "@requests.local", role, "Fixture " + role],
          )
        ).rows[0];
        actors[role] = {
          id: a.id,
          organizationId: org,
          organizationType: ORGANIZATION_TYPE[role],
          role,
          email: role + "@requests.local",
          fullName: "Fixture " + role,
          locale: "en",
        };
      }
      const c = (
        await pool.query(
          "insert into user_accounts(organization_id,email,role,state)values($1,$2,'operator','active')returning id",
          [actors.operator.organizationId, uuid() + "@requests.local"],
        )
      ).rows[0];
      colleague = { ...actors.operator, id: c.id };
      // Real legacy FK points to old profile; direct organisation→canonical profile mapping, not identical arbitrary UUID.
      const lp = (
        await pool.query(
          "select id from manufacturer_profiles where organization_id=$1",
          [g.org],
        )
      ).rows[0].id;
      for (const state of ["open", "closed"]) {
        const r = (
          await pool.query(
            "insert into operator_requests(sender_id,operator_org_id,profile_id,section,free_text,state,reply,replied_at,created_at)values($1,$2,$3,'main','Legacy exact text',$4,$5,$6,'2026-10-01 01:02:03.123456+00')returning to_jsonb(operator_requests)r",
            [
              actors.operator.id,
              actors.operator.organizationId,
              lp,
              state,
              state === "closed" ? "Legacy original reply" : null,
              state === "closed" ? "2026-10-02 01:02:03.654321+00" : null,
            ],
          )
        ).rows[0].r;
        legacy.push(r);
      }
      legacy.push(
        (
          await pool.query(
            "insert into operator_requests(sender_id,operator_org_id,profile_id,section,free_text,state)values($1,$2,$3,'shareholders',null,'open')returning to_jsonb(operator_requests)r",
            [actors.operator.id, actors.operator.organizationId, lp],
          )
        ).rows[0].r,
      );
      legacy.push(
        (
          await pool.query(
            "insert into imbc_requests(sender_id,operator_org_id,subject,message,state)values($1,$2,'Legacy subject','Legacy body','open')returning to_jsonb(imbc_requests)r",
            [actors.operator.id, actors.operator.organizationId],
          )
        ).rows[0].r,
      );
      legacy.push((await pool.query("insert into imbc_requests(sender_id,operator_org_id,subject,message,state,reply,replied_by,replied_at,created_at)values($1,$2,'Closed legacy','Legacy closed body','closed','Original legacy answer',$3,'2026-10-02 01:02:03.654321+00','2026-10-01 01:02:03.123456+00')returning to_jsonb(imbc_requests)r",[actors.operator.id,actors.operator.organizationId,actors.expert.id])).rows[0].r);
      legacy.push((await pool.query("insert into imbc_requests(sender_id,operator_org_id,subject,message,state,created_at)values($1,$2,'Infinite legacy','Original unresolved body','open','infinity')returning to_jsonb(imbc_requests)r",[actors.operator.id,actors.operator.organizationId])).rows[0].r);
      // The historical prefix installs its exact policy without manual repair.
      const historical = JSON.parse(await readFile(new URL("./fixtures/operator-requests/policy80.json", import.meta.url), "utf8")) as {rows: unknown[]};
      originalPolicies = await policies();
      const ordered = (rows: unknown[]) => rows.map(row => JSON.stringify(Object.entries(row as Record<string,unknown>).filter(([key])=>key!=="id").sort(([a],[b])=>a.localeCompare(b)))).sort();
      expect(ordered(originalPolicies)).toEqual(ordered(historical.rows));
      expect(originalPolicies).toHaveLength(80);
      const oldJournal = await migrations();
      expect(oldJournal).toHaveLength(38);
      const journal = JSON.parse(await readFile(new URL('../drizzle/meta/_journal.json', import.meta.url), 'utf8')) as {
        entries: { idx: number; tag: string; when: number }[];
      };
      expect(journal.entries[37]?.tag).toBe('0037_operator_cooperation');
      const releaseOneLength = journal.entries.findIndex(({ tag }) => tag === REQUESTS_RELEASE_ONE_BOUND.untilTag) + 1;
      expect(releaseOneLength).toBe(44);
      expect(journal.entries.map(entry => entry.idx)).toEqual(Array.from({ length: journal.entries.length }, (_, idx) => idx));
      const expectedJournal = await Promise.all(journal.entries.map(async ({ tag, when }) => ({
        hash: createHash('sha256').update(await readFile(new URL(`../drizzle/${tag}.sql`, import.meta.url))).digest('hex'),
        created_at: String(when),
      })));
      await migrateOperatorRequests(pool, REQUESTS_RELEASE_ONE_BOUND);
      const releaseOneJournal = await migrations();
      expect(releaseOneJournal).toEqual(expectedJournal.slice(0, releaseOneLength));
      expect(releaseOneJournal.slice(0, oldJournal.length)).toEqual(oldJournal);
      firstRelease = await policies();
      expect(firstRelease).toHaveLength(83);
      const originalIds = new Set(originalPolicies.map(row => row.id));
      expect(firstRelease.filter(row => originalIds.has(row.id))).toEqual(originalPolicies);
      const releaseOneEvidence = await legacyEvidence();
      expect(releaseOneEvidence.captures).toHaveLength(legacy.length);
      expect(releaseOneEvidence.mappings).toHaveLength(legacy.length);
      await migrateOperatorRequests(pool, REQUESTS_RELEASE_ONE_BOUND);
      expect(await migrations()).toEqual(releaseOneJournal);
      expect(await policies()).toEqual(firstRelease);
      expect(await legacyEvidence()).toEqual(releaseOneEvidence);
      writeNativeArtifact('requests-release1-journal.json', JSON.stringify({
        before: oldJournal.length, after: releaseOneJournal.length, exactOriginalPrefix: true, exactReplay: true,
        appliedSuffix: journal.entries.slice(oldJournal.length, releaseOneLength).map(entry => entry.tag),
      }, null, 2) + '\n');
      // Only after sealing the historical proof, run the current runtime over the complete actual journal.
      if (journal.entries.length > releaseOneLength) {
        await migrateOperatorRequests(pool);
        const currentJournal = await migrations();
        expect(currentJournal).toEqual(expectedJournal);
        expect(currentJournal.slice(0, releaseOneLength)).toEqual(releaseOneJournal);
        const fullPolicy = await policies();
        // Independently reject every extra or missing current grant before comparing historical row identities.
        const expectedPolicy = RELEASE_POLICY_RULES.map(({dataClass, ...row}) => ({data_class: dataClass, ...row}));
        expect(ordered(fullPolicy)).toEqual(ordered(expectedPolicy));
        const transition = expectCurrentPolicyUpgrade(firstRelease, fullPolicy);
        expect(await legacyEvidence()).toEqual(releaseOneEvidence);
        await migrateOperatorRequests(pool);
        expect(await migrations()).toEqual(currentJournal);
        expect(await policies()).toEqual(fullPolicy);
        expect(await legacyEvidence()).toEqual(releaseOneEvidence);
        // Release 2 adds a published NDA guard to this same truncate cascade.
        if (journal.entries.some(({ tag }) => tag === "0045_nda_publication"))
          accountTruncateDenial = "Published NDA versions cannot be changed or deleted";
        writeNativeArtifact('requests-current-journal.json', JSON.stringify({
          before: releaseOneJournal.length, after: currentJournal.length,
          exactReleaseOnePrefix: true, exactReplay: true, legacyEvidenceUnchanged: true,
          unchangedPolicyRows: transition.retained.length,
          auditReadTransition: { retired: transition.retired, introduced: transition.introduced },
          appliedSuffix: journal.entries.slice(releaseOneLength).map(entry => entry.tag),
        }, null, 2) + '\n');
      }
      workflow = await createVerifiedFixtureWorkflow(pool);
      await workflow.verify(g);
      await workflow.green(g);
      await pool.query(
        `create role ${pg.escapeIdentifier(rn)}login password ${pg.escapeLiteral(pw)}`,
      );
      roleCreated = true;
      await applyAppRoleGrants(pool, rn);
      await pool.query(
        `grant usage on schema pgboss_auth_test to ${pg.escapeIdentifier(rn)}`,
      );
      await pool.query(
        `grant all on all tables in schema pgboss_auth_test to ${pg.escapeIdentifier(rn)}`,
      );
      await pool.query(
        `grant execute on all functions in schema pgboss_auth_test to ${pg.escapeIdentifier(rn)}`,
      );
      u.username = rn;
      u.password = pw;
      app = new pg.Pool({ connectionString: u.href, max: 8 });
      boss = new PgBoss({
        connectionString: u.href,
        schema: "pgboss_auth_test",
        supervise: false,
        schedule: false,
      });
      await boss.start();
      await boss.createQueue(QUEUES.notify);
      s = new OperatorRequestsService(
        app,
        new AuditService(
          drizzle(app, { schema, casing: "snake_case" }) as Database,
        ),
        boss,
      );
    });
    afterAll(async () => {
      for (const h of stands) await h.close();
      await boss?.stop();
      await app?.end();
      await workflow?.close();
      if (roleCreated) {
        await pool.query(`drop owned by ${pg.escapeIdentifier(rn)}`);
        await pool.query(`drop role ${pg.escapeIdentifier(rn)}`);
      }
      await pool?.end();
      if (mailpitUrl) await clearRequestsMail();
    });
    it("known legacy IDs/body/time/reply transferred once, unresolved accounted, no new notices", async () => {
      expect(
        (await pool.query("select count(*)::int n from request_legacy_capture"))
          .rows[0].n,
      ).toBe(legacy.length);
      expect(
        (await pool.query("select count(*)::int n from request_legacy_mapping"))
          .rows[0].n,
      ).toBe(legacy.length);
      const currentPolicy = await policies();
      expect(currentPolicy).toHaveLength(RELEASE_POLICY_RULES.length);
      const originalUpgrade = expectCurrentPolicyUpgrade(originalPolicies, currentPolicy);
      const firstUpgrade = expectCurrentPolicyUpgrade(firstRelease, currentPolicy);
      {
        const sha=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
        const added=(await pool.query("select to_jsonb(p)r from policy_rule p where (role='operator'and data_class='d_operator'and action in('imbc_request.read','operator_request.read'))or(role='manufacturer'and data_class='b_manufacturer'and action='operator_request.read')order by role,data_class,action")).rows.map(x=>x.r);
        writeNativeArtifact('policy-upgrade.json',JSON.stringify({
          beforeCount:80, afterCount:83, currentCount:currentPolicy.length,
          beforeRawSha256:sha(originalPolicies), first83RawSha256:sha(firstRelease),
          originalUnchangedSha256:sha(originalUpgrade.unchanged), retainedOriginalSha256:sha(originalUpgrade.retained),
          firstReleaseUnchangedSha256:sha(firstUpgrade.unchanged), retainedFirstReleaseSha256:sha(firstUpgrade.retained),
          auditReadTransition:{retired:firstUpgrade.retired,introduced:firstUpgrade.introduced}, added,
        },null,2)+'\n');
      }
      for (const original of legacy) {
        const capture = (
          await pool.query(
            "select original_record from request_legacy_capture where source_id=$1",
            [original.id],
          )
        ).rows[0].original_record;
        expect(capture).toEqual(original);
      }
      const closed = legacy[1]!,
        row = (
          await pool.query("select *from operator_request where id=$1", [
            closed.id,
          ])
        ).rows[0];
      expect(row.reply).toBe(closed.reply);
      expect(row.replied_by).toBeNull();
      expect(row.section_kind).toBe("main_information");
      expect((await counts()).n).toBe(0);
      // P1-02 (owner's decision 05.12.2026): the reconciliation of the earlier register is the SME's; the director is refused.
      const issues = (await s.reconciliation(actors.expert, {})) as {
        items: unknown[];
      };
      expect(issues.items).toHaveLength(3);
      await expect(s.reconciliation(actors.director, {})).rejects.toMatchObject({ code: "forbidden" });
      const mapped=await s.read(actors.operator,"imbc_request","operator",String(legacy[4]!.id));expect(mapped).toMatchObject({reply:legacy[4]!.reply,repliedAt:"2026-10-02T01:02:03.654321Z"});
      const invalid=(await pool.query("select issue_codes from request_legacy_mapping where source_id=$1",[legacy[5]!.id])).rows[0];expect(invalid.issue_codes).toContain("timestamp_invalid");
    });
    it("six-role HTTP list boundaries use explicit class; the director has no register and cannot answer (P1-02)", async () => {
      const h = await startHttp({
        controllers: Object.values(controllers),
        providers: [{ provide: OperatorRequestsService, useValue: s }],
        actors,
      });
      stands.push(h);
      for (const role of ROLES) {
        expect(
          (await h.get("/api/v1/operator/imbc-requests", role)).status,
        ).toBe(role === "operator" ? 200 : 403);
        expect(
          (await h.get("/api/v1/manufacturer/operator-requests", role)).status,
        ).toBe(role === "manufacturer" ? 200 : 403);
        // P1-02 (owner's decision 05.12.2026, instead of IMBC-18 «director sees every request»): only the SME.
        expect((await h.get("/api/v1/imbc/imbc-requests", role)).status).toBe(
          role === "expert" ? 200 : 403,
        );
        expect((await h.get("/api/v1/imbc/operator-requests", role)).status).toBe(
          role === "expert" ? 200 : 403,
        );
      }
      // Each refusal of the director is a denial record of the HTTP boundary (SessionGuard).
      const directorDenials = h.audit.record.mock.calls.filter(([e]) =>
        (e as { userId?: string; outcome?: string }).userId === actors.director.id && (e as { outcome?: string }).outcome === "denied");
      expect(directorDenials.length).toBeGreaterThanOrEqual(4);
      const row = (await sendImbc()) as { id: string; updatedAt: string };
      expect(
        (
          await h.send(
            "POST",
            "/api/v1/imbc/imbc-requests/" + row.id + "/answer",
            "director",
            { reply: "No", expectedUpdatedAt: row.updatedAt },
          )
        ).status,
      ).toBe(403);
    });
    it("GET capabilities use current write policy, exact scope and status while receipts stay plain",async()=>{
      const x=await sendMfg() as {id:string;updatedAt:string},h=stands[0]!;
      const read=async()=>await(await h.get('/api/v1/manufacturer/operator-requests/'+x.id,'manufacturer')).json() as {record:Record<string,unknown>;capabilities:{canReply:boolean;canReplay:boolean}};
      const initial=await read();expect(initial.record.id).toBe(x.id);expect(initial.capabilities).toMatchObject({canReply:true,canReplay:true});
      await pool.query("update policy_rule set effect='deny'where role='manufacturer'and action='operator_request.reply'and data_class='b_manufacturer'");
      try{const forbidden=await read();expect(forbidden.record).toEqual(initial.record);expect(forbidden.capabilities).toMatchObject({canReply:false,canReplay:false});await expect(reply(x.id,x.updatedAt)).rejects.toMatchObject({code:'forbidden'});}finally{await pool.query("update policy_rule set effect='allow'where role='manufacturer'and action='operator_request.reply'and data_class='b_manufacturer'");}
      const key=uuid(),receipt=await reply(x.id,x.updatedAt,key),before=await counts(),closed=await read();expect(closed.capabilities).toMatchObject({canReply:false,canReplay:true});expect(receipt).not.toHaveProperty('capabilities');expect(await reply(x.id,x.updatedAt,key)).toEqual(receipt);await expect(reply(x.id,x.updatedAt)).rejects.toMatchObject({code:'conflict'});expect(await counts()).toEqual(before);
      const staff=await s.readCurrent(actors.expert,'operator_request','staff',x.id);expect(staff.capabilities).toEqual({canSend:false,canReply:false,canAnswer:false,canReplay:false});
    });
    it("GET canSend checks the exact current visible profile without filtering the own page",async()=>{
      const visible=await s.list(actors.operator,'operator_request','operator',{capabilityProfileId:g.profile}) as {total:number;capabilities:{canSend:boolean;canReplay:boolean}};
      const absent=await s.list(actors.operator,'operator_request','operator',{capabilityProfileId:hidden.profile}) as typeof visible;
      expect(visible.capabilities.canSend).toBe(true);expect(absent.capabilities).toMatchObject({canSend:false,canReplay:true});expect(absent.total).toBe(visible.total);
      await expect(s.list(actors.expert,'operator_request','staff',{capabilityProfileId:g.profile})).rejects.toMatchObject({code:'validation'});
      // P1-02 (05.12.2026): the director reads no request at all, before any validation.
      await expect(s.list(actors.director,'operator_request','staff',{capabilityProfileId:g.profile})).rejects.toMatchObject({code:'forbidden'});
      await expect(s.list(actors.manufacturer,'operator_request','manufacturer',{capabilityProfileId:g.profile})).rejects.toMatchObject({code:'validation'});
      const before=await counts();const read=await s.readCurrent(actors.expert,'imbc_request','staff',String(legacy[4]!.id));// The SME answers IMBC requests (imbc_request.answer), so a replay of an own answer stays possible; this closed request offers no new answer.
expect(read.capabilities).toEqual({canSend:false,canReply:false,canAnswer:false,canReplay:true});expect(await counts()).toEqual(before);
      const denied=async()=>(await pool.query("select count(*)::int n from audit_entries where user_id=$1 and outcome='denied'",[actors.director.id])).rows[0].n as number,refusedBefore=await denied();
      await expect(s.readCurrent(actors.director,'imbc_request','staff',String(legacy[4]!.id))).rejects.toMatchObject({code:'forbidden'});expect(await denied()).toBeGreaterThan(refusedBefore);expect(await counts()).toEqual(before);
    });
    it("requester-only means user not operator organisation; producer DTO contains no party keys", async () => {
      const x = (await sendMfg()) as { id: string },
        mine = (await s.read(
          actors.operator,
          "operator_request",
          "operator",
          x.id,
        )) as Record<string, unknown>;
      expect(mine.senderUserId).toBe(actors.operator.id);
      await expect(
        s.read(colleague, "operator_request", "operator", x.id),
      ).rejects.toMatchObject({ code: "not_found" });
      const producer = (await s.read(
        actors.manufacturer,
        "operator_request",
        "manufacturer",
        x.id,
      )) as Record<string, unknown>;
      for (const key of [
        "senderUserId",
        "operatorOrganizationId",
        "senderName",
        "operatorOrganizationName",
      ])
        expect(producer).not.toHaveProperty(key);
      expect(
        await s.read(actors.expert, "operator_request", "staff", x.id),
      ).toHaveProperty("operatorOrganizationName", "NCOC");
      // P1-02 (05.12.2026): the director reads no request body.
      await expect(s.read(actors.director, "operator_request", "staff", x.id)).rejects.toMatchObject({ code: "forbidden" });
    });
    it("one immutable manufacturer reply closes, stale/concurrent reply rejected, profile unchanged", async () => {
      const x = (await sendMfg()) as { id: string; updatedAt: string },
        before = (
          await pool.query(
            "select to_jsonb(p)p from manufacturer_profile p where id=$1",
            [g.profile],
          )
        ).rows[0].p;
      const results = await Promise.allSettled([
        reply(x.id, x.updatedAt),
        reply(x.id, x.updatedAt),
      ]);
      expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((x) => x.status === "rejected")).toHaveLength(1);
      expect(
        (
          await pool.query(
            "select to_jsonb(p)p from manufacturer_profile p where id=$1",
            [g.profile],
          )
        ).rows[0].p,
      ).toEqual(before);
    });
    it("same-key create/reply replay exact original receipts after closure; changed body conflicts", async () => {
      const k = uuid(),
        x = (await sendMfg(k)) as { id: string; updatedAt: string },
        dk = uuid(),
        r = await reply(x.id, x.updatedAt, dk),
        before = await counts();
      expect(await sendMfg(k)).toEqual(x);
      expect(await reply(x.id, x.updatedAt, dk)).toEqual(r);
      expect(await counts()).toEqual(before);
      await expect(
        s.create(
          actors.operator,
          "operator_request",
          { sectionKind: null, freeText: "Changed" },
          k,
          g.profile,
        ),
      ).rejects.toMatchObject({ code: "conflict" });
    });
    it("SME answers once or closes without reply; no NOT08 for silent close", async () => {
      const x = (await sendImbc()) as { id: string; updatedAt: string },
        before = await counts();
      const r = (await s.answer(
        actors.expert,
        "imbc_request",
        x.id,
        { reply: null, expectedUpdatedAt: x.updatedAt },
        uuid(),
      )) as Record<string, unknown>;
      expect(r).toMatchObject({ status: "closed", reply: null });
      expect((await counts()).n).toBe(before.n);
      await expect(
        s.answer(
          actors.expert,
          "imbc_request",
          x.id,
          { reply: "Later", expectedUpdatedAt: x.updatedAt },
          uuid(),
        ),
      ).rejects.toMatchObject({ code: "conflict" });
    });
    it("release reconciliation preserves UUIDs, removes only obsolete keys and updates only changed effect", async () => {
      const before=(await pool.query("select to_jsonb(p)r from policy_rule p order by id")).rows.map(x=>x.r);
      const row=before[0];
      await pool.query("update policy_rule set effect='deny'where id=$1",[row.id]);
      const obsolete=(await pool.query("insert into policy_rule(role,data_class,action,condition,effect)values('operator','d_operator','retired.fixture','owner','allow')returning id")).rows[0].id;
      const client=await pool.connect();try{await applyReleasePolicyRules(client);}finally{client.release();}
      expect((await pool.query("select to_jsonb(p)r from policy_rule p order by id")).rows.map(x=>x.r)).toEqual(before);
      expect((await pool.query("select id from policy_rule where id=$1",[obsolete])).rowCount).toBe(0);
    });
    it("failed release reconciliation rolls back changed effect, obsolete deletion and insert", async () => {
      const row=(await pool.query("select id from policy_rule order by id limit 1")).rows[0];
      await pool.query("update policy_rule set effect='deny'where id=$1",[row.id]);
      await pool.query("insert into policy_rule(role,data_class,action,condition,effect)values('operator','d_operator','rollback.fixture','owner','allow')");
      const before=(await pool.query("select to_jsonb(p)r from policy_rule p order by id")).rows.map(x=>x.r);
      const client=await pool.connect(), original=client.query.bind(client);let inserts=0;
      const spy=vi.spyOn(client,'query').mockImplementation((async (...args: unknown[])=>{
        if(String(args[0]).startsWith('insert into policy_rule')&&++inserts===2)throw Error('Fixture forced release rollback');
        return await (original as (...args:unknown[])=>Promise<unknown>)(...args);
      }) as typeof client.query);
      try{await expect(applyReleasePolicyRules(client)).rejects.toThrow('Fixture forced release rollback');}finally{spy.mockRestore();client.release();}
      expect((await pool.query("select to_jsonb(p)r from policy_rule p order by id")).rows.map(x=>x.r)).toEqual(before);
      const repair=await pool.connect();try{await applyReleasePolicyRules(repair);}finally{repair.release();}
    });
    it("current actor/org/policy and visible send gate, foreign producer opaque404", async () => {
      await expect(
        s.create(
          actors.operator,
          "operator_request",
          { sectionKind: "contacts", freeText: null },
          uuid(),
          hidden.profile,
        ),
      ).rejects.toMatchObject({ code: "not_found" });
      const x = (await sendMfg()) as { id: string };
      await expect(
        s.read(hidden.actor, "operator_request", "manufacturer", x.id),
      ).rejects.toMatchObject({ code: "not_found" });
      await pool.query(
        "update policy_rule set effect='deny'where role='operator'and action='operator_request.read'and data_class='d_operator'",
      );
      try {
        await expect(
          s.read(actors.operator, "operator_request", "operator", x.id),
        ).rejects.toMatchObject({ code: "forbidden" });
      } finally {
        await pool.query(
          "update policy_rule set effect='allow'where role='operator'and action='operator_request.read'and data_class='d_operator'",
        );
      }
    });
    it("account org move retains immutable party but does not give new org access", async () => {
      const x = (await sendMfg()) as { id: string },
        o = (await pool.query("select id from organizations where name='TCO'"))
          .rows[0].id;
      await pool.query(
        "update user_accounts set organization_id=$1 where id=$2",
        [o, actors.operator.id],
      );
      try {
        await expect(
          s.read(actors.operator, "operator_request", "operator", x.id),
        ).rejects.toMatchObject({ code: "forbidden" });
        await expect(
          s.read(
            { ...actors.operator, organizationId: o },
            "operator_request",
            "operator",
            x.id,
          ),
        ).rejects.toMatchObject({ code: "not_found" });
      } finally {
        await pool.query(
          "update user_accounts set organization_id=$1 where id=$2",
          [actors.operator.organizationId, actors.operator.id],
        );
      }
      expect(
        (
          await pool.query(
            "select operator_organization_id from operator_request_party where operator_request_id=$1",
            [x.id],
          )
        ).rows[0].operator_organization_id,
      ).toBe(actors.operator.organizationId);
    });
    it("reconciliation retains original text only for staff and rejects ignored filters", async()=> {
      // P1-02 (owner's decision 05.12.2026): the reconciliation is the SME's only; the director is refused.
      const h=stands[0]!;for(const role of ROLES)expect((await h.get("/api/v1/imbc/request-reconciliation",role)).status).toBe(role==="expert"?200:403);
      expect((await h.get("/api/v1/imbc/request-reconciliation?status=open","expert")).status).toBe(400);
      const v=await(await h.get("/api/v1/imbc/request-reconciliation","expert")).json()as {items:{original:{message?:string}}[]};expect(v.items.some((x:{original:{message?:string}})=>x.original.message==="Original unresolved body")).toBe(true);
    });
    it("concurrent same-key creates one request/audit/outbox job", async () => {
      const key = uuid(),
        before = await counts(),
        r = await Promise.all([sendMfg(key), sendMfg(key)]);
      expect(r[0]).toEqual(r[1]);
      const after = await counts();
      expect(after.m).toBe(before.m + 1);
      expect(after.o).toBe(before.o + 1);
      expect(after.n).toBe(before.n + 1);
    });
    it("raw app writes and evidence changes cannot bypass native operation", async () => {
      const x = (await sendMfg()) as { id: string };
      await expect(
        app.query(
          "update operator_request set free_text='Tampered'where id=$1",
          [x.id],
        ),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        app.query("delete from operator_request where id=$1", [x.id]),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        app.query("update request_operation set request_body=$1", ["{}"]),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        pool.query("update request_legacy_capture set original_record=$1", [
          "{}",
        ]),
      ).rejects.toMatchObject({ code: "23514" });
    });

    it("ID-only jobs bind exact event; captured mutable working Contacts survive later edits", async () => {
      const { ProfileSectionsService } =
          await import("../src/modules/profiles/profile-sections.service.js"),
        { submissionHandlers } = await import("./support/profile-submit.js"),
        { contactsWriteSchema } = await import("@imbc/contracts"),
        sections = new ProfileSectionsService(
          app,
          new AuditService(
            drizzle(app, { schema, casing: "snake_case" }) as Database,
          ),
          submissionHandlers(),
        ),
        initial = await sections.read(g.actor, "contacts"),
        body = contactsWriteSchema.parse(initial.data);
      body.contacts[0]!.fullName = "Captured contact";
      await sections.save(g.actor, "contacts", {
        editVersion: initial.editVersion,
        data: body,
      });
      const x = (await sendMfg()) as { id: string },
        op = (
          await pool.query(
            "select id,contact_recipients,contacts_revision_id from request_operation where operator_request_id=$1",
            [x.id],
          )
        ).rows[0],
        job = (
          await pool.query(
            "select data from pgboss_auth_test.job where name='notify'and data->'related'->>'id'=$1",
            [op.id],
          )
        ).rows[0].data;
      expect(JSON.stringify(job)).not.toContain("@");
      const current = await sections.read(g.actor, "contacts"),
        changed = contactsWriteSchema.parse(current.data);
      changed.contacts[0]!.email = "new-recipient@requests.local";
      await sections.save(g.actor, "contacts", {
        editVersion: current.editVersion,
        data: changed,
      });
      const { requestContactRecipients } =
          await import("../src/notifications/request-notifications.js"),
        actual = await requestContactRecipients(
          drizzle(app, { schema, casing: "snake_case" }) as Database,
          job,
        );
      expect(actual[0]!.email).toBe(op.contact_recipients[0].email);
      expect(
        actual.some((a) => a.email === "new-recipient@requests.local"),
      ).toBe(false);
    });
    it("NOT13 dedup address collision renders manufacturer-safe body, no automatic identity or IDs", async () => {
      const x = (await sendMfg()) as { id: string },
        op = (
          await pool.query(
            "select id,contact_recipients from request_operation where operator_request_id=$1",
            [x.id],
          )
        ).rows[0];
      const oldMailbox = (
        await pool.query(
          "select notification_mailbox from organizations where type='imbc'",
        )
      ).rows[0].notification_mailbox;
      await pool.query(
        "update organizations set notification_mailbox=$1 where type='imbc'",
        [op.contact_recipients[0].email],
      );
      try {
        const job = (
            await pool.query(
              "select data from pgboss_auth_test.job where name='notify'and data->'related'->>'id'=$1",
              [op.id],
            )
          ).rows[0].data,
          { NotificationDispatcher } =
            await import("../src/notifications/dispatcher.js"),
          { DEFAULT_RECIPIENT_RESOLVERS } =
            await import("../src/notifications/recipients.js"),
          { createDatabaseNotificationRenderer } =
            await import("../src/notifications/database-renderer.js"),
          { MailService } = await import("../src/mail/mail.service.js"),
          db = drizzle(app, { schema, casing: "snake_case" }) as Database,
          sent: Record<string, string>[] = [];
        const mail = new MailService(
            {
              sendMail: async (v: Record<string, string>) => {
                expect(v.to).toMatch(/\.local$/);
                sent.push(v);
              },
            } as never,
            { MAIL_FROM: "platform@requests.local" } as never,
            db,
          ),
          d = new NotificationDispatcher(
            db,
            mail,
            DEFAULT_RECIPIENT_RESOLVERS,
            createDatabaseNotificationRenderer(db, "https://requests.local"),
          );
        const result = (await d.runJob(job)) as { sent: number };
        expect(result.sent).toBe(op.contact_recipients.length);
        for (const m of sent) {
          expect(m.text).not.toContain("NCOC");
          expect(m.text).not.toContain("Fixture operator");
          expect(m.text).not.toContain(actors.operator.id);
          expect(m.html).not.toContain(actors.operator.organizationId);
        }
        const again = (await d.runJob(job)) as { duplicates: number };
        expect(again.duplicates).toBe(sent.length);
      } finally {
        await pool.query(
          "update organizations set notification_mailbox=$1 where type='imbc'",
          [oldMailbox],
        );
      }
    });
    it("NOT07 includes sender identity only to IMBC; NOT08 and14 target only original requester", async () => {
      const {
          requestNoticeContext,
          requestPersonRecipients,
          renderRequestNotice,
        } = await import("../src/notifications/request-notifications.js"),
        db = drizzle(app, { schema, casing: "snake_case" }) as Database,
        x = (await sendImbc()) as { id: string; updatedAt: string };
      const op = (
          await pool.query(
            "select id from request_operation where imbc_request_id=$1",
            [x.id],
          )
        ).rows[0].id,
        job = (
          await pool.query(
            "select data from pgboss_auth_test.job where data->'related'->>'id'=$1",
            [op],
          )
        ).rows[0].data,
        mail = await renderRequestNotice(
          db,
          job,
          "en",
          {
            email: "imbc@requests.local",
            source: "imbc_mailbox",
            accountId: null,
            languageAccountId: null,
          },
          "https://requests.local",
        );
      expect(mail.text).toContain("NCOC");
      expect(mail.text).toContain("Fixture operator");
      await s.answer(
        actors.expert,
        "imbc_request",
        x.id,
        { reply: "Answer body", expectedUpdatedAt: x.updatedAt },
        uuid(),
      );
      const answer = (
          await pool.query(
            "select id from request_operation where imbc_request_id=$1 and action='imbc_request.answered'",
            [x.id],
          )
        ).rows[0].id,
        replyJob = (
          await pool.query(
            "select data from pgboss_auth_test.job where data->'related'->>'id'=$1",
            [answer],
          )
        ).rows[0].data;
      expect(
        (await requestPersonRecipients(db, replyJob)).map((r) => r.accountId),
      ).toEqual([actors.operator.id]);
      await expect(
        requestNoticeContext(db, { ...replyJob, accountId: colleague.id }),
      ).rejects.toThrow("invalid immutable event");
    });
    it("fresh recipient guard refuses org move between resolution and journal/SMTP", async () => {
      const { requestPersonRecipients, requestRecipientAllowed } =
          await import("../src/notifications/request-notifications.js"),
        db = drizzle(app, { schema, casing: "snake_case" }) as Database,
        x = (await sendMfg()) as { id: string; updatedAt: string };
      await reply(x.id, x.updatedAt);
      const op = (
          await pool.query(
            "select id from request_operation where operator_request_id=$1 and action='operator_request.replied'",
            [x.id],
          )
        ).rows[0].id,
        job = (
          await pool.query(
            "select data from pgboss_auth_test.job where data->'related'->>'id'=$1",
            [op],
          )
        ).rows[0].data,
        recipient = (await requestPersonRecipients(db, job))[0]!,
        other = (
          await pool.query("select id from organizations where name='TCO'")
        ).rows[0].id;
      await pool.query(
        "update user_accounts set organization_id=$1 where id=$2",
        [other, actors.operator.id],
      );
      try {
        expect(await requestRecipientAllowed(db, job, recipient)).toBe(false);
        expect(await requestPersonRecipients(db, job)).toEqual([]);
      } finally {
        await pool.query(
          "update user_accounts set organization_id=$1 where id=$2",
          [actors.operator.organizationId, actors.operator.id],
        );
      }
    });
    it("actual lost COMMIT acknowledgement returns original receipt on retry without a second request or notification", async () => {
      const wrapped = {
          connect: async () => {
            const c = await app.connect(),
              original = c.query,
              release = c.release;
            let once = false;
            c.query = ((...args: unknown[]) => {
              const result = Reflect.apply(original, c, args),
                first = args[0],
                text =
                  typeof first === "string"
                    ? first
                    : (first as { text?: string })?.text;
              if (!once && text?.trim().toLowerCase() === "commit") {
                once = true;
                return Promise.resolve(result).then(() => {
                  throw Error("Requests lost ACK");
                });
              }
              return result;
            }) as typeof c.query;
            c.release = (...args) => {
              c.query = original;
              c.release = release;
              Reflect.apply(release, c, args);
            };
            return c;
          },
        } as pg.Pool,
        uncertain = new OperatorRequestsService(
          wrapped,
          new AuditService(
            drizzle(app, { schema, casing: "snake_case" }) as Database,
          ),
          boss,
        ),
        key = uuid(),
        body = {
          subject: "Lost ACK subject",
          message: "Lost ACK body",
          profileId: null,
        };
      await expect(
        uncertain.create(actors.operator, "imbc_request", body, key),
      ).rejects.toBeDefined();
      const receipt = (
        await pool.query(
          "select response_receipt from request_operation where actor_id=$1 and idempotency_key=$2",
          [actors.operator.id, key],
        )
      ).rows[0].response_receipt;
      await s.answer(
        actors.expert,
        "imbc_request",
        receipt.id,
        { reply: "Later closed", expectedUpdatedAt: receipt.updatedAt },
        uuid(),
      );
      const before = await counts();
      expect(await sendImbc(body, key)).toEqual(receipt);
      expect(await counts()).toEqual(before);
    });
    it("real account lock wait observes blocked sender before write and preserves all business rows", async () => {
      const locker = await pool.connect();
      await locker.query("begin");
      await locker.query(
        "select id from user_accounts where id=$1 for update",
        [actors.operator.id],
      );
      const before = await counts(),
        pending = sendMfg();
      for (let n = 0; n < 50; n++) {
        if (
          (
            await pool.query(
              "select count(*)::int n from pg_stat_activity where usename=$1 and wait_event_type='Lock'",
              [rn],
            )
          ).rows[0].n
        )
          break;
        await new Promise((r) => setTimeout(r, 10));
      }
      await locker.query(
        "update user_accounts set state='blocked'where id=$1",
        [actors.operator.id],
      );
      await locker.query("commit");
      locker.release();
      try {
        await expect(pending).rejects.toMatchObject({ code: "forbidden" });
        expect(await counts()).toEqual(before);
      } finally {
        await pool.query("update user_accounts set state='active'where id=$1", [
          actors.operator.id,
        ]);
      }
    });
    for (const phase of ["audit", "seal", "row", "notification"])
      it(
        "atomic " +
          phase +
          " rollback leaves request, audit and notification unchanged",
        async () => {
          const before = await counts(),
            spy = vi
              .spyOn(
                s as unknown as {
                  mutationHook: (p: string, t: Database) => Promise<void>;
                },
                "mutationHook",
              )
              .mockImplementation(async (p) => {
                if (p === phase) throw Error("Requests rollback");
              });
          try {
            await expect(sendMfg()).rejects.toThrow("Requests rollback");
          } finally {
            spy.mockRestore();
          }
          expect(await counts()).toEqual(before);
        },
      );
    it("all four notices execute local recipient-aware renderer and journal; no reminder or extra recipient",async()=>{
      const{NotificationDispatcher}=await import('../src/notifications/dispatcher.js'),{DEFAULT_RECIPIENT_RESOLVERS}=await import('../src/notifications/recipients.js'),{createDatabaseNotificationRenderer}=await import('../src/notifications/database-renderer.js'),{MailService}=await import('../src/mail/mail.service.js'),db=drizzle(app,{schema,casing:'snake_case'})as Database,sent:Record<string,string>[]=[];
      const oldMailbox=(await pool.query("select notification_mailbox from organizations where type='imbc'")).rows[0].notification_mailbox;await pool.query("update organizations set notification_mailbox='imbc@requests.local'where type='imbc'");
      try{const a=await sendImbc()as {id:string;updatedAt:string},b=await sendMfg()as {id:string;updatedAt:string};await s.answer(actors.expert,'imbc_request',a.id,{reply:'SME notice answer',expectedUpdatedAt:a.updatedAt},uuid());await reply(b.id,b.updatedAt);
        const mail=new MailService({sendMail:async(v:Record<string,string>)=>{expect(v.to).toMatch(/\.local$/);sent.push(v);}}as never,{MAIL_FROM:'platform@requests.local'}as never,db),d=new NotificationDispatcher(db,mail,DEFAULT_RECIPIENT_RESOLVERS,createDatabaseNotificationRenderer(db,'https://requests.local'));
        for(const rule of ['NOT-07','NOT-08','NOT-13','NOT-14']){const k=rule==='NOT-07'||rule==='NOT-08'?a.id:b.id,job=(await pool.query("select j.data from pgboss_auth_test.job j join request_operation o on o.id=(j.data->'related'->>'id')::uuid where j.name='notify'and j.data->>'rule'=$1 and coalesce(o.imbc_request_id,o.operator_request_id)=$2",[rule,k])).rows[0].data,result=await d.runJob(job)as {sent:number};expect(result.sent).toBeGreaterThan(0);const again=await d.runJob(job)as {duplicates:number};expect(again.duplicates).toBe(result.sent);}
        expect(sent.some(x=>x.text?.includes('SME notice answer'))).toBe(true);expect(sent.some(x=>x.text?.includes('Fixture reply'))).toBe(true);
      }finally{await pool.query("update organizations set notification_mailbox=$1 where type='imbc'",[oldMailbox]);}
    });
    it("lost one-reply COMMIT acknowledgement replays its original receipt from the closed request without another answer/job",async()=>{
      const wrapped={connect:async()=>{const c=await app.connect(),query=c.query,release=c.release;let once=false;c.query=((...args:unknown[])=>{const result=Reflect.apply(query,c,args),first=args[0],text=typeof first==='string'?first:(first as {text?:string})?.text;if(!once&&text?.trim().toLowerCase()==='commit'){once=true;return Promise.resolve(result).then(()=>{throw Error('Reply lost ACK');});}return result;})as typeof c.query;c.release=(...args)=>{c.query=query;c.release=release;Reflect.apply(release,c,args);};return c;}}as pg.Pool,special=new OperatorRequestsService(wrapped,new AuditService(drizzle(app,{schema,casing:'snake_case'})as Database),boss),x=await sendMfg()as {id:string;updatedAt:string},key=uuid(),body={reply:'Original ACK-uncertain answer',expectedUpdatedAt:x.updatedAt};await expect(special.answer(actors.manufacturer,'operator_request',x.id,body,key)).rejects.toBeDefined();const receipt=(await pool.query('select response_receipt from request_operation where actor_id=$1 and idempotency_key=$2',[actors.manufacturer.id,key])).rows[0].response_receipt,before=await counts();expect(await s.answer(actors.manufacturer,'operator_request',x.id,body,key)).toEqual(receipt);expect(await counts()).toEqual(before);expect(receipt.status).toBe('closed');
    });

    it.each(['none','subject','message','createdAt','staffSender'] as const)('Astra native seal requires exact full receipt and staff projection: %s',async alteration=>{
      const beforeCounts = await counts();
      const {withQueueTransaction}=await import('../src/database/transaction.js');
      const {clockRequest,normalizeRequest,requestView}=await import('../src/modules/operator-requests/request-store.js');
      const {commitRequest}=await import('../src/modules/operator-requests/request-operation.js');
      const {sql}=await import('drizzle-orm');
      const body={subject:'Canonical immutable subject',message:'Canonical immutable message',profileId:null},key=uuid(),requestId=uuid();
      let error:unknown;let receipt:Record<string,unknown>|undefined;
      try{await withQueueTransaction(app,async(tx,q)=>{
        const at=await clockRequest(tx,null),n=await normalizeRequest(tx,'imbc_request',{id:requestId,legacy_source_id:null,legacy_source_hash:null,sender_user_id:actors.operator.id,operator_organization_id:actors.operator.organizationId,profile_id:null,manufacturer_organization_id:null,subject:body.subject,message:body.message,status:'open',reply:null,replied_by:null,replied_at:null,created_at:at,updated_at:at});
        const party={senderId:actors.operator.id,operatorOrg:actors.operator.organizationId},staffView=await requestView(tx,'imbc_request',n,'staff',party);receipt=await requestView(tx,'imbc_request',n,'operator',party);
        if(alteration==='subject')receipt.subject='A different sealed subject';
        if(alteration==='message')receipt.message='A different sealed message';
        if(alteration==='createdAt')receipt.createdAt='2001-01-01T00:00:00.000001Z';
        if(alteration==='staffSender')staffView.senderName='An invented sender name';
        const fp=(await tx.execute<{hash:string}>(sql`select request_record_hash(jsonb_build_object('action','imbc_request.sent','profileId',null,'requestId',null,'input',${JSON.stringify(body)}::jsonb))hash`)).rows[0]!.hash;
        await commitRequest(tx,q,boss,{kind:'imbc_request',actorId:actors.operator.id,actorOrg:actors.operator.organizationId,...party,before:null,after:n,beforeView:null,staffView,receipt,body,key,fingerprint:fp,action:'imbc_request.sent',contactsId:null,contacts:[],ip:null});
      });}catch(e){error=nativeRequestError(e);}
      if(!error){
        const replay=await s.create(actors.operator,'imbc_request',body,key)as Record<string,unknown>,current=await s.read(actors.operator,'imbc_request','operator',requestId)as Record<string,unknown>;
        const audit=(await pool.query("select diff->'afterView' view from audit_entries where object_id=$1 and action='imbc_request.sent'",[requestId])).rows[0].view;
        writeNativeArtifact(`seal-${alteration}.json`.toLowerCase(),JSON.stringify({alteration,committed:true,replay,current,auditView:audit},null,2)+'\n');
        if(alteration==='none'){expect(replay).toEqual(current);return;}
      }
      expect(error,'mismatched full immutable projection must be refused before commit').toMatchObject({code:'23514'});
      expect(error).toMatchObject({
        constraint: alteration === 'staffSender' ? 'request_audit' : 'request_receipt',
        message: alteration === 'staffSender' ? 'Request audit correlation differs' : 'Request full audience receipt differs',
      });
      expect(await counts()).toEqual(beforeCounts);
      writeNativeArtifact(`seal-refusal-${alteration}.json`.toLowerCase(),JSON.stringify({alteration,code:'23514',constraint:(error as {constraint:string}).constraint,rolledBack:true,beforeCounts,afterCounts:await counts()},null,2)+'\n');

    });
    it.each(['before-resolution','after-render'] as const)('Astra request notification uses current recipient locale at guarded delivery: %s',async when=>{
      const {NotificationDispatcher}=await import('../src/notifications/dispatcher.js'),{DEFAULT_RECIPIENT_RESOLVERS}=await import('../src/notifications/recipients.js'),{createDatabaseNotificationRenderer}=await import('../src/notifications/database-renderer.js'),{MailService}=await import('../src/mail/mail.service.js');
      await pool.query("update user_accounts set locale='en' where id=$1",[actors.operator.id]);
      const x=await sendImbc()as {id:string;updatedAt:string};await s.answer(actors.expert,'imbc_request',x.id,{reply:'Current language answer',expectedUpdatedAt:x.updatedAt},uuid());
      const job=(await pool.query("select j.data from pgboss_auth_test.job j join request_operation o on o.id=(j.data->'related'->>'id')::uuid where j.name='notify'and j.data->>'rule'='NOT-08'and o.imbc_request_id=$1",[x.id])).rows[0].data;
      const db=drizzle(app,{schema,casing:'snake_case'})as Database,sent:Record<string,string>[]=[],mail=new MailService({sendMail:async(v:Record<string,string>)=>{expect(v.to).toMatch(/\.local$/);sent.push(v);}}as never,{MAIL_FROM:'platform@requests.local'}as never,db),original=mail.sendOnceGuarded.bind(mail);
      let spy:ReturnType<typeof vi.spyOn>|undefined;
      if(when==='before-resolution')await pool.query("update user_accounts set locale='ru'where id=$1",[actors.operator.id]);
      else spy=vi.spyOn(mail,'sendOnceGuarded').mockImplementation(async(...args)=>{await pool.query("update user_accounts set locale='ru'where id=$1",[actors.operator.id]);return original(...args);});
      try{
        const d=new NotificationDispatcher(db,mail,DEFAULT_RECIPIENT_RESOLVERS,createDatabaseNotificationRenderer(db,'https://requests.local')),result=await d.runJob(job)as {sent:number};
        const languages=(await pool.query('select language from notification where related_object_id=$1',[job.related.id])).rows.map(r=>r.language);
        writeNativeArtifact('locale-'+when+'.json',JSON.stringify({when,result,languages,currentLocale:(await pool.query('select locale from user_accounts where id=$1',[actors.operator.id])).rows[0].locale,transportMessages:sent},null,2)+'\n');
        if(result.sent>0)expect(languages).toEqual(['ru']);else expect(sent).toHaveLength(0);
      }finally{spy?.mockRestore();await pool.query("update user_accounts set locale='en'where id=$1",[actors.operator.id]);}
    });

    async function exactAnswerControl(action: 'imbc_request.answered'|'imbc_request.closed'|'operator_request.replied', alteration?: {target:'receipt'|'beforeView'|'staffView';field:string;value:unknown}) {
      const {withQueueTransaction}=await import('../src/database/transaction.js'),
        {clockRequest,normalizeRequest,requestView,lockedRequest}=await import('../src/modules/operator-requests/request-store.js'),
        {commitRequest}=await import('../src/modules/operator-requests/request-operation.js'),{sql}=await import('drizzle-orm');
      const kind=action.startsWith('imbc')?'imbc_request':'operator_request',mode=kind==='imbc_request'?'staff':'manufacturer',actor=kind==='imbc_request'?actors.expert:actors.manufacturer;
      const created=await (kind==='imbc_request'?sendImbc():sendMfg()) as {id:string;updatedAt:string},key=uuid(),body={reply:action==='imbc_request.closed'?null:'Exact canonical one-answer receipt',expectedUpdatedAt:created.updatedAt};
      const beforeCounts=await counts();let receipt:Record<string,unknown>|undefined;let failure:unknown;
      try { await withQueueTransaction(app,async(tx,q)=>{
        const before=(await lockedRequest(tx,kind,mode,actor,created.id))!,at=await clockRequest(tx,before),after=await normalizeRequest(tx,kind,{...before,status:'closed',reply:body.reply,replied_by:body.reply===null?null:actor.id,replied_at:body.reply===null?null:at,updated_at:at});
        const party=kind==='imbc_request'?{senderId:before.sender_user_id!,operatorOrg:before.operator_organization_id!}:(await tx.execute<{senderId:string;operatorOrg:string}>(sql`select sender_user_id as "senderId",operator_organization_id as "operatorOrg" from operator_request_party where operator_request_id=${created.id}`)).rows[0]!;
        const beforeView=await requestView(tx,kind,before,'staff',party),staffView=await requestView(tx,kind,after,'staff',party);receipt=await requestView(tx,kind,after,mode,party);
        if(alteration)({receipt,beforeView,staffView}[alteration.target])[alteration.field]=alteration.value;
        const fingerprint=(await tx.execute<{fp:string}>(sql`select request_record_hash(jsonb_build_object('action',${action}::text,'profileId',${before.profile_id}::uuid,'requestId',${created.id}::uuid,'input',${JSON.stringify(body)}::jsonb))fp`)).rows[0]!.fp;
        await commitRequest(tx,q,boss,{kind,actorId:actor.id,actorOrg:actor.organizationId,...party,before,after,beforeView,staffView,receipt,body,key,fingerprint,action,contactsId:null,contacts:[],ip:null});
      }); } catch(e) {failure=nativeRequestError(e);}
      if(alteration) {
        const constraint=alteration.target==='receipt'?'request_receipt':'request_audit';
        expect(failure).toMatchObject({code:'23514',constraint,message:constraint==='request_receipt'?'Request full audience receipt differs':'Request audit correlation differs'});
        expect(await counts()).toEqual(beforeCounts);
        expect((await s.read(actor,kind,mode,created.id) as {status:string}).status).toBe('open');
      } else {
        expect(failure).toBeUndefined();expect(receipt).toEqual(await s.read(actor,kind,mode,created.id));
        expect(await s.answer(actor,kind,created.id,body,key)).toEqual(receipt);
      }
      return {action,alteration,refused:!!failure,beforeCounts,afterCounts:await counts()};
    }
    it.each(['imbc_request.answered','imbc_request.closed','operator_request.replied'] as const)('corrected native seal accepts exact complete canonical audience: %s',async action=>{
      await exactAnswerControl(action);
    });
    it.each([
      ['imbc_request.answered','receipt','subject','Invented answer subject'],
      ['imbc_request.answered','receipt','message','Invented answer message'],
      ['imbc_request.answered','receipt','profile',{id:'00000000-0000-4000-8000-000000000001',organizationName:'Invented profile'}],
      ['imbc_request.closed','receipt','createdAt','2001-01-01T00:00:00.000001Z'],
      ['imbc_request.closed','receipt','repliedByName','Invented silent-close actor'],
      ['operator_request.replied','receipt','freeText','Invented manufacturer ask'],
      ['operator_request.replied','receipt','sectionKind','contacts'],
      ['operator_request.replied','receipt','organizationName','Invented manufacturer'],
      ['operator_request.replied','receipt','senderName','Private sender leak'],
      ['imbc_request.answered','beforeView','senderName','Invented before-view sender'],
      ['operator_request.replied','beforeView','freeText','Invented before-view ask'],
      ['operator_request.replied','staffView','senderName','Invented after-view sender'],
      ['imbc_request.answered','staffView','reply','Invented audit answer'],
      ['operator_request.replied','staffView','inventedCapability',true],
      ['imbc_request.answered','receipt','canAnswer',false],
    ] as const)('corrected native seal refuses complete audience/audit mismatch: %s %s %s',async(action,target,field,value)=>{
      const result=await exactAnswerControl(action,{target,field,value});
      writeNativeArtifact(`full-seal-${action}-${target}-${field}.json`.toLowerCase(),JSON.stringify(result,null,2)+'\n');
    });
    it('corrected historical create/answer receipts and mail audit preserve original metadata after later renames',async()=>{
      const body={subject:'Original historic subject',message:'Original historic body',profileId:null},key=uuid(),created=await sendImbc(body,key)as {id:string;updatedAt:string},answerKey=uuid(),answerBody={reply:'Original historic answer',expectedUpdatedAt:created.updatedAt},answer=await s.answer(actors.expert,'imbc_request',created.id,answerBody,answerKey);
      const oldOrg=(await pool.query('select name from organizations where id=$1',[actors.operator.organizationId])).rows[0].name,
        oldUsers=(await pool.query('select id,full_name from user_accounts where id=any($1::uuid[])',[[actors.operator.id,actors.expert.id]])).rows,
        before=await counts(),audit=(await pool.query("select diff->'afterView'view from audit_entries where object_id=$1 and action='imbc_request.answered'",[created.id])).rows[0].view;
      await pool.query("update organizations set name='Later organisation name'where id=$1",[actors.operator.organizationId]);
      await pool.query("update user_accounts set full_name='Later user name'where id=any($1::uuid[])",[[actors.operator.id,actors.expert.id]]);
      try {
        expect(await sendImbc(body,key)).toEqual(created);expect(await s.answer(actors.expert,'imbc_request',created.id,answerBody,answerKey)).toEqual(answer);expect(await counts()).toEqual(before);
        expect((await pool.query("select diff->'afterView'view from audit_entries where object_id=$1 and action='imbc_request.answered'",[created.id])).rows[0].view).toEqual(audit);
        expect(await s.read(actors.expert,'imbc_request','staff',created.id)).not.toEqual(answer);
      } finally {
        await pool.query('update organizations set name=$1 where id=$2',[oldOrg,actors.operator.organizationId]);
        for(const u of oldUsers)await pool.query('update user_accounts set full_name=$1 where id=$2',[u.full_name,u.id]);
      }
    });
    async function requestJob(id:string,rule:string) {
      return (await pool.query("select j.data from pgboss_auth_test.job j join request_operation o on o.id=(j.data->'related'->>'id')::uuid where j.name='notify'and j.data->>'rule'=$1 and coalesce(o.imbc_request_id,o.operator_request_id)=$2",[rule,id])).rows[0].data;
    }
    async function localRequestMail() {
      const {NotificationDispatcher}=await import('../src/notifications/dispatcher.js'),{DEFAULT_RECIPIENT_RESOLVERS}=await import('../src/notifications/recipients.js'),{createDatabaseNotificationRenderer}=await import('../src/notifications/database-renderer.js'),{MailService}=await import('../src/mail/mail.service.js');
      const db=drizzle(app,{schema,casing:'snake_case'})as Database,sent:Record<string,string>[]=[],mail=new MailService({sendMail:async(v:Record<string,string>)=>{expect(v.to).toMatch(/\.local$/);sent.push(v);}}as never,{MAIL_FROM:'platform@requests.local'}as never,db),render=createDatabaseNotificationRenderer(db,'https://requests.local'),dispatcher=new NotificationDispatcher(db,mail,DEFAULT_RECIPIENT_RESOLVERS,render);
      return {db,sent,mail,render,dispatcher,NotificationDispatcher,DEFAULT_RECIPIENT_RESOLVERS};
    }
    it.each(['en','ru','kk'] as const)('corrected final requester language proof actually sends and deduplicates current %s',async locale=>{
      await pool.query("update user_accounts set locale='en'where id=$1",[actors.operator.id]);
      const x=await sendImbc()as {id:string;updatedAt:string};await s.answer(actors.expert,'imbc_request',x.id,{reply:'Exact current-locale one answer',expectedUpdatedAt:x.updatedAt},uuid());
      const job=await requestJob(x.id,'NOT-08'),m=await localRequestMail(),original=m.mail.sendOnceGuarded.bind(m.mail);
      const spy=vi.spyOn(m.mail,'sendOnceGuarded').mockImplementation(async(...args)=>{await pool.query('update user_accounts set locale=$1 where id=$2',[locale,actors.operator.id]);return original(...args);});
      try {
        expect(await m.dispatcher.runJob(job)).toMatchObject({sent:1,duplicates:0});expect(m.sent).toHaveLength(1);
        expect((await pool.query('select language from notification where related_object_id=$1',[job.related.id])).rows).toEqual([{language:locale}]);
        expect(await m.dispatcher.runJob(job)).toMatchObject({sent:0,duplicates:1});expect(m.sent).toHaveLength(1);
      } finally {spy.mockRestore();await pool.query("update user_accounts set locale='en'where id=$1",[actors.operator.id]);}
    });
    it('corrected contact language changes after rendering use current scoped manufacturer locale, retain anonymous addresses and deduplicate',async()=>{
      const oldMailbox=(await pool.query("select notification_mailbox from organizations where type='imbc'")).rows[0].notification_mailbox;
      await pool.query("update organizations set notification_mailbox='distinct-mailbox@requests.local'where type='imbc'");
      const x=await sendMfg()as {id:string},job=await requestJob(x.id,'NOT-13'),{requestContactRecipients}=await import('../src/notifications/request-notifications.js'),m=await localRequestMail(),recipients=await requestContactRecipients(m.db,job),languageAccount=recipients[0]!.languageAccountId!,oldLocale=(await pool.query('select locale from user_accounts where id=$1',[languageAccount])).rows[0].locale;
      expect(languageAccount).toBeTruthy();await pool.query("update user_accounts set locale='en'where id=$1",[languageAccount]);
      const original=m.mail.sendOnceGuarded.bind(m.mail),spy=vi.spyOn(m.mail,'sendOnceGuarded').mockImplementation(async(...args)=>{await pool.query("update user_accounts set locale='ru'where id=$1",[languageAccount]);return original(...args);});
      try {
        const count=new Set(recipients.map(r=>r.email.toLowerCase())).size;
        expect(await m.dispatcher.runJob(job)).toMatchObject({sent:count+1});
        const rows=(await pool.query('select recipient_email,language from notification where related_object_id=$1',[job.related.id])).rows;
        for(const r of recipients)expect(rows).toContainEqual({recipient_email:r.email,language:'ru'});
        expect(rows).toContainEqual({recipient_email:'distinct-mailbox@requests.local',language:'kk'});
        for(const msg of m.sent.filter(v=>v.to!=='distinct-mailbox@requests.local')){expect(msg.text).not.toContain('NCOC');expect(msg.text).not.toContain('Fixture operator');}
        const before=m.sent.length;expect(await m.dispatcher.runJob(job)).toMatchObject({sent:0,duplicates:count+1});expect(m.sent).toHaveLength(before);
      } finally {spy.mockRestore();await pool.query('update user_accounts set locale=$1 where id=$2',[oldLocale,languageAccount]);await pool.query("update organizations set notification_mailbox=$1 where type='imbc'",[oldMailbox]);}
    });
    it.each(['role','organisation'] as const)('corrected stale contact language-account %s uses current same-organisation account and same-event dedup',async change=>{
      const x=await sendMfg()as {id:string},job=await requestJob(x.id,'NOT-13'),m=await localRequestMail(),{requestContactRecipients,requestRecipientAllowed,requestRecipientLanguage}=await import('../src/notifications/request-notifications.js'),recipients=await requestContactRecipients(m.db,job),id=recipients[0]!.languageAccountId!,old=(await pool.query('select role,organization_id,locale from user_accounts where id=$1',[id])).rows[0];
      let replacement:string|undefined;
      try {
        if(change==='role')await pool.query("update user_accounts set role='operator',locale='en'where id=$1",[id]);else await pool.query("update user_accounts set organization_id=(select id from organizations where name='TCO'),locale='en'where id=$1",[id]);
        replacement=(await pool.query("insert into user_accounts(organization_id,email,role,state,locale)values($1,$2,'manufacturer','active','ru')returning id",[old.organization_id,uuid()+'@current-language.requests.local'])).rows[0].id;
        expect(await requestRecipientAllowed(m.db,job,recipients[0]!)).toBe(true);expect(await requestRecipientLanguage(m.db,job,recipients[0]!)).toBe('ru');
        const result=await m.dispatcher.runJob(job)as {sent:number};expect(result.sent).toBeGreaterThanOrEqual(new Set(recipients.map(r=>r.email.toLowerCase())).size);
        const rows=(await pool.query('select recipient_email,language from notification where related_object_id=$1',[job.related.id])).rows;
        for(const r of recipients)expect(rows).toContainEqual({recipient_email:r.email,language:'ru'});
        const before=m.sent.length;expect(await m.dispatcher.runJob(job)).toMatchObject({sent:0,duplicates:result.sent});expect(m.sent).toHaveLength(before);
      } finally {
        if(replacement)await pool.query('delete from user_accounts where id=$1',[replacement]);
        await pool.query('update user_accounts set role=$1,organization_id=$2,locale=$3 where id=$4',[old.role,old.organization_id,old.locale,id]);
      }
    });
    it('corrected stale-locale rerender failure rolls back journal and retries same event in current language',async()=>{
      await pool.query("update user_accounts set locale='en'where id=$1",[actors.operator.id]);const x=await sendImbc()as {id:string;updatedAt:string};await s.answer(actors.expert,'imbc_request',x.id,{reply:'Retry current-language answer',expectedUpdatedAt:x.updatedAt},uuid());
      const job=await requestJob(x.id,'NOT-08'),m=await localRequestMail(),original=m.mail.sendOnceGuarded.bind(m.mail);let fail=true;
      const d=new m.NotificationDispatcher(m.db,m.mail,m.DEFAULT_RECIPIENT_RESOLVERS,async(...args)=>{if(args[1]==='ru'&&fail){fail=false;throw Error('Temporary current-locale render outage');}return m.render(...args);});
      const spy=vi.spyOn(m.mail,'sendOnceGuarded').mockImplementation(async(...args)=>{await pool.query("update user_accounts set locale='ru'where id=$1",[actors.operator.id]);return original(...args);});
      try {
        await expect(d.runJob(job)).rejects.toThrow('не отправлено');expect(m.sent).toHaveLength(0);expect((await pool.query('select id from notification where related_object_id=$1',[job.related.id])).rows).toHaveLength(0);
        expect(await d.runJob(job)).toMatchObject({sent:1});expect((await pool.query('select language from notification where related_object_id=$1',[job.related.id])).rows).toEqual([{language:'ru'}]);expect(m.sent).toHaveLength(1);
        expect(await d.runJob(job)).toMatchObject({sent:0,duplicates:1});expect(m.sent).toHaveLength(1);
      } finally {spy.mockRestore();await pool.query("update user_accounts set locale='en'where id=$1",[actors.operator.id]);}
    });
    it('corrected rule lock bridge grants EXECUTE while keeping runtime rule DML denied',async()=>{
      const row=(await app.query("select has_table_privilege(current_user,'notification_rule','UPDATE') can_update,has_table_privilege(current_user,'notification_rule','INSERT') can_insert,has_function_privilege(current_user,'request_lock_notice_rule(text)','EXECUTE') can_lock")).rows[0];expect(row).toEqual({can_update:false,can_insert:false,can_lock:true});
      // The permission is scoped to request mail, even when a distinct review rule exists.
      expect((await app.query("select request_lock_notice_rule('NOT-05') allowed")).rows[0].allowed).toBe(false);
    });

    async function waitForRequestLock(predicate:()=>Promise<boolean>) {
      const deadline=Date.now()+5000;
      while(!(await predicate())){if(Date.now()>deadline)throw Error('Expected actual request metadata lock not reached');await new Promise(r=>setTimeout(r,20));}
    }
    it('corrected original company-name snapshot is held until native commit and retained by replay after rename',async()=>{
      const {withQueueTransaction}=await import('../src/database/transaction.js'),{clockRequest,normalizeRequest,requestView}=await import('../src/modules/operator-requests/request-store.js'),{commitRequest}=await import('../src/modules/operator-requests/request-operation.js'),{sql}=await import('drizzle-orm');
      const writer=await pool.connect(),pid=(await writer.query('select pg_backend_pid()pid')).rows[0].pid,oldName=(await pool.query('select name from organizations where id=$1',[g.org])).rows[0].name,body={subject:'Locked metadata subject',message:'Locked metadata body',profileId:g.profile},key=uuid(),id=uuid();let pending:Promise<unknown>|undefined;let receipt:Record<string,unknown>|undefined;
      try {
        await withQueueTransaction(app,async(tx,q)=>{
          await tx.execute(sql`select id from user_accounts where id=${actors.operator.id} for no key update`);
          const at=await clockRequest(tx,null),after=await normalizeRequest(tx,'imbc_request',{id,legacy_source_id:null,legacy_source_hash:null,sender_user_id:actors.operator.id,operator_organization_id:actors.operator.organizationId,profile_id:g.profile,manufacturer_organization_id:g.org,subject:body.subject,message:body.message,status:'open',reply:null,replied_by:null,replied_at:null,created_at:at,updated_at:at}),party={senderId:actors.operator.id,operatorOrg:actors.operator.organizationId},staffView=await requestView(tx,'imbc_request',after,'staff',party);
          receipt=await requestView(tx,'imbc_request',after,'operator',party);
          pending=writer.query("update organizations set name='Later locked company name'where id=$1",[g.org]);
          await waitForRequestLock(async()=>!!(await pool.query('select cardinality(pg_blocking_pids($1))>0 waiting',[pid])).rows[0].waiting);
          const fingerprint=(await tx.execute<{fp:string}>(sql`select request_record_hash(jsonb_build_object('action','imbc_request.sent','profileId',${g.profile}::uuid,'requestId',null,'input',${JSON.stringify(body)}::jsonb))fp`)).rows[0]!.fp;
          await commitRequest(tx,q,boss,{kind:'imbc_request',actorId:actors.operator.id,actorOrg:actors.operator.organizationId,...party,before:null,after,beforeView:null,staffView,receipt,body,key,fingerprint,action:'imbc_request.sent',contactsId:null,contacts:[],ip:null});
        });
        await pending;expect((receipt!.profile as {organizationName:string}).organizationName).toBe(oldName);
        expect(await sendImbc(body,key)).toEqual(receipt);expect((await s.read(actors.operator,'imbc_request','operator',id)as {profile:{organizationName:string}}).profile.organizationName).toBe('Later locked company name');
        const audit=(await pool.query("select diff->'afterView'->'profile'->>'organizationName'name from audit_entries where object_id=$1 and action='imbc_request.sent'",[id])).rows[0].name;expect(audit).toBe(oldName);
        writeNativeArtifact('locked-metadata-history.json',JSON.stringify({writerPid:pid,actualBlockedWriter:true,receiptOriginalName:oldName,auditOriginalName:audit,laterCurrentName:'Later locked company name',historicalReplayExact:true},null,2)+'\n');
      } finally {await pending?.catch(()=>{});writer.release();await pool.query('update organizations set name=$1 where id=$2',[oldName,g.org]);}
    });
    it('corrected final locale and enabled-rule proof hold real writers through local transport acceptance',async()=>{
      await pool.query("update user_accounts set locale='en'where id=$1",[actors.operator.id]);
      const x=await sendImbc()as {id:string;updatedAt:string};await s.answer(actors.expert,'imbc_request',x.id,{reply:'Held current delivery proof',expectedUpdatedAt:x.updatedAt},uuid());
      const job=await requestJob(x.id,'NOT-08'),m=await localRequestMail(),{MailService}=await import('../src/mail/mail.service.js'),w1=await pool.connect(),w2=await pool.connect(),pid1=(await w1.query('select pg_backend_pid()pid')).rows[0].pid,pid2=(await w2.query('select pg_backend_pid()pid')).rows[0].pid;
      let p1:Promise<unknown>|undefined,p2:Promise<unknown>|undefined;const sent:Record<string,string>[]=[];
      const mail=new MailService({sendMail:async(v:Record<string,string>)=>{
        expect(v.to).toMatch(/\.local$/);
        p1=w1.query("update user_accounts set locale='ru'where id=$1",[actors.operator.id]);p2=w2.query("update notification_rule set enabled=false where code='NOT-08'");
        await waitForRequestLock(async()=>!!(await pool.query('select cardinality(pg_blocking_pids($1))>0 and cardinality(pg_blocking_pids($2))>0 waiting',[pid1,pid2])).rows[0].waiting);
        expect((await pool.query('select locale from user_accounts where id=$1',[actors.operator.id])).rows[0].locale).toBe('en');
        expect((await pool.query("select enabled from notification_rule where code='NOT-08'")).rows[0].enabled).toBe(true);sent.push(v);
      }}as never,{MAIL_FROM:'platform@requests.local'}as never,m.db),d=new m.NotificationDispatcher(m.db,mail,m.DEFAULT_RECIPIENT_RESOLVERS,m.render);
      try {
        expect(await d.runJob(job)).toMatchObject({sent:1});await Promise.all([p1,p2]);expect(sent).toHaveLength(1);
        expect((await pool.query('select language from notification where related_object_id=$1',[job.related.id])).rows).toEqual([{language:'en'}]);
        expect((await pool.query('select locale from user_accounts where id=$1',[actors.operator.id])).rows[0].locale).toBe('ru');
        await pool.query("update notification_rule set enabled=true where code='NOT-08'");expect(await d.runJob(job)).toMatchObject({sent:0,duplicates:1});expect(sent).toHaveLength(1);
        writeNativeArtifact('locked-final-delivery.json',JSON.stringify({writerPids:[pid1,pid2],bothActualBlocked:true,localeAtAcceptance:'en',enabledAtAcceptance:true,laterCurrentLocale:'ru',journalLanguage:'en',physicalLocalTransportCalls:1,sameEventDuplicate:true},null,2)+'\n');
      } finally {await Promise.allSettled([p1,p2].filter((p):p is Promise<unknown>=>!!p));w1.release();w2.release();await pool.query("update notification_rule set enabled=true where code='NOT-08'");await pool.query("update user_accounts set locale='en'where id=$1",[actors.operator.id]);}
    });

    // V2 additive original Astra SMTP probes, literal unchanged fragments.

    it.each(['en','ru','kk'] as const)('Astra SMTP current locale Text/HTML and journal agree after late change: %s',async locale=>{
      const api=mailpitUrl;
      await clearRequestsMail();
      const {MailService}=await import('../src/mail/mail.service.js');
      const transport=requestsTransport();
      await pool.query("update user_accounts set locale='en'where id=$1",[actors.operator.id]);
      const x=await sendImbc()as {id:string;updatedAt:string};await s.answer(actors.expert,'imbc_request',x.id,{reply:'Actual SMTP current language answer',expectedUpdatedAt:x.updatedAt},uuid());
      const job=await requestJob(x.id,'NOT-08'),m=await localRequestMail(),mail=new MailService({sendMail:async(v:any)=>{expect(v.to).toMatch(/\.local$/);return transport.sendMail(v)}}as never,{MAIL_FROM:'platform@requests.local'}as never,m.db),original=mail.sendOnceGuarded.bind(mail);
      const spy=vi.spyOn(mail,'sendOnceGuarded').mockImplementation(async(...args)=>{await pool.query('update user_accounts set locale=$1 where id=$2',[locale,actors.operator.id]);return original(...args);});
      try {
        const d=new m.NotificationDispatcher(m.db,mail,m.DEFAULT_RECIPIENT_RESOLVERS,m.render);
        expect(await d.runJob(job)).toMatchObject({sent:1,duplicates:0});
        const list=await(await fetch(api+'/api/v1/messages')).json()as {messages:{ID:string}[]};expect(list.messages).toHaveLength(1);
        const actual=await(await fetch(api+'/api/v1/message/'+list.messages[0]!.ID)).json()as {Text:string;HTML:string;Subject:string};
        const {requestPersonRecipients}=await import('../src/notifications/request-notifications.js'),recipient=(await requestPersonRecipients(m.db,job))[0]!,expected=await m.render(job.rule,locale,job.params,job,recipient);
        expect(actual.Subject).toBe(expected.subject);expect(actual.Text.replace(/\r\n/g,'\n').trim()).toBe(expected.text.trim());expect(actual.HTML.replace(/\r\n/g,'\n').trim()).toBe(expected.html.trim());
        const journal=(await pool.query('select language from notification where related_object_id=$1',[job.related.id])).rows;expect(journal).toEqual([{language:locale}]);
        expect(await d.runJob(job)).toMatchObject({sent:0,duplicates:1});expect((await(await fetch(api+'/api/v1/messages')).json()as {messages:unknown[]}).messages).toHaveLength(1);
        writeNativeArtifact('actual-smtp-'+locale+'.json',JSON.stringify({locale,actual,journal,deduplicated:true},null,2)+'\n');
      }finally{spy.mockRestore();transport.close();await pool.query("update user_accounts set locale='en'where id=$1",[actors.operator.id]);}
    });
    it.each(['none','before-resolution','after-final-guard'] as const)('Astra SMTP observer collision is excluded through final delivery: %s',async when=>{
      const api=mailpitUrl;await clearRequestsMail();
      const {MailService}=await import('../src/mail/mail.service.js'),{requestContactRecipients}=await import('../src/notifications/request-notifications.js');
      const transport=requestsTransport();
      const x=await sendMfg()as {id:string},job=await requestJob(x.id,'NOT-13'),m=await localRequestMail(),target=(await requestContactRecipients(m.db,job))[0]!.email;
      expect((await pool.query('select id from user_accounts where lower(btrim(email))=lower(btrim($1))',[target])).rows).toHaveLength(0);
      const old=(await pool.query('select email from user_accounts where id=$1',[actors.observer.id])).rows[0].email;
      let moved=false,writerBlocked=false;const writer=await pool.connect();await writer.query("set statement_timeout='800ms'");
      const move=async()=>{try{await writer.query('update user_accounts set email=$1 where id=$2',[target,actors.observer.id]);moved=true;}catch(e){if((e as {code?:string}).code==='57014')writerBlocked=true;else throw e;}};
      const mail=new MailService({sendMail:async(v:any)=>{expect(v.to).toMatch(/\.local$/);return transport.sendMail(v)}}as never,{MAIL_FROM:'platform@requests.local'}as never,m.db),original=mail.sendOnceGuarded.bind(mail);
      const spy=vi.spyOn(mail,'sendOnceGuarded').mockImplementation(async(entry,rendered,guard)=>original(entry,rendered,async tx=>{const proof=await guard(tx);if(when==='after-final-guard'&&entry.to.toLowerCase()===target.toLowerCase())await move();return proof;}));
      try {
        if(when==='before-resolution')await move();
        const d=new m.NotificationDispatcher(m.db,mail,m.DEFAULT_RECIPIENT_RESOLVERS,m.render),result=await d.runJob(job);
        const list=await(await fetch(api+'/api/v1/messages')).json()as {messages:{ID:string;To:{Address:string}[]}[]};
        const targetMessages=list.messages.filter(x=>x.To.some(to=>to.Address.toLowerCase()===target.toLowerCase()));
        const journal=(await pool.query('select recipient_email,language from notification where related_object_id=$1',[job.related.id])).rows;
        writeNativeArtifact('observer-'+when+'.json',JSON.stringify({when,moved,writerBlocked,result,targetMessages:targetMessages.length,currentRole:(await pool.query('select role from user_accounts where lower(email)=lower($1)',[target])).rows,journal},null,2)+'\n');
        expect(targetMessages,'current observer must not receive NOT13 if change committed before SMTP').toHaveLength(moved?0:1);
      }finally{spy.mockRestore();transport.close();writer.release();await pool.query('update user_accounts set email=$1 where id=$2',[old,actors.observer.id]);}
    });

    it.each(['before-final-guard','after-final-guard'] as const)('Astra contact locale uses newly current manufacturer account: %s',async when=>{
      const api=mailpitUrl;await clearRequestsMail();
      const {MailService}=await import('../src/mail/mail.service.js'),{requestContactRecipients}=await import('../src/notifications/request-notifications.js');
      const transport=requestsTransport();
      const x=await sendMfg()as {id:string},job=await requestJob(x.id,'NOT-13'),m=await localRequestMail(),recipients=await requestContactRecipients(m.db,job),target=recipients[0]!.email,id=recipients[0]!.languageAccountId!;
      const old=(await pool.query('select role,locale,organization_id from user_accounts where id=$1',[id])).rows[0];
      await pool.query("update user_accounts set role='operator',locale='en'where id=$1",[id]);
      expect((await pool.query("select id from user_accounts where organization_id=$1 and role='manufacturer'",[old.organization_id])).rows).toHaveLength(0);
      let replacement:string|undefined,writerBlocked=false;const writer=await pool.connect();await writer.query("set statement_timeout='800ms'");
      const insert=async()=>{try{replacement=(await writer.query("insert into user_accounts(organization_id,email,role,state,locale)values($1,$2,'manufacturer','active','ru')returning id",[old.organization_id,uuid()+'@replacement.requests.local'])).rows[0].id;}catch(e){if((e as {code?:string}).code==='57014')writerBlocked=true;else throw e;}};
      const mail=new MailService({sendMail:async(v:any)=>{expect(v.to).toMatch(/\.local$/);return transport.sendMail(v)}}as never,{MAIL_FROM:'platform@requests.local'}as never,m.db),original=mail.sendOnceGuarded.bind(mail);
      const spy=vi.spyOn(mail,'sendOnceGuarded').mockImplementation(async(entry,rendered,guard)=>original(entry,rendered,async tx=>{const proof=await guard(tx);if(when==='after-final-guard'&&entry.to.toLowerCase()===target.toLowerCase())await insert();return proof;}));
      try{
        if(when==='before-final-guard')await insert();
        const d=new m.NotificationDispatcher(m.db,mail,m.DEFAULT_RECIPIENT_RESOLVERS,m.render),result=await d.runJob(job);
        const list=await(await fetch(api+'/api/v1/messages')).json()as {messages:{ID:string;To:{Address:string}[]}[]},one=list.messages.find(x=>x.To.some(t=>t.Address.toLowerCase()===target.toLowerCase()))!;expect(one).toBeTruthy();
        const actual=await(await fetch(api+'/api/v1/message/'+one.ID)).json()as {Text:string;HTML:string;Subject:string};
        const journal=(await pool.query('select language from notification where related_object_id=$1 and lower(recipient_email)=lower($2)',[job.related.id,target])).rows;
        const expectedLocale=replacement?'ru':'kk',expected=await m.render(job.rule,expectedLocale,job.params,job,recipients[0]);
        writeNativeArtifact('contact-replacement-'+when+'.json',JSON.stringify({when,replacementInserted:!!replacement,writerBlocked,result,journal,actual,currentManufacturerAccounts:(await pool.query("select role,locale from user_accounts where organization_id=$1 and role='manufacturer'",[old.organization_id])).rows},null,2)+'\n');
        expect(journal,'new current account committed before SMTP must determine contact locale').toEqual([{language:expectedLocale}]);
        expect(actual.Text.replace(/\r\n/g,'\n').trim()).toBe(expected.text.trim());expect(actual.HTML.replace(/\r\n/g,'\n').trim()).toBe(expected.html.trim());
      }finally{spy.mockRestore();transport.close();writer.release();if(replacement)await pool.query('delete from user_accounts where id=$1',[replacement]);await pool.query('update user_accounts set role=$1,locale=$2 where id=$3',[old.role,old.locale,id]);}
    });
    async function v2Smtp() {
      const api=mailpitUrl;
      await clearRequestsMail();
      const {MailService}=await import('../src/mail/mail.service.js'),m=await localRequestMail();
      const transport=requestsTransport();
      const mail=new MailService({sendMail:async(v:any)=>{expect(v.to).toMatch(/\.local$/);return transport.sendMail(v)}}as never,{MAIL_FROM:'platform@requests.local'}as never,m.db);
      return {...m,api,transport,mail,d:new m.NotificationDispatcher(m.db,mail,m.DEFAULT_RECIPIENT_RESOLVERS,m.render)};
    }
    async function v2Actual(m:Awaited<ReturnType<typeof v2Smtp>>,target:string) {
      const list=await(await fetch(m.api+'/api/v1/messages')).json()as {messages:{ID:string;To:{Address:string}[]}[]};
      const found=list.messages.filter(x=>x.To.some(t=>t.Address.toLowerCase()===target.toLowerCase()));
      const actual=[] as {Text:string;HTML:string;Subject:string}[];
      for(const row of found)actual.push(await(await fetch(m.api+'/api/v1/message/'+row.ID)).json()as {Text:string;HTML:string;Subject:string});
      return actual;
    }
    async function v2Mime(m:Awaited<ReturnType<typeof v2Smtp>>,job:any,recipient:any,locale:'en'|'ru'|'kk',actual:{Text:string;HTML:string;Subject:string}) {
      const expected=await m.render(job.rule,locale,job.params,job,recipient);
      expect(actual.Subject).toBe(expected.subject);expect(actual.Text.replace(/\r\n/g,'\n').trim()).toBe(expected.text.trim());expect(actual.HTML.replace(/\r\n/g,'\n').trim()).toBe(expected.html.trim());
    }
    it.each(['observer-email','missing-account-insert'] as const)('v2 SMTP queued predicate writer waits until delivery, next event rechecks: %s',async kind=>{
      const m=await v2Smtp(),{requestContactRecipients}=await import('../src/notifications/request-notifications.js');
      const x=await sendMfg()as {id:string},job=await requestJob(x.id,'NOT-13'),recipient=(await requestContactRecipients(m.db,job))[0]!,target=recipient.email,id=recipient.languageAccountId!;
      const oldObserver=(await pool.query('select email from user_accounts where id=$1',[actors.observer.id])).rows[0].email,oldAccount=(await pool.query('select role,locale,organization_id from user_accounts where id=$1',[id])).rows[0];
      const writer=await pool.connect();await writer.query("set statement_timeout='10s'");const pid=(await writer.query('select pg_backend_pid()pid')).rows[0].pid;
      let pending:Promise<any>|undefined,committed=false,replacement:string|undefined,queued=false,waitProof:any;const timeline:string[]=[];
      if(kind==='missing-account-insert')await pool.query("update user_accounts set role='operator',locale='en'where id=$1",[id]);
      const original=m.mail.sendOnceGuarded.bind(m.mail),spy=vi.spyOn(m.mail,'sendOnceGuarded').mockImplementation(async(entry,rendered,guard)=>original(entry,rendered,async tx=>{
        const proof=await guard(tx);
        if(entry.to.toLowerCase()===target.toLowerCase()&&!queued){
          queued=true;timeline.push('guard-proved');
          pending=(kind==='observer-email'?writer.query('update user_accounts set email=$1 where id=$2',[target,actors.observer.id]):writer.query("insert into user_accounts(organization_id,email,role,state,locale)values($1,$2,'manufacturer','active','ru')returning id",[oldAccount.organization_id,uuid()+'@queued.requests.local'])).then(r=>{committed=true;replacement=kind==='missing-account-insert'?r.rows[0].id:undefined;timeline.push('writer-committed');return r;});
          // Attach rejection immediately; the original promise still reports errors to await.
          void pending.catch(()=>{});
          await waitForRequestLock(async()=>!!(await pool.query("select wait_event='advisory' and cardinality(pg_blocking_pids(pid))>0 waiting from pg_stat_activity where pid=$1",[pid])).rows[0]?.waiting);
          waitProof=(await pool.query('select pid,wait_event_type,wait_event,pg_blocking_pids(pid) blockers from pg_stat_activity where pid=$1',[pid])).rows[0];expect(committed).toBe(false);
          if(kind==='observer-email')expect((await pool.query('select email from user_accounts where id=$1',[actors.observer.id])).rows[0].email).toBe(oldObserver);
          else expect((await pool.query("select id from user_accounts where organization_id=$1 and role='manufacturer'",[oldAccount.organization_id])).rows).toHaveLength(0);
          timeline.push('writer-waiting-before-smtp');
        }
        return proof;
      }));
      // Acceptance happens while shared authority fence remains held and writer cannot commit.
      const underlying=(m.mail as any).mailer;
      const sendSpy=vi.spyOn(underlying,'sendMail').mockImplementation(async(v:any)=>{if(v.to.toLowerCase()===target.toLowerCase()&&!timeline.includes('smtp-accepted')){expect(committed).toBe(false);const r=await m.transport.sendMail(v);expect(committed).toBe(false);timeline.push('smtp-accepted');return r;}return m.transport.sendMail(v);});
      try {
        expect((await m.d.runJob(job)as {sent:number}).sent).toBeGreaterThanOrEqual(1);await pending;expect(committed).toBe(true);
        const actual=await v2Actual(m,target);expect(actual).toHaveLength(1);
        const locale=kind==='missing-account-insert'?'kk':oldAccount.locale as 'en'|'ru'|'kk';await v2Mime(m,job,recipient,locale,actual[0]!);
        expect((await pool.query('select language from notification where related_object_id=$1 and lower(recipient_email)=lower($2)',[job.related.id,target])).rows).toEqual([{language:locale}]);
        expect(timeline.indexOf('smtp-accepted')).toBeLessThan(timeline.indexOf('writer-committed'));
        const next=await sendMfg()as {id:string},nextJob=await requestJob(next.id,'NOT-13');expect((await m.d.runJob(nextJob)as {sent:number}).sent).toBeGreaterThanOrEqual(0);
        const nextActual=await v2Actual(m,target);
        if(kind==='observer-email'){expect(nextActual).toHaveLength(1);expect((await pool.query('select id from notification where related_object_id=$1 and lower(recipient_email)=lower($2)',[nextJob.related.id,target])).rows).toHaveLength(0);}
        else {expect(nextActual).toHaveLength(2);await v2Mime(m,nextJob,(await requestContactRecipients(m.db,nextJob))[0]!,'ru',nextActual[0]!);expect((await pool.query('select language from notification where related_object_id=$1 and lower(recipient_email)=lower($2)',[nextJob.related.id,target])).rows).toEqual([{language:'ru'}]);}
        const before=(await(await fetch(m.api+'/api/v1/messages')).json()as {messages:unknown[]}).messages.length;
        expect((await m.d.runJob(nextJob)as {sent:number}).sent).toBe(0);expect((await(await fetch(m.api+'/api/v1/messages')).json()as {messages:unknown[]}).messages).toHaveLength(before);
        writeNativeArtifact('v2-queued-'+kind+'.json',JSON.stringify({kind,waitProof,timeline,actual,nextActual,writerCommitted:true,sameEventNoExtraSend:true},null,2)+'\n');
      }finally{sendSpy.mockRestore();spy.mockRestore();await pending?.catch(()=>{});writer.release();m.transport.close();if(replacement)await pool.query('delete from user_accounts where id=$1',[replacement]);await pool.query('update user_accounts set email=$1 where id=$2',[oldObserver,actors.observer.id]);await pool.query('update user_accounts set role=$1,locale=$2 where id=$3',[oldAccount.role,oldAccount.locale,id]);}
    });
    it.each(['observer-email','requester-locale'] as const)('v2 SMTP writer starts before guard, guard waits and reads committed authority: %s',async kind=>{
      const m=await v2Smtp(),{requestContactRecipients,requestPersonRecipients}=await import('../src/notifications/request-notifications.js');
      let job:any,recipient:any;
      if(kind==='observer-email'){const x=await sendMfg()as {id:string};job=await requestJob(x.id,'NOT-13');recipient=(await requestContactRecipients(m.db,job))[0]!;}
      else {const x=await sendImbc()as {id:string;updatedAt:string};await s.answer(actors.expert,'imbc_request',x.id,{reply:'Before-guard locale writer',expectedUpdatedAt:x.updatedAt},uuid());job=await requestJob(x.id,'NOT-08');recipient=(await requestPersonRecipients(m.db,job))[0]!;}
      const id=kind==='observer-email'?actors.observer.id:actors.operator.id,old=(await pool.query('select email,locale from user_accounts where id=$1',[id])).rows[0],writer=await pool.connect();await writer.query("set statement_timeout='10s'");await writer.query('begin');
      if(kind==='observer-email')await writer.query('update user_accounts set email=$1 where id=$2',[recipient.email,id]);else await writer.query("update user_accounts set locale='ru'where id=$1",[id]);
      let readerPid:number|undefined;const {sql}=await import('drizzle-orm'),original=m.mail.sendOnceGuarded.bind(m.mail),spy=vi.spyOn(m.mail,'sendOnceGuarded').mockImplementation(async(entry,rendered,guard)=>original(entry,rendered,async tx=>{readerPid=(await tx.execute<{pid:number}>(sql`select pg_backend_pid()pid`)).rows[0]!.pid;return guard(tx);}));
      const pending=m.d.runJob(job);void pending.catch(()=>{});
      try {
        await waitForRequestLock(async()=>readerPid!==undefined&&!!(await pool.query("select wait_event='advisory' and cardinality(pg_blocking_pids(pid))>0 waiting from pg_stat_activity where pid=$1",[readerPid])).rows[0]?.waiting);
        expect(await v2Actual(m,recipient.email)).toHaveLength(0);await writer.query('commit');const result=await pending,actual=await v2Actual(m,recipient.email);
        if(kind==='observer-email'){expect(actual).toHaveLength(0);expect((await pool.query('select id from notification where related_object_id=$1 and lower(recipient_email)=lower($2)',[job.related.id,recipient.email])).rows).toHaveLength(0);}
        else{expect(actual).toHaveLength(1);await v2Mime(m,job,recipient,'ru',actual[0]!);expect((await pool.query('select language from notification where related_object_id=$1',[job.related.id])).rows).toEqual([{language:'ru'}]);}
        writeNativeArtifact('v2-before-'+kind+'.json',JSON.stringify({kind,readerPid,readerActuallyWaited:true,result,actual},null,2)+'\n');
      }finally{await writer.query('rollback');await pending.catch(()=>{});spy.mockRestore();writer.release();m.transport.close();await pool.query('update user_accounts set email=$1,locale=$2 where id=$3',[old.email,old.locale,id]);}
    });
    it('v2 predicate fence privileges, fixed functions and statement column scope',async()=>{
      const p=(await app.query("select has_function_privilege(current_user,'request_identity_snapshot_lock()','EXECUTE') reader,has_function_privilege(current_user,'request_identity_write_barrier()','EXECUTE') writer,has_table_privilege(current_user,'notification_rule','UPDATE') rule_update,has_table_privilege(current_user,'notification_rule','INSERT') rule_insert")).rows[0];expect(p).toEqual({reader:true,writer:false,rule_update:false,rule_insert:false});
      const funcs=(await pool.query("select proname,prosecdef,proconfig,pg_get_function_identity_arguments(oid)args from pg_proc where proname in('request_identity_snapshot_lock','request_identity_write_barrier')order by proname")).rows;
      expect(funcs).toHaveLength(2);for(const f of funcs){expect(f.prosecdef).toBe(true);expect(f.args).toBe('');expect(f.proconfig).toContain('search_path=pg_catalog, public');expect(f.proconfig).toContain('lock_timeout=2s');}
      const definitions=(await pool.query("select pg_get_triggerdef(oid)def from pg_trigger where tgname in('request_account_identity_write','request_organization_identity_write','request_notice_rule_write')order by tgname")).rows;
      expect(definitions).toHaveLength(3);for(const {def}of definitions){expect(def).toContain('BEFORE INSERT OR DELETE OR UPDATE OF');expect(def).toContain('FOR EACH STATEMENT');expect(def).toContain('TRUNCATE');expect(def).not.toContain('full_name');expect(def).not.toContain('last_login');}
      await expect(app.query('select request_identity_write_barrier()')).rejects.toMatchObject({code:'42501'});
      await expect(app.query('alter table user_accounts disable trigger request_account_identity_write')).rejects.toMatchObject({code:'42501'});
      writeNativeArtifact('v2-protocol-privileges.json',JSON.stringify({p,funcs,definitions},null,2)+'\n');
    });
    it('v2 pre-held identity tuple cannot deadlock snapshot reader, unrelated update proceeds',async()=>{
      const reader=await app.connect(),writer=await pool.connect(),id=actors.observer.id,old=(await pool.query('select full_name,locale from user_accounts where id=$1',[id])).rows[0],pid=(await writer.query('select pg_backend_pid()pid')).rows[0].pid;let pending:Promise<any>|undefined;
      try{
        await writer.query("set statement_timeout='10s'");await writer.query('begin');await writer.query('select id from user_accounts where id=$1 for update',[id]);
        await reader.query('begin');await reader.query('select request_identity_snapshot_lock()');
        // Plain authority MVCC reads do not wait on tuple holders; no advisory→row cycle.
        expect((await reader.query('select locale from user_accounts where id=$1',[id])).rows[0].locale).toBe(old.locale);
        await writer.query("update user_accounts set full_name='Unrelated identity display change'where id=$1",[id]);
        pending=writer.query("update user_accounts set locale='ru'where id=$1",[id]);void pending.catch(()=>{});
        await waitForRequestLock(async()=>!!(await pool.query("select wait_event='advisory'and cardinality(pg_blocking_pids(pid))>0 waiting from pg_stat_activity where pid=$1",[pid])).rows[0]?.waiting);
        await reader.query('commit');await pending;await writer.query('rollback');
        expect((await pool.query('select full_name,locale from user_accounts where id=$1',[id])).rows[0]).toEqual(old);
        writeNativeArtifact('v2-preheld-tuple.json',JSON.stringify({pid,plainReadCompleted:true,unrelatedUpdateCompleted:true,identityUpdateActuallyWaited:true,rollbackRestored:true},null,2)+'\n');
      }finally{await reader.query('rollback');await pending?.catch(()=>{});await writer.query('rollback');reader.release();writer.release();}
    });
    it.each([
      ['account-id','update user_accounts set id=id where id=$1'],['account-role','update user_accounts set role=role where id=$1'],['account-org','update user_accounts set organization_id=organization_id where id=$1'],['account-state','update user_accounts set state=state where id=$1'],['account-delete','delete from user_accounts where id=$1'],
      ['org-type','update organizations set type=type where id=$1'],['org-mailbox','update organizations set notification_mailbox=notification_mailbox where id=$1'],['rule-recipient',"update notification_rule set recipient_rule=recipient_rule where code='NOT-13'"],['rule-enabled',"update notification_rule set enabled=enabled where code='NOT-13'"],['account-truncate','truncate user_accounts cascade'],
    ])('v2 identity statement writer path waits before mutation: %s',async(label,query)=>{
      const reader=await app.connect(),writer=await pool.connect(),pid=(await writer.query('select pg_backend_pid()pid')).rows[0].pid;let pending:Promise<any>|undefined;
      const id=label.startsWith('org-')?actors.operator.organizationId:actors.observer.id;
      // Deleting a referenced observer is safe in this standalone created fixture account.
      const deleteId=label==='account-delete'?(await pool.query("insert into user_accounts(organization_id,email,role,state)values($1,$2,'observer','active')returning id",[actors.observer.organizationId,uuid()+'@delete.requests.local'])).rows[0].id:undefined;
      try{
        await reader.query('begin');await reader.query('select request_identity_snapshot_lock()');await writer.query("set statement_timeout='10s'");await writer.query('begin');
        pending=writer.query(query,query.includes('$1')?[deleteId??id]:[]);void pending.catch(()=>{});
        await waitForRequestLock(async()=>!!(await pool.query("select wait_event='advisory'and cardinality(pg_blocking_pids(pid))>0 waiting from pg_stat_activity where pid=$1",[pid])).rows[0]?.waiting);
        await reader.query('commit');
        if (label === 'account-truncate')
          await expect(pending).rejects.toMatchObject({code:'23514',message:accountTruncateDenial});
        else await pending;
        await writer.query('rollback');
      }finally{await reader.query('rollback');await pending?.catch(()=>{});await writer.query('rollback');reader.release();writer.release();if(deleteId)await pool.query('delete from user_accounts where id=$1',[deleteId]);}
    });
    it('v2 fence lock timeout abort releases locks and leaves account unchanged',async()=>{
      const reader=await app.connect(),writer=await pool.connect(),id=actors.operator.id,old=(await pool.query('select locale from user_accounts where id=$1',[id])).rows[0].locale;
      try{
        await reader.query('begin');await reader.query('select request_identity_snapshot_lock()');await writer.query("set statement_timeout='10s'");await writer.query('begin');const at=Date.now();
        await expect(writer.query("update user_accounts set locale='ru'where id=$1",[id])).rejects.toMatchObject({code:'55P03',message:'canceling statement due to lock timeout'});
        const elapsed=Date.now()-at;expect(elapsed).toBeGreaterThanOrEqual(1800);expect(elapsed).toBeLessThan(5000);await writer.query('rollback');await reader.query('commit');
        expect((await pool.query('select locale from user_accounts where id=$1',[id])).rows[0].locale).toBe(old);
        await writer.query('begin');await writer.query("update user_accounts set locale='ru'where id=$1",[id]);await writer.query('rollback');
        writeNativeArtifact('v2-timeout.json',JSON.stringify({sqlstate:'55P03',elapsed,accountUnchanged:true,retryLockReleased:true},null,2)+'\n');
      }finally{await reader.query('rollback');await writer.query('rollback');reader.release();writer.release();}
    });
    it('v2 SMTP two concurrent deliveries retain shared fence until both finish',async()=>{
      const m=await v2Smtp(),{requestPersonRecipients}=await import('../src/notifications/request-notifications.js');await pool.query("update user_accounts set locale='en'where id=$1",[actors.operator.id]);
      const jobs=[]as any[];
      for(let i=0;i<2;i++){const x=await sendImbc()as {id:string;updatedAt:string};await s.answer(actors.expert,'imbc_request',x.id,{reply:'Concurrent fenced delivery '+i,expectedUpdatedAt:x.updatedAt},uuid());jobs.push(await requestJob(x.id,'NOT-08'));}
      let entered=0,committed=false;const releases: (()=>void)[]=[],timeline:string[]=[],writer=await pool.connect(),pid=(await writer.query('select pg_backend_pid()pid')).rows[0].pid;
      const spy=vi.spyOn((m.mail as any).mailer,'sendMail').mockImplementation(async(v:any)=>{const index=entered++;timeline.push('entered-'+index);await new Promise<void>(r=>releases[index]=r);expect(committed).toBe(false);const result=await m.transport.sendMail(v);timeline.push('accepted-'+index);return result;});
      const d1=m.d.runJob(jobs[0]),d2=m.d.runJob(jobs[1]);void d1.catch(()=>{});void d2.catch(()=>{});let pending:Promise<any>|undefined;
      try{
        await waitForRequestLock(async()=>entered===2);pending=writer.query("update user_accounts set locale='ru'where id=$1",[actors.operator.id]).then(r=>{committed=true;timeline.push('writer-committed');return r;});void pending.catch(()=>{});
        await waitForRequestLock(async()=>!!(await pool.query("select wait_event='advisory'and cardinality(pg_blocking_pids(pid))>0 waiting from pg_stat_activity where pid=$1",[pid])).rows[0]?.waiting);
        releases[0]!();await Promise.race([d1,d2]);expect(committed).toBe(false);expect((await pool.query('select locale from user_accounts where id=$1',[actors.operator.id])).rows[0].locale).toBe('en');releases[1]!();expect((await d1 as {sent:number}).sent).toBe(1);expect((await d2 as {sent:number}).sent).toBe(1);await pending;
        const recipient=(await requestPersonRecipients(m.db,jobs[0]))[0]!,actual=await v2Actual(m,recipient.email);expect(actual).toHaveLength(2);
        for(const job of jobs){const expected=await m.render(job.rule,'en',job.params,job,recipient);expect(actual.some(a=>a.Text.replace(/\r\n/g,'\n').trim()===expected.text.trim()&&a.HTML.replace(/\r\n/g,'\n').trim()===expected.html.trim())).toBe(true);expect((await pool.query('select language from notification where related_object_id=$1',[job.related.id])).rows).toEqual([{language:'en'}]);}
        expect(timeline.indexOf('writer-committed')).toBeGreaterThan(timeline.indexOf('accepted-0'));expect(timeline.indexOf('writer-committed')).toBeGreaterThan(timeline.indexOf('accepted-1'));
        writeNativeArtifact('v2-two-readers.json',JSON.stringify({pid,timeline,actual,bothJournalLanguage:'en',currentLocale:'ru'},null,2)+'\n');
      }finally{releases.forEach(r=>r());await Promise.allSettled([d1,d2,pending].filter(Boolean));spy.mockRestore();writer.release();m.transport.close();await pool.query("update user_accounts set locale='en'where id=$1",[actors.operator.id]);}
    });

    it('joined password change reactivates the requester while the guarded reply journals and delivers exactly once', async () => {
      const { sql } = await import('drizzle-orm');
      const { requestPersonRecipients } = await import('../src/notifications/request-notifications.js');
      const subject = uuid(), eventKey = 'fixture:request-reply:password:' + uuid();
      const email = 'password-reply-' + uuid() + '@requests.local';
      const { id, auth_version: authVersion } = (await pool.query<{ id: string; auth_version: number }>(
        `insert into user_accounts(organization_id,email,role,state,locale,idp_subject)
         values($1,$2,'operator','active','kk',$3) returning id,auth_version`,
        [actors.operator.organizationId, email, subject],
      )).rows[0]!;
      const operator: AuthUser = { ...actors.operator, id, email, locale: 'kk' };
      const published = await seedSubmissionProfile(pool);
      await workflow.verify(published);
      await workflow.green(published);
      await workflow.addSurvey(published);
      const profileFacts = async () => ({
        quarterly: (await pool.query('select * from profile_update_status where profile_id=$1', [published.profile])).rows,
        survey: (await pool.query('select * from site_survey_publication_state where profile_id=$1', [published.profile])).rows,
        surveyNotices: (await pool.query('select * from site_survey_notice_outbox where profile_id=$1 order by generation', [published.profile])).rows,
      });
      const baseline = await profileFacts();
      expect(baseline.quarterly).toHaveLength(1);
      expect(baseline.quarterly[0]?.state).toBe('active');
      expect(baseline.survey).toHaveLength(1);
      expect(baseline.survey[0]?.site_surveyed).toBe(true);
      expect(baseline.surveyNotices).toHaveLength(1);
      const request = await s.create(operator, 'imbc_request', {
        subject: 'Question during password change', message: 'A normal question about the verified profile', profileId: published.profile,
      }, uuid()) as { id: string; updatedAt: string };
      await s.answer(actors.expert, 'imbc_request', request.id, {
        reply: 'Normal reply during password change', expectedUpdatedAt: request.updatedAt,
      }, uuid());
      const job = await requestJob(request.id, 'NOT-08');
      const m = await v2Smtp();
      const sessions = new SessionService(m.db, { PUBLIC_URL: 'https://requests.local' } as Env);
      const oldLogin = await sessions.create({
        userId: id, authVersion, idToken: null, idpSessionId: uuid(), idpAuthTime: new Date(Date.now() - 60_000),
        ip: null, userAgent: null,
      });
      await pool.query('update sessions set mfa_passed=true where id=$1', [oldLogin.id]);
      const device = await sessions.trustDevice(id, oldLogin.id);
      expect(device).not.toBeNull();
      expect(await sessions.resolve(oldLogin.token)).not.toBeNull();
      await pool.query("update user_accounts set state='inactive',inactive_since=clock_timestamp() where id=$1", [id]);
      const resetAt = new Date();
      const recipient = (await requestPersonRecipients(m.db, job))[0]!;
      expect(recipient.accountId).toBe(id);
      const original = m.mail.sendOnceGuarded.bind(m.mail);
      let release!: () => void;
      const resume = new Promise<void>(resolve => { release = resolve; });
      let guardPid: number | undefined;
      const guardSpy = vi.spyOn(m.mail, 'sendOnceGuarded').mockImplementation((entry, rendered, guard) =>
        original(entry, rendered, async tx => {
          const proof = await guard(tx);
          expect(proof).toBeTruthy();
          // This is after the recipient fence and before the journal INSERT checks its account FK.
          guardPid = (await tx.execute<{ pid: number }>(sql`select pg_backend_pid() pid`)).rows[0]!.pid;
          await resume;
          return proof;
        }),
      );
      const delivery = m.d.runJob(job);
      void delivery.catch(() => {});
      let reset: Promise<void> | undefined;
      try {
        await waitForRequestLock(async () => guardPid !== undefined);
        reset = sessions.revokeForPasswordChange(subject, resetAt, eventKey);
        void reset.catch(() => {});
        await waitForRequestLock(async () => (await pool.query<{ waiting: boolean }>(
          `select exists (select 1 from pg_locks l
           where l.locktype='advisory' and l.classid=7390039 and l.objid=1 and l.objsubid=2
             and l.mode='ExclusiveLock' and not l.granted and $1=any(pg_blocking_pids(l.pid))) waiting`, [guardPid],
        )).rows[0]!.waiting);
        expect((await pool.query('select state,auth_version from user_accounts where id=$1', [id])).rows)
          .toEqual([{ state: 'inactive', auth_version: authVersion }]);
        expect((await pool.query('select id from notification where related_object_id=$1', [job.related.id])).rows).toHaveLength(0);

        release();
        expect(await delivery).toMatchObject({ sent: 1, duplicates: 0 });
        await reset;
        guardSpy.mockRestore();
        const actual = await v2Actual(m, email);
        expect(actual).toHaveLength(1);
        await v2Mime(m, job, recipient, 'kk', actual[0]!);
        const journal = await pool.query(
          'select rule_code,user_account_id,language from notification where related_object_id=$1', [job.related.id],
        );
        expect(journal.rows).toEqual([{ rule_code: 'NOT-08', user_account_id: id, language: 'kk' }]);
        const changed = await pool.query('select state,auth_version,inactive_since,credentials_changed_at from user_accounts where id=$1', [id]);
        expect(changed.rows).toEqual([{ state: 'active', auth_version: authVersion + 1, inactive_since: null, credentials_changed_at: resetAt }]);
        expect(await sessions.resolve(oldLogin.token)).toBeNull();
        expect(await sessions.isTrustedDevice(id, device!.token)).toBe(false);
        await sessions.revokeForPasswordChange(subject, resetAt, eventKey);
        expect((await pool.query('select auth_version from user_accounts where id=$1', [id])).rows)
          .toEqual([{ auth_version: authVersion + 1 }]);
        const audit = (await pool.query(
          `select action,diff from audit_entries where object_id=$1 and is_account_event
           and action in ('account.reactivated','auth.credentials_changed') order by action`, [id],
        )).rows;
        expect(audit).toEqual([
          { action: 'account.reactivated', diff: { via: 'password_event' } },
          { action: 'auth.credentials_changed', diff: null },
        ]);
        expect(await m.d.runJob(job)).toMatchObject({ sent: 0, duplicates: 1 });
        expect(await v2Actual(m, email)).toHaveLength(1);
        expect(await profileFacts()).toEqual(baseline);
        writeNativeArtifact('requests-password-delivery-overlap.json', JSON.stringify({
          writerWaitedForReaderFenceBeforeJournal: true, finalAccountState: 'active', authVersionIncrease: 1,
          oldSessionRevoked: true, deviceTrustRevoked: true, auditActions: audit.map(row => row.action),
          passwordReplayDeduplicated: true, deliveryReplayDeduplicated: true,
          quarterlyLifecycleUnchanged: true, surveyPublicationAndNoticeUnchanged: true,
          rule: 'NOT-08', journalLanguage: 'kk', journalRows: journal.rowCount, physicalMessages: actual.length,
        }, null, 2) + '\n');
      } finally {
        release();
        await Promise.allSettled([delivery, reset]);
        guardSpy.mockRestore();
        m.transport.close();
      }
    });

    it('v2 SMTP single-client pool rerenders a changed locale under the current delivery snapshot', async () => {
      const m = await v2Smtp();
      const { sql } = await import('drizzle-orm');
      const { MailService } = await import('../src/mail/mail.service.js');
      const { createDatabaseNotificationRenderer } = await import('../src/notifications/database-renderer.js');
      const { requestPersonRecipients } = await import('../src/notifications/request-notifications.js');
      const address = new URL(assertNativeTestUrl(process.env.TEST_DATABASE_URL));
      address.username = rn;
      address.password = pw;
      const one = new pg.Pool({ connectionString: address.href, max: 1, connectionTimeoutMillis: 800 });
      const db = drizzle(one, { schema, casing: 'snake_case' }) as Database;
      const render = createDatabaseNotificationRenderer(db, 'https://requests.local');
      const mail = new MailService({ sendMail: async (letter: { to: string }) => {
        expect(letter.to).toMatch(/\.local$/);
        expect(one.waitingCount).toBe(0);
        return m.transport.sendMail(letter);
      } } as never, { MAIL_FROM: 'platform@requests.local' } as never, db);
      const dispatcher = new m.NotificationDispatcher(db, mail, m.DEFAULT_RECIPIENT_RESOLVERS, render);
      const original = mail.sendOnceGuarded.bind(mail);
      const isolation: string[] = [];
      const setLocale = async (locale: 'en' | 'ru') => pool.query('update user_accounts set locale=$1 where id=$2', [locale, actors.operator.id]);
      const spy = vi.spyOn(mail, 'sendOnceGuarded').mockImplementation(async (entry, rendered, guard) => {
        await setLocale('ru');
        return original(entry, rendered, async tx => {
          const mode = await tx.execute<{ mode: string }>(sql`select current_setting('transaction_isolation') mode`);
          isolation.push(mode.rows[0]!.mode);
          return guard(tx);
        });
      });
      try {
        await one.query("set default_transaction_isolation='repeatable read'");
        await setLocale('en');
        const request = await sendImbc() as { id: string; updatedAt: string };
        await s.answer(actors.expert, 'imbc_request', request.id, { reply: 'One client renders the current locale', expectedUpdatedAt: request.updatedAt }, uuid());
        const job = await requestJob(request.id, 'NOT-08');
        const recipient = (await requestPersonRecipients(db, job))[0]!;
        expect(await dispatcher.runJob(job)).toMatchObject({ sent: 1, duplicates: 0 });
        const actual = await v2Actual(m, recipient.email);
        expect(actual).toHaveLength(1);
        await v2Mime(m, job, recipient, 'ru', actual[0]!);
        expect((await pool.query('select language from notification where related_object_id=$1', [job.related.id])).rows).toEqual([{ language: 'ru' }]);
        expect(await dispatcher.runJob(job)).toMatchObject({ sent: 0, duplicates: 1 });
        expect(await v2Actual(m, recipient.email)).toHaveLength(1);
        expect(isolation).toEqual(['read committed', 'read committed']);
        const sessionDefault = (await one.query('show default_transaction_isolation')).rows[0].default_transaction_isolation;
        expect(sessionDefault).toBe('repeatable read');
        expect(one.totalCount).toBe(1);
        writeNativeArtifact('v2-one-client-rerender.json', JSON.stringify({
          poolClients: one.totalCount, sessionDefault, transactionIsolation: isolation, mimeMatchesCurrentLocale: true,
          journalLanguage: 'ru', physicalMessages: 1, eventReplayIsDuplicate: true,
        }, null, 2) + '\n');
      } finally {
        spy.mockRestore();
        m.transport.close();
        await one.end();
        await setLocale('en');
      }
    });

  },
);

// The additional tests are inside the same captured fixture and use actual transaction/mail journal boundaries.
