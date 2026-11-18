import { readHistoricalFile, readHistoricalFile33Proof } from './support/historical-file-fixtures.js';
import { nativeContainerId } from './support/native-cohort.js';
import { nativeContext } from './support/native-cohort.js';
import "reflect-metadata";
import { randomUUID, createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { applyMigrations } from "../src/database/migrator.js";
import { Readable } from "node:stream";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { PgBoss } from "pg-boss";
import {
  beforeAll,
  beforeEach,
  afterEach,
  afterAll,
  describe,
  it,
  expect,
  vi,
} from "vitest";
import type { Database } from "../src/database/database.module.js";
import { applyAppRoleGrants } from "../src/database/app-role.js";
import * as schema from "../src/database/schema/index.js";
import { verifyStoredContent } from "../src/modules/files/file-content.js";
import {
  ObjectStorageError,
  type ObjectStorage,
} from "../src/modules/files/object-storage.js";
import { notifyJobSchema } from "../src/notifications/enqueue.js";
import { QUEUES } from "../src/jobs/queues.js";
import { loadSiteSurveyState } from "../src/modules/site-survey/survey-state.js";
// Root owns this actual implementation. No fake provider/stub is substituted; await its exact pin before run.
import {
  reconcileFilePublications,
  FilePublicationReconciliationService,
} from "../src/modules/site-survey/file-publication-reconciliation.service.js";
const dumpHash = "beabaa194f41e95fe4ba77246a17ae2fc6a4a887dd0cdd8ce66ca5e723582171";
let proof: ReturnType<typeof readHistoricalFile33Proof>['requiredRootReconciliation'];
let scope: {profileId:string;organizationId:string};
const expectedPdf = Buffer.from("%PDF-1.7\n1 0 obj<<>>endobj\n%%EOF\n");
class StoredFixture implements ObjectStorage {
  data = new Map<string, Buffer>();
  async put(b: string, k: string, v: Buffer) {
    this.data.set(b + "/" + k, Buffer.from(v));
  }
  async get(b: string, k: string) {
    const value = this.data.get(b + "/" + k);
    if (!value) throw new ObjectStorageError("get", "NoSuchKey");
    return Readable.from(value);
  }
  async copy(b: string, k: string, t: string) {
    await this.put(t, k, this.data.get(b + "/" + k)!);
  }
  async remove(b: string, k: string) {
    this.data.delete(b + "/" + k);
  }
}
const command = async (args: string[], stdin?: Buffer) =>
  new Promise<void>((resolve, reject) => {
    const child = spawn("docker", args, { stdio: ["pipe", "ignore", "pipe"] });
    child.stderr.resume();
    child.on("error", () =>
      reject(new Error("Disposable fixture command failed")),
    );
    child.on("exit", (code) =>
      code === 0
        ? resolve()
        : reject(new Error("Disposable fixture command failed")),
    );
    child.stdin.on("error", () => undefined);
    child.stdin.end(stdin);
  });
describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "Root actual file publication reconciliation restrictedPG after exact33 dump",
  () => {
    vi.setConfig({ testTimeout: 30000, hookTimeout: 60000 });
    let owner: pg.Pool, app: pg.Pool, db: Database, role: string;
    beforeAll(() => {
      proof=readHistoricalFile33Proof().requiredRootReconciliation;
      scope={profileId:proof.scope.profile_id,organizationId:proof.scope.organization_id};
      const url = new URL(process.env.TEST_DATABASE_URL!);
      if (url.port !== String(nativeContext().port) || url.pathname !== "/imbc_auth_test")
        throw new Error('Verified disposable native database required');
      owner = new pg.Pool({ connectionString: url.href, max: 5 });
    });
    beforeEach(async () => {
      const bytes = readHistoricalFile('file33.dump');
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(dumpHash);
      const username = decodeURIComponent(
        new URL(process.env.TEST_DATABASE_URL!).username,
      );
      await command([
        "exec",
        nativeContainerId(),
        "psql",
        "-U",
        username,
        "-d",
        "imbc_auth_test",
        "-v",
        "ON_ERROR_STOP=1",
        "-c",
        "DROP SCHEMA IF EXISTS pgboss CASCADE;DROP SCHEMA IF EXISTS pgboss_auth_test CASCADE;DROP SCHEMA IF EXISTS drizzle CASCADE;DROP SCHEMA IF EXISTS public CASCADE;CREATE SCHEMA public;",
      ]);
      await command(
        [
          "exec",
          "-i",
          nativeContainerId(),
          "pg_restore",
          "-U",
          username,
          "-d",
          "imbc_auth_test",
          "--no-owner",
          "--no-acl",
          "--exit-on-error",
        ],
        bytes,
      );
      role = "file_pub_" + randomUUID().replaceAll("-", "");
      await owner.query(`create role ${pg.escapeIdentifier(role)} nologin`);
      await applyAppRoleGrants(owner, role);
      app = new pg.Pool({
        connectionString: process.env.TEST_DATABASE_URL,
        options: `-c role=${role}`,
        application_name: "file-publication-owner-probe",
        max: 5,
      });
      db = drizzle(app, { schema, casing: "snake_case" }) as Database;
    });
    afterEach(async () => {
      await app?.end();
      if (role) {
        await owner.query(`drop owned by ${pg.escapeIdentifier(role)}`);
        await owner.query(`drop role ${pg.escapeIdentifier(role)}`);
      }
    });
    afterAll(() => owner?.end());
    const immutable = async () => {
      const tables = [
        "audit_entries",
        "notification",
        "site_survey_record",
        "site_survey_operation",
        "review_decision",
        "review_assignment",
        "diligence_operation",
        "file_scan_migration_archive",
        "file_storage_reconciliation",
      ];
      const result: Record<string, unknown> = {};
      for (const table of tables)
        result[table] = (
          await owner.query(
            `select count(*)::int n,md5(coalesce(string_agg(to_jsonb(t)::text,','order by to_jsonb(t)::text),''))hash from ${pg.escapeIdentifier(table)}t`,
          )
        ).rows[0];
      result.jobs = (
        await owner.query(
          "select count(*)::int n,md5(coalesce(string_agg(to_jsonb(t)::text,','order by to_jsonb(t)::text),''))hash from pgboss_auth_test.job t",
        )
      ).rows[0];
      return result;
    };
    const state = async () => ({
      publication: (
        await owner.query(
          "select site_surveyed,generation::text generation from site_survey_publication_state where profile_id=$1",
          [scope.profileId],
        )
      ).rows[0],
      card: (
        await owner.query(
          "select tier,site_surveyed,card from catalog_visible where profile_id=$1",
          [scope.profileId],
        )
      ).rows[0],
      outbox: (
        await owner.query(
          "select id,generation::text generation,state,dispatch_id,notification_job_id,queued_at,resolved_at,survey_record_id from site_survey_notice_outbox where profile_id=$1 order by generation",
          [scope.profileId],
        )
      ).rows,
    });
    const recoverExact = async () => {
      const row = (
        await owner.query(
          "select byte_size,checksum,storage_key from file_version where id=$1",
          [proof.pins.file_version_id],
        )
      ).rows[0];
      const storage = new StoredFixture();
      await storage.put("files", row.storage_key, expectedPdf);
      await verifyStoredContent(
        storage,
        "files",
        row.storage_key,
        { byteSize: Number(row.byte_size), checksum: row.checksum },
        true,
      );
      await owner.query(
        "update file_version set storage_verified_at=clock_timestamp() where id=$1",
        [proof.pins.file_version_id],
      );
    };
    const run = () => reconcileFilePublications(db, { batchSize: 1 });
    const queuedFixture = async () => {
      const event = (
          await owner.query(
            "select id from site_survey_notice_outbox where profile_id=$1 and generation=1",
            [scope.profileId],
          )
        ).rows[0].id,
        dispatch = randomUUID(),
        boss = new PgBoss({
          connectionString: process.env.TEST_DATABASE_URL,
          schema: "pgboss_auth_test",
          supervise: false,
          schedule: false,
        });
      try {
        await boss.start();
        await boss.createQueue(QUEUES.notify);
        const job = await boss.send(
          QUEUES.notify,
          notifyJobSchema.parse({
            rule: "NOT-11",
            eventKey: `site-surveyed:${scope.profileId}:1`,
            organizationId: scope.organizationId,
            profileId: scope.profileId,
            related: { type: "site_survey_notice", id: event },
            params: {
              schema: "survey-notice-v1",
              generation: "1",
              dispatchId: dispatch,
            },
          }),
        );
        expect(job).toBeTruthy();
        await owner.query(
          "update site_survey_notice_outbox set state='queued',queued_at=clock_timestamp(),dispatch_id=$2,notification_job_id=$3 where id=$1",
          [event, dispatch, job],
        );
      } finally {
        await boss.stop();
      }
    };
    it("missing exact legacy report repairs realtier2→tier1 andtrue→false without generationrewind, SMTP/job sends or immutable history changes", async () => {
      const before = await immutable();
      expect((await state()).publication).toEqual({
        site_surveyed: true,
        generation: "1",
      });
      expect((await state()).card.tier).toBe("tier_2");
      const startup = new FilePublicationReconciliationService(db);
      expect(startup.isReady()).toBe(false);
      await startup.onApplicationBootstrap();
      expect(startup.isReady()).toBe(true);
      const after = await state();
      expect(after.publication).toEqual({
        site_surveyed: false,
        generation: "1",
      });
      expect(after.card).toMatchObject({
        tier: "tier_1",
        site_surveyed: false,
        card: {
          siteSurveySummary: {
            siteSurveyed: false,
            siteSurveyedOn: null,
            currentSurveyId: null,
          },
        },
      });
      expect(after.outbox).toHaveLength(1);
      expect(after.outbox[0]).toMatchObject({
        state: "obsolete",
        dispatch_id: null,
        notification_job_id: null,
      });
      expect(after.outbox[0].resolved_at).not.toBeNull();
      expect((await loadSiteSurveyState(db, scope)).summary.siteSurveyed).toBe(
        false,
      );
      expect(await immutable()).toEqual(before);
    });
    it("actual queued oldNOT11 job is fenced obsolete and its dispatch/job pins cleared while queued job and recipient journal remain exact", async () => {
      await queuedFixture();
      const before = await immutable();
      await run();
      expect((await state()).outbox[0]).toMatchObject({
        state: "obsolete",
        dispatch_id: null,
        notification_job_id: null,
      });
      expect(await immutable()).toEqual(before);
    });
    it("both queued older and pending current legacy generations becomeobsolete, with same monotone generation2", async () => {
      await queuedFixture();
      await owner.query(
        "update site_survey_publication_state set generation=2 where profile_id=$1",
        [scope.profileId],
      );
      await owner.query(
        "insert into site_survey_notice_outbox(profile_id,organization_id,generation,survey_record_id)values($1,$2,2,$3)",
        [scope.profileId, scope.organizationId, proof.pins.id],
      );
      const before = await immutable();
      await run();
      const after = await state();
      expect(after.publication).toEqual({
        site_surveyed: false,
        generation: "2",
      });
      expect(after.outbox.map((o) => o.state)).toEqual([
        "obsolete",
        "obsolete",
      ]);
      expect(
        after.outbox.every(
          (o) =>
            o.dispatch_id === null &&
            o.notification_job_id === null &&
            o.resolved_at !== null,
        ),
      ).toBe(true);
      expect(await immutable()).toEqual(before);
    });
    it("repeat run is business-idempotent and leaves completed/obsolete event identities and every immutable old receipt unchanged", async () => {
      await run();
      const first = await state(),
        before = await immutable();
      await run();
      expect(await state()).toEqual(first);
      expect(await immutable()).toEqual(before);
    });
    it("actual exactv1 private-byte recovery increments generation once, creates only one pending event and never sends it", async () => {
      await run();
      await recoverExact();
      const before = await immutable();
      await run();
      const after = await state();
      expect(after.publication).toEqual({
        site_surveyed: true,
        generation: "2",
      });
      expect(after.card.tier).toBe("tier_2");
      expect(after.outbox.map((o) => [o.generation, o.state])).toEqual([
        ["1", "obsolete"],
        ["2", "pending"],
      ]);
      expect(after.outbox[1]).toMatchObject({
        survey_record_id: proof.pins.id,
        dispatch_id: null,
        notification_job_id: null,
      });
      await run();
      expect(await state()).toEqual(after);
      expect(await immutable()).toEqual(before);
    });
    it("registered latestv2 cannot qualify missing capturedv1; available capturedv1 qualifies even after latestv2 becomesmissing", async () => {
      const parent = (
        await owner.query("select uploaded_by from file_version where id=$1", [
          proof.pins.file_version_id,
        ])
      ).rows[0];
      const second = (
        await owner.query(
          "insert into file_version(file_object_id,version_number,original_name,byte_size,declared_media_type,detected_media_type,checksum,storage_key,uploaded_by,storage_verified_at)values($1,2,'synthetic-later.pdf',$2,'application/pdf','application/pdf',$3,$4,$5,clock_timestamp())returning id",
          [
            proof.pins.file_object_id,
            expectedPdf.length,
            createHash("sha256").update(expectedPdf).digest("hex"),
            randomUUID(),
            parent.uploaded_by,
          ],
        )
      ).rows[0].id;
      await run();
      expect((await state()).publication).toEqual({
        site_surveyed: false,
        generation: "1",
      });
      await recoverExact();
      await owner.query(
        "update file_version set storage_verified_at=null where id=$1",
        [second],
      );
      await run();
      expect((await state()).publication).toEqual({
        site_surveyed: true,
        generation: "2",
      });
      expect(
        (await loadSiteSurveyState(db, scope)).summary.currentSurveyId,
      ).toBe(proof.pins.id);
    });
    it("native midway catalog failure rolls back the entireprofile mutation and rejects bootstrap before readiness", async () => {
      await owner.query(
        `create function owner_fail_file_publication()returns trigger language plpgsql as $$begin raise exception 'Controlled reconciliation failure' using errcode='23514';end$$;create trigger owner_fail_file_publication before insert or update on catalog_visible for each row execute function owner_fail_file_publication()`,
      );
      const before = await state(),
        facts = await immutable();
      await expect(run()).rejects.toBeDefined();
      expect(await state()).toEqual(before);
      expect(await immutable()).toEqual(facts);
      const startup = new FilePublicationReconciliationService(db);
      await expect(startup.onApplicationBootstrap()).rejects.toBeDefined();
      expect(startup.isReady()).toBe(false);
      expect(await state()).toEqual(before);
      expect(await immutable()).toEqual(facts);
    });
    it("concurrent recovery passes serialize on theprofile and create generation2 only once", async () => {
      await run();
      await recoverExact();
      const facts = await immutable();
      await Promise.all([run(), run()]);
      expect((await state()).publication).toEqual({
        site_surveyed: true,
        generation: "2",
      });
      expect((await state()).outbox.map((o) => o.generation)).toEqual([
        "1",
        "2",
      ]);
      expect(await immutable()).toEqual(facts);
    });
    it("waited profile-lock rechecks current exact evidence after committed recovery rather than publishing a pre-lock snapshot", async () => {
      const client = await owner.connect();
      let pending: Promise<unknown> | undefined;
      try {
        await client.query("begin");
        await client.query(
          "select id from manufacturer_profile where id=$1 for no key update",
          [scope.profileId],
        );
        pending = run();
        let waiting = false;
        for (let i = 0; i < 100; i++) {
          waiting = (
            await owner.query(
              "select exists(select 1 from pg_stat_activity where application_name='file-publication-owner-probe' and wait_event_type='Lock')waiting",
            )
          ).rows[0].waiting;
          if (waiting) break;
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        expect(waiting).toBe(true);
        expect((await state()).publication).toEqual({
          site_surveyed: true,
          generation: "1",
        });
        await client.query(
          "update file_version set storage_verified_at=clock_timestamp() where id=$1",
          [proof.pins.file_version_id],
        );
        await client.query("commit");
        await pending;
        expect((await state()).publication).toEqual({
          site_surveyed: true,
          generation: "1",
        });
        expect((await state()).card.tier).toBe("tier_2");
        expect((await state()).outbox.map((o) => o.generation)).toEqual(["1"]);
      } finally {
        await client.query("rollback").catch(() => undefined);
        client.release();
        await pending?.catch(() => undefined);
      }
    });
    it("actual empty SQL32 prepared boundary rejects startup before any catalog/state/notice publication", async () => {
      await owner.query(
        "DROP SCHEMA IF EXISTS pgboss CASCADE;DROP SCHEMA IF EXISTS pgboss_auth_test CASCADE;DROP SCHEMA IF EXISTS drizzle CASCADE;DROP SCHEMA public CASCADE;CREATE SCHEMA public;",
      );
      await applyMigrations(
        owner,
        fileURLToPath(new URL("../drizzle", import.meta.url)),
        "10s",
        { untilTag: "0032_file_cutover_prepare" },
      );
      await applyAppRoleGrants(owner, role);
      expect(
        (await owner.query("select phase from file_cutover_state")).rows,
      ).toEqual([{ phase: "prepared" }]);
      const startup = new FilePublicationReconciliationService(db);
      await expect(startup.onApplicationBootstrap()).rejects.toThrow(
        "must be finalized",
      );
      expect(startup.isReady()).toBe(false);
      for (const table of [
        "catalog_visible",
        "site_survey_publication_state",
        "site_survey_notice_outbox",
      ]) {
        expect(
          (
            await owner.query(
              `select count(*)::int n from ${pg.escapeIdentifier(table)}`,
            )
          ).rows[0].n,
        ).toBe(0);
      }
    });
  },
);
