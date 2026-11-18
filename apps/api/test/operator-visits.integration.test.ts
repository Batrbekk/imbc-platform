import "reflect-metadata";
import { assertNativeTestUrl, nativeContext } from "./support/native-cohort.js";
import { randomUUID, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import {
  ROLES,
  operatorVisitReadSchema,
  operatorVisitReviewReadSchema,
  type Role,
  type ProfileUpload,
  type OperatorVisitRead,
} from "@imbc/contracts";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { beforeAll, afterAll, describe, it, expect, vi } from "vitest";
import { AuditService } from "../src/common/audit.service.js";
import { applyAppRoleGrants } from "../src/database/app-role.js";
import type { Database } from "../src/database/database.module.js";
import * as schema from "../src/database/schema/index.js";
import { withQueueTransaction } from "../src/database/transaction.js";
import type { AuthUser } from "../src/modules/auth/auth.types.js";
import {
  OperatorVisitsController,
  OperatorVisitReviewsController,
} from "../src/modules/operator-visits/operator-visits.controller.js";
import { OperatorVisitsService } from "../src/modules/operator-visits/operator-visits.service.js";
import { VisitUploadService } from "../src/modules/operator-visits/visit-upload.service.js";
import {
  VisitUploadController,
  VisitUploadGuard,
} from "../src/modules/operator-visits/visit-upload.controller.js";
import { FilesController } from "../src/modules/files/files.controller.js";
import { FilesService } from "../src/modules/files/files.service.js";
import {
  ObjectStorageError,
  type ObjectStorage,
} from "../src/modules/files/object-storage.js";
import type { Env } from "../src/config/env.js";
import { openTestPool, resetDatabase } from "./support/database.js";
import {
  prepareOperatorVisitsDatabase,
  migrateOperatorVisits,
} from "./support/operator-visits-database.js";
import { seedSubmissionProfile } from "./support/profile-submit.js";
import { createPreFreshnessFixtureWorkflow as createVerifiedFixtureWorkflow } from './support/pre-freshness-verified-fixture.js';
import { startHttp, type HttpStand } from "./support/http.js";
import { ORGANIZATION_TYPE } from "./support/organization-type.js";
import {
  lockedVisit,
  normalizeVisit,
  visitClock,
  visitView,
  type VisitNative,
} from "../src/modules/operator-visits/visit-store.js";
import { replaceVisit } from "../src/modules/operator-visits/visit-operation.js";
class PrivateStorage implements ObjectStorage {
  readonly data = new Map<string, Buffer>();
  reads = 0;
  mode = "normal";
  async put(bucket: string, key: string, bytes: Buffer) {
    this.data.set(bucket + "/" + key, Buffer.from(bytes));
  }
  async get(bucket: string, key: string) {
    this.reads++;
    if (this.mode === "transient")
      throw new ObjectStorageError("get", "TimeoutError");
    const bytes = this.data.get(bucket + "/" + key);
    if (!bytes || this.mode === "missing")
      throw new ObjectStorageError("get", "NoSuchKey");
    return Readable.from([
      this.mode === "corrupt" ? Buffer.alloc(bytes.length, 120) : bytes,
    ]);
  }
  async copy(from: string, key: string, to: string) {
    const b = this.data.get(from + "/" + key);
    if (!b) throw new ObjectStorageError("copy", "NoSuchKey");
    this.data.set(to + "/" + key, b);
  }
  async remove(bucket: string, key: string) {
    this.data.delete(bucket + "/" + key);
  }
}
/** Actual current migrations, restricted PG, canonical Review/DD, Nest HTTP, local private bytes. Only session is synthetic. */
describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "OPR21/IMBC04 canonical operator visits",
  () => {
    vi.setConfig({ hookTimeout: 90000, testTimeout: 30000 });
    let pool: pg.Pool,
      appPool: pg.Pool,
      visits: OperatorVisitsService,
      files: FilesService,
      uploads: VisitUploadService,
      storage: PrivateStorage,
      g: Awaited<ReturnType<typeof seedSubmissionProfile>>,
      hidden: typeof g,
      workflow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>;
    const actors = {} as Record<Role, AuthUser>;
    let colleague: AuthUser, foreign: AuthUser;
    const stands: HttpStand[] = [],
      roleName = "imbc_visits_" + randomUUID().replaceAll("-", ""),
      password = randomUUID();
    let createdRole = false;
    const path = (staff = false, p = g.profile) =>
      `/api/v1/profiles/${p}/${staff ? "operator-visit-reviews" : "operator-visits"}`;
    const stand = async (actor: AuthUser) => {
      const h = await startHttp({
        controllers: [
          OperatorVisitsController,
          OperatorVisitReviewsController,
          VisitUploadController,
          FilesController,
        ],
        providers: [
          { provide: OperatorVisitsService, useValue: visits },
          { provide: VisitUploadService, useValue: uploads },
          VisitUploadGuard,
          { provide: FilesService, useValue: files },
        ],
        actors: { [actor.role]: actor },
      });
      stands.push(h);
      return h;
    };
    const post = (
      h: HttpStand,
      p: string,
      role: Role,
      body: unknown,
      key: string | undefined,
    ) =>
      fetch(h.base + p, {
        method: "POST",
        headers: {
          origin: "https://imbc.example.kz",
          "content-type": "application/json",
          cookie: "imbc-session=" + role,
          ...(key ? { "idempotency-key": key } : {}),
        },
        body: JSON.stringify(body),
      });
    const create = (actor = actors.operator, fileId: string | null = null) =>
      visits.create(
        actor,
        g.profile,
        { visitedOn: "2024-02-29", fileId },
        randomUUID(),
      );
    const upload = async (actor = actors.operator) => {
      const h = await stand(actor),
        form = new FormData();
      form.append(
        "file",
        new Blob(
          [
            readFileSync(
              new URL("./fixtures/files/sample.pdf", import.meta.url),
            ),
          ],
          { type: "application/pdf" },
        ),
        "زيارة Қазақ.pdf",
      );
      const r = await h.upload(path() + "/files", "operator", form);
      expect(r.status).toBe(201);
      return ((await r.json()) as ProfileUpload).upload;
    };
    const counts = async () =>
      (
        await pool.query(
          `select(select count(*)::int from operator_visit_mark)n,(select count(*)::int from operator_visit_operation)op,(select count(*)::int from audit_entries where action in('operator_visit.created','operator_visit.decided'))audit`,
        )
      ).rows[0];
    beforeAll(async () => {
      assertNativeTestUrl(process.env.TEST_DATABASE_URL);
      if (nativeContext().mode !== "current")
        throw Error("Visits require the current verified disposable native cohort");
      pool = openTestPool();
      await resetDatabase(pool);
      expect((await prepareOperatorVisitsDatabase(pool)).queues).toEqual({
        archived: 0,
        retired: 0,
      });
      workflow = await createVerifiedFixtureWorkflow(pool);
      g = await seedSubmissionProfile(pool);
      hidden = await seedSubmissionProfile(pool);
      await workflow.verify(g);
      await workflow.green(g);
      const imbc = (
        await pool.query("select id from organizations where type='imbc'")
      ).rows[0].id;
      for (const role of ROLES) {
        const org =
          ORGANIZATION_TYPE[role] === "imbc"
            ? imbc
            : (
                await pool.query(
                  "insert into organizations(name,type)values($1,$2)returning id",
                  ["Visits " + role, ORGANIZATION_TYPE[role]],
                )
              ).rows[0].id;
        const a = (
          await pool.query(
            "insert into user_accounts(organization_id,email,role,state,full_name)values($1,$2,$3,'active',$4)returning id",
            [org, randomUUID() + "@visits.local", role, "Fixture " + role],
          )
        ).rows[0];
        actors[role] = {
          id: a.id,
          organizationId: org,
          organizationType: ORGANIZATION_TYPE[role],
          role,
          email: role + "@visits.local",
          fullName: "Fixture " + role,
          locale: "en",
        };
      }
      const extra = async (org: string, name: string) => {
        const a = (
          await pool.query(
            "insert into user_accounts(organization_id,email,role,state,full_name)values($1,$2,'operator','active',$3)returning id",
            [org, randomUUID() + "@visits.local", name],
          )
        ).rows[0];
        return {
          ...actors.operator,
          id: a.id,
          organizationId: org,
          fullName: name,
        };
      };
      colleague = await extra(actors.operator.organizationId, "Colleague");
      const foreignOrg = (
        await pool.query(
          "insert into organizations(name,type)values('Other operator','operator')returning id",
        )
      ).rows[0].id;
      foreign = await extra(foreignOrg, "Other operator");
      // Real pre36 legacy row stays byte-for-byte unchanged; nullable legacy decisions are not guessed as waiting.
      const legacy = (
        await pool.query(
          "insert into operator_visit_marks(operator_org_id,profile_id,visited_on,created_by)values($1,$2,$3,$4)returning to_jsonb(operator_visit_marks) as row",
          [
            actors.operator.organizationId,
            g.profile,
            "2020-01-03",
            actors.operator.id,
          ],
        )
      ).rows[0].row;
      const before = (
        await pool.query(
          "select to_jsonb(p)row from manufacturer_profile p order by id",
        )
      ).rows;
      await migrateOperatorVisits(pool);
      expect(
        (
          await pool.query(
            "select to_jsonb(n)row from operator_visit_marks n where id=$1",
            [legacy.id],
          )
        ).rows[0].row,
      ).toEqual(legacy);
      expect(
        (
          await pool.query(
            "select to_jsonb(p)row from manufacturer_profile p order by id",
          )
        ).rows,
      ).toEqual(before);
      await migrateOperatorVisits(pool);
      expect(
        (await pool.query("select count(*)::int n from operator_visit_mark"))
          .rows[0].n,
      ).toBe(0);
      await pool.query(
        `create role ${pg.escapeIdentifier(roleName)} login password ${pg.escapeLiteral(password)}`,
      );
      createdRole = true;
      await applyAppRoleGrants(pool, roleName);
      const url = new URL(process.env.TEST_DATABASE_URL!);
      url.username = roleName;
      url.password = password;
      appPool = new pg.Pool({ connectionString: url.href, max: 8 });
      const db = drizzle(appPool, { schema, casing: "snake_case" }) as Database,
        audit = new AuditService(db);
      visits = new OperatorVisitsService(appPool, audit);
      storage = new PrivateStorage();
      files = new FilesService(
        db,
        {
          send: () => {
            throw Error("No file queue permitted");
          },
        } as never,
        storage,
        { S3_BUCKET_FILES: "visits-private" } as Env,
        audit,
      );
      uploads = new VisitUploadService(appPool, files, audit);
    });
    afterAll(async () => {
      for (const h of stands) await h.close();
      await appPool?.end();
      await workflow?.close();
      if (createdRole) {
        await pool.query(`drop owned by ${pg.escapeIdentifier(roleName)}`);
        await pool.query(`drop role ${pg.escapeIdentifier(roleName)}`);
      }
      await pool?.end();
    });
    it("all six current roles: operator private list/create vs expert/director review, no manufactured confirmation", async () => {
      for (const role of ROLES) {
        const h = await stand(actors[role]);
        expect((await h.get(path(), role)).status).toBe(
          role === "operator" ? 200 : 403,
        );
        expect((await h.get(path(true), role)).status).toBe(
          ["expert", "director"].includes(role) ? 200 : 403,
        );
        expect(
          (
            await post(
              h,
              path(),
              role,
              { visitedOn: "2024-02-29", fileId: null },
              randomUUID(),
            )
          ).status,
        ).toBe(role === "operator" ? 201 : 403);
      }
      const row = await create(),
        h = await stand(actors.operator);
      expect(operatorVisitReadSchema.parse(row)).toEqual(row);
      expect(row).not.toHaveProperty("decision");
      expect(
        await visits.read(actors.expert, g.profile, row.id, true),
      ).toMatchObject({
        decision: "waiting",
        decidedAt: null,
        decidedBy: null,
      });
      expect(
        (await h.get(path() + "/" + row.id + "/history", "operator")).status,
      ).toBe(404);
    });
    it("operator POST strictness, exact date and immutable intent replay; no author/tenant/version/decision inputs", async () => {
      const h = await stand(actors.operator);
      for (const extra of [
        { recordedBy: colleague.id },
        { operatorOrganizationId: foreign.organizationId },
        { decision: "validated" },
        { fileVersionId: randomUUID() },
      ])
        expect(
          (
            await post(
              h,
              path(),
              "operator",
              { visitedOn: "2024-02-29", fileId: null, ...extra },
              randomUUID(),
            )
          ).status,
        ).toBe(400);
      expect(
        (
          await post(
            h,
            path(),
            "operator",
            { visitedOn: "2023-02-29", fileId: null },
            randomUUID(),
          )
        ).status,
      ).toBe(400);
      expect(
        (
          await post(
            h,
            path(),
            "operator",
            { visitedOn: "2024-02-29", fileId: null },
            undefined,
          )
        ).status,
      ).toBe(400);
      const key = randomUUID(),
        body = { visitedOn: "2021-11-03", fileId: null },
        one = await visits.create(actors.operator, g.profile, body, key);
      expect(
        await visits.create(actors.operator, g.profile, body, key),
      ).toEqual(one);
      await expect(
        visits.create(
          actors.operator,
          g.profile,
          { ...body, visitedOn: "2021-11-04" },
          key,
        ),
      ).rejects.toMatchObject({ code: "conflict" });
    });
    it("own organization, staff all owners, foreign unknown opaque scope and non-visible company denial", async () => {
      const row = await create(),
        other = await create(foreign);
      expect(await visits.read(colleague, g.profile, row.id, false)).toEqual(
        row,
      );
      expect(
        (await visits.list(actors.operator, g.profile, {}, false)).items.some(
          (r) => r.id === other.id,
        ),
      ).toBe(false);
      await expect(
        visits.read(actors.operator, g.profile, other.id, false),
      ).rejects.toMatchObject({ code: "not_found" });
      expect(
        (await visits.list(actors.director, g.profile, {}, true)).items.some(
          (r) => r.id === other.id,
        ),
      ).toBe(true);
      await expect(
        visits.list(actors.operator, hidden.profile, {}, false),
      ).rejects.toMatchObject({ code: "not_found" });
      expect(
        (await visits.list(actors.expert, hidden.profile, {}, true)).total,
      ).toBe(0);
    });
    it("SME-only decision CAS, director readonly, operator response never leaks later decision or decider", async () => {
      const row = await create(),
        input = {
          decision: "validated",
          expectedDecision: "waiting",
          expectedDecidedAt: null,
        },
        key = randomUUID();
      for (const role of ROLES) {
        if (role === "expert") continue;
        expect(
          (
            await post(
              await stand(actors[role]),
              path(true) + "/" + row.id + "/decision",
              role,
              input,
              randomUUID(),
            )
          ).status,
        ).toBe(403);
      }
      const decided = await visits.decide(
        actors.expert,
        g.profile,
        row.id,
        input,
        key,
      );
      expect(operatorVisitReviewReadSchema.parse(decided)).toMatchObject({
        decision: "validated",
        decidedBy: actors.expert.id,
      });
      expect(decided.decidedAt! > decided.recordedAt).toBe(true);
      expect(
        await visits.read(actors.operator, g.profile, row.id, false),
      ).toEqual(row);
      await expect(
        visits.decide(
          actors.expert,
          g.profile,
          row.id,
          { ...input, decision: "rejected" },
          randomUUID(),
        ),
      ).rejects.toMatchObject({ code: "conflict" });
      const final = await visits.decide(
        actors.expert,
        g.profile,
        row.id,
        {
          decision: "rejected",
          expectedDecision: "validated",
          expectedDecidedAt: decided.decidedAt,
        },
        randomUUID(),
      );
      expect(final.recordedBy).toBe(row.recordedBy);
      expect(final.visitedOn).toBe(row.visitedOn);
      expect(
        await visits.decide(actors.expert, g.profile, row.id, input, key),
      ).toEqual(decided);
      const history = await visits.history(actors.director, g.profile, row.id, {
        limit: 2,
      });
      expect(history.items.map((r) => r.after.decision)).toEqual([
        "rejected",
        "validated",
      ]);
      expect(history.nextCursor).not.toBeNull();
      expect(
        (
          await visits.history(actors.expert, g.profile, row.id, {
            beforeId: history.nextCursor,
          })
        ).items[0]!.after.decision,
      ).toBe("waiting");
    });
    it("two create same-key races produce one audited record; decision race admits exactly one current CAS", async () => {
      const key = randomUUID(),
        body = { visitedOn: "2022-03-04", fileId: null },
        before = await counts(),
        rows = await Promise.all([
          visits.create(actors.operator, g.profile, body, key),
          visits.create(actors.operator, g.profile, body, key),
        ]);
      expect(rows[0]).toEqual(rows[1]);
      expect((await counts()).n).toBe(before.n + 1);
      const decision = {
        decision: "validated",
        expectedDecision: "waiting",
        expectedDecidedAt: null,
      };
      const out = await Promise.allSettled([
        visits.decide(
          actors.expert,
          g.profile,
          rows[0]!.id,
          decision,
          randomUUID(),
        ),
        visits.decide(
          actors.expert,
          g.profile,
          rows[0]!.id,
          { ...decision, decision: "rejected" },
          randomUUID(),
        ),
      ]);
      expect(out.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(out.filter((r) => r.status === "rejected")).toHaveLength(1);
    });
    it("real upload201 private bytes, unbound deny, exact bound v1 for operator and IMBC; no decision leaks through file", async () => {
      const up = await upload();
      expect(up).toMatchObject({
        versionNumber: 1,
        contentAvailable: true,
        canDownload: false,
      });
      const h = await stand(actors.operator),
        url = "/api/v1/files/" + up.fileId + "/content?version=1";
      expect((await h.get(url, "operator")).status).toBe(403);
      const row = await create(actors.operator, up.fileId);
      expect(row.file).toMatchObject({
        versionId: up.versionId,
        versionNumber: 1,
        canDownload: true,
      });
      for (const role of ROLES) {
        const response = await (await stand(actors[role])).get(url, role);
        expect(response.status).toBe(
          ["operator", "expert", "director"].includes(role) ? 200 : 403,
        );
        if (response.status === 200)
          expect(Buffer.from(await response.arrayBuffer())).toEqual(
            readFileSync(
              new URL("./fixtures/files/sample.pdf", import.meta.url),
            ),
          );
      }
      expect((await (await stand(foreign)).get(url, "operator")).status).toBe(
        403,
      );
      await visits.decide(
        actors.expert,
        g.profile,
        row.id,
        {
          decision: "rejected",
          expectedDecision: "waiting",
          expectedDecidedAt: null,
        },
        randomUUID(),
      );
      expect(
        await visits.read(actors.operator, g.profile, row.id, false),
      ).toEqual(row);
    });
    it("replacement bytes never rewrite saved pins; unsaved v2 is denied until a separate visit captures it", async () => {
      const up = await upload(),
        key = randomUUID(),
        body = { visitedOn: "2024-06-01", fileId: up.fileId },
        first = await visits.create(actors.operator, g.profile, body, key);
      const bytes = Buffer.concat([
          readFileSync(new URL("./fixtures/files/sample.pdf", import.meta.url)),
          Buffer.from("\n% second visit attachment\n"),
        ]),
        accepted = {
          bytes,
          checksum: createHash("sha256").update(bytes).digest("hex"),
          originalName: "second.pdf",
          declaredMediaType: "application/pdf",
          mediaType: "application/pdf" as const,
        };
      const version = await files.withStagedObject(accepted, (storageKey) =>
        withQueueTransaction(appPool, (tx, q) =>
          files.recordVersion(tx, q, up.fileId, {
            uploadedBy: actors.operator.id,
            upload: accepted,
            storageKey,
          }),
        ),
      );
      expect(version.versionNumber).toBe(2);
      const h = await stand(actors.operator),
        root = "/api/v1/files/" + up.fileId + "/content";
      expect((await h.get(root + "?version=2", "operator")).status).toBe(404);
      expect(
        Buffer.from(await (await h.get(root, "operator")).arrayBuffer()),
      ).toEqual(
        readFileSync(new URL("./fixtures/files/sample.pdf", import.meta.url)),
      );
      expect(
        (await visits.create(actors.operator, g.profile, body, key)).file,
      ).toEqual(first.file);
      const second = await create(actors.operator, up.fileId);
      expect(second.file?.versionNumber).toBe(2);
      expect(
        Buffer.from(
          await (await h.get(root + "?version=2", "operator")).arrayBuffer(),
        ),
      ).toEqual(bytes);
      expect(
        (await visits.read(actors.director, g.profile, first.id, true)).file
          ?.versionId,
      ).toBe(up.versionId);
    });
    it("unavailable newest version cannot silently fall back to an older available attachment", async () => {
      const up = await upload(),
        key = randomUUID(),
        body = { visitedOn: "2024-06-01", fileId: up.fileId },
        first = await visits.create(actors.operator, g.profile, body, key);
      const bytes = readFileSync(
          new URL("./fixtures/files/sample.pdf", import.meta.url),
        ),
        accepted = {
          bytes,
          checksum: createHash("sha256").update(bytes).digest("hex"),
          originalName: "new.pdf",
          declaredMediaType: "application/pdf",
          mediaType: "application/pdf" as const,
        };
      const current = await files.withStagedObject(accepted, (storageKey) =>
        withQueueTransaction(appPool, (tx, q) =>
          files.recordVersion(tx, q, up.fileId, {
            uploadedBy: actors.operator.id,
            upload: accepted,
            storageKey,
          }),
        ),
      );
      await pool.query(
        "update file_version set storage_verified_at=null where id=$1",
        [current.versionId],
      );
      await expect(create(actors.operator, up.fileId)).rejects.toMatchObject({
        code: "validation_failed",
      });
      expect(
        (await visits.create(actors.operator, g.profile, body, key)).file,
      ).toEqual(first.file);
    });
    it("foreign/other uploader/wrong purpose/missing pin candidates are refused and upload guard runs before private IO", async () => {
      const up = await upload(foreign);
      await expect(create(actors.operator, up.fileId)).rejects.toMatchObject({
        code: "validation_failed",
      });
      const own = await upload();
      await expect(create(colleague, own.fileId)).rejects.toMatchObject({
        code: "validation_failed",
      });
      await expect(create(actors.operator, randomUUID())).rejects.toMatchObject(
        { code: "validation_failed" },
      );
      await pool.query(
        "update file_object set purpose='technical_requirements' where id=$1",
        [own.fileId],
      );
      await expect(create(actors.operator, own.fileId)).rejects.toMatchObject({
        code: "validation_failed",
      });
      await pool.query(
        "update file_object set purpose='operator_visit_file' where id=$1",
        [own.fileId],
      );
      const storageBefore = storage.data.size,
        h = await stand(actors.director),
        form = new FormData();
      form.append("file", new Blob(["invalid"]), "x.pdf");
      expect((await h.upload(path() + "/files", "director", form)).status).toBe(
        403,
      );
      expect(storage.data.size).toBe(storageBefore);
    });
    it("fresh actor/policy/company scope loss denies cached session and audits before file IO", async () => {
      const up = await upload(),
        row = await create(actors.operator, up.fileId),
        h = await stand(actors.operator);
      const reads = storage.reads;
      await pool.query(
        "update policy_rule set effect='deny' where role='operator' and action='operator_marks.write'",
      );
      expect((await h.get(path(), "operator")).status).toBe(403);
      expect(
        (await h.get("/api/v1/files/" + up.fileId + "/content", "operator"))
          .status,
      ).toBe(403);
      expect(storage.reads).toBe(reads);
      await pool.query(
        "update policy_rule set effect='allow' where role='operator' and action='operator_marks.write'",
      );
      await pool.query("update organizations set type='observer' where id=$1", [
        actors.operator.organizationId,
      ]);
      expect((await h.get(path(), "operator")).status).toBe(403);
      await pool.query("update organizations set type='operator' where id=$1", [
        actors.operator.organizationId,
      ]);
      await pool.query("update user_accounts set state='blocked' where id=$1", [
        actors.operator.id,
      ]);
      expect((await h.get(path(), "operator")).status).toBe(403);
      await pool.query("update user_accounts set state='active' where id=$1", [
        actors.operator.id,
      ]);
      expect(await visits.read(colleague, g.profile, row.id, false)).toEqual(
        row,
      );
    });
    for (const mode of ["missing", "corrupt", "transient"])
      it(
        "actual exact content " +
          mode +
          " refuses bytes; historic facts never substitute latest",
        async () => {
          const up = await upload(),
            key = randomUUID(),
            body = { visitedOn: "2024-01-01", fileId: up.fileId },
            row = await visits.create(actors.operator, g.profile, body, key),
            h = await stand(actors.operator);
          storage.mode = mode;
          try {
            const r = await h.get(
              "/api/v1/files/" + up.fileId + "/content?version=1",
              "operator",
            );
            expect(r.status).toBe(mode === "transient" ? 503 : 409);
            expect(await r.json()).toMatchObject({
              code:
                mode === "missing"
                  ? "file_content_unavailable"
                  : mode === "corrupt"
                    ? "file_content_corrupt"
                    : "storage_unavailable",
            });
          } finally {
            storage.mode = "normal";
          }
          const replay = await visits.create(
            actors.operator,
            g.profile,
            body,
            key,
          );
          expect(replay.file?.versionId).toBe(row.file?.versionId);
          expect(replay.recordedAt).toBe(row.recordedAt);
          expect(replay.visitedOn).toBe(row.visitedOn);
          // GET verifies bytes but does not rewrite the last-successful registration marker.
          expect(replay.file?.contentAvailable).toBe(true);
        },
      );
    it("known current purge suppresses capability while exact historical file facts and original receipt stay unchanged", async () => {
      const up = await upload(),
        key = randomUUID(),
        body = { visitedOn: "2024-05-02", fileId: up.fileId },
        row = await visits.create(actors.operator, g.profile, body, key);
      const receipt = (
        await pool.query(
          "select response_receipt from operator_visit_operation where actor_id=$1 and idempotency_key=$2",
          [actors.operator.id, key],
        )
      ).rows[0];
      await pool.query(
        "update file_object set purge_requested_at=clock_timestamp() where id=$1",
        [up.fileId],
      );
      const current = await visits.create(
        actors.operator,
        g.profile,
        body,
        key,
      );
      expect(current.file).toEqual({
        ...row.file,
        contentAvailable: false,
        canDownload: false,
      });
      expect(
        (
          await pool.query(
            "select response_receipt from operator_visit_operation where actor_id=$1 and idempotency_key=$2",
            [actors.operator.id, key],
          )
        ).rows[0],
      ).toEqual(receipt);
    });
    it("native immutable evidence/audit seals reject arbitrary author/date/owner/file/decision changes and append-only tampering", async () => {
      const row = await create(),
        before = await counts();
      await expect(
        appPool.query(
          "update operator_visit_mark set visited_on=$1 where id=$2",
          ["2020-01-01", row.id],
        ),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        appPool.query("delete from operator_visit_mark where id=$1", [row.id]),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        appPool.query("update operator_visit_operation set response_hash=$1", [
          "tamper",
        ]),
      ).rejects.toMatchObject({ code: "42501" });
      const scope = {
        profileId: g.profile,
        manufacturerOrganizationId: g.org,
        organizationName: "Fixture",
        operatorOrganizationId: null,
        canDecide: true,
      };
      for (const patch of [
        { visited_on: "2020-01-01" },
        { recorded_by: colleague.id },
        { operator_organization_id: foreign.organizationId },
        { file_object_id: randomUUID() },
        { decided_by: actors.director.id },
      ]) {
        await expect(
          withQueueTransaction(appPool, async (tx) => {
            const old = (await lockedVisit(tx, scope, row.id))!,
              after = await normalizeVisit(tx, {
                ...old,
                decision: "validated",
                decided_by: actors.expert.id,
                decided_at: await visitClock(tx, old),
                ...patch,
              });
            const beforeView = await visitView(tx, old, true),
              afterView = await visitView(tx, after, true);
            await replaceVisit(tx, {
              actorId: actors.expert.id,
              ip: null,
              before: old,
              after,
              beforeView,
              afterView,
              receipt: afterView,
              key: randomUUID(),
              fingerprint: "a".repeat(64),
            });
          }),
        ).rejects.toBeDefined();
      }
      expect(await counts()).toEqual(before);
    });
    it("real author organisation move preserves original evidence/history but grants no old-owner access", async () => {
      const row = await create(),
        history = await visits.history(actors.expert, g.profile, row.id, {}),
        captured = (
          await pool.query(
            "select to_jsonb(m) row from operator_visit_mark m where id=$1",
            [row.id],
          )
        ).rows[0];
      try {
        await pool.query(
          "update user_accounts set organization_id=$1 where id=$2",
          [foreign.organizationId, actors.operator.id],
        );
        const moved = {
          ...actors.operator,
          organizationId: foreign.organizationId,
        };
        await expect(
          visits.read(moved, g.profile, row.id, false),
        ).rejects.toMatchObject({ code: "not_found" });
        await expect(
          visits.read(actors.operator, g.profile, row.id, false),
        ).rejects.toMatchObject({ code: "forbidden" });
        expect(
          await visits.history(actors.director, g.profile, row.id, {}),
        ).toEqual(history);
        expect(
          (
            await pool.query(
              "select to_jsonb(m) row from operator_visit_mark m where id=$1",
              [row.id],
            )
          ).rows[0],
        ).toEqual(captured);
      } finally {
        await pool.query(
          "update user_accounts set organization_id=$1 where id=$2",
          [actors.operator.organizationId, actors.operator.id],
        );
      }
    });
    it("actual lost COMMIT acknowledgement leaves original audited receipt, one mark, and recoverable same-key request", async () => {
      const failure = Error("Lost visits COMMIT acknowledgement"),
        wrapped = {
          connect: async () => {
            const client = await appPool.connect(),
              query = client.query,
              release = client.release;
            let once = false;
            client.query = ((...args: unknown[]) => {
              const pending = Reflect.apply(query, client, args),
                first = args[0],
                text =
                  typeof first === "string"
                    ? first
                    : (first as { text?: string })?.text;
              if (!once && text?.trim().toLowerCase() === "commit") {
                once = true;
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
        } as pg.Pool;
      const uncertain = new OperatorVisitsService(
          wrapped,
          new AuditService(
            drizzle(appPool, { schema, casing: "snake_case" }) as Database,
          ),
        ),
        key = randomUUID(),
        body = { visitedOn: "2024-07-04", fileId: null },
        before = await counts();
      await expect(
        uncertain.create(actors.operator, g.profile, body, key),
      ).rejects.toBeDefined();
      const receipt = (
        await pool.query(
          "select response_receipt from operator_visit_operation where actor_id=$1 and idempotency_key=$2",
          [actors.operator.id, key],
        )
      ).rows[0].response_receipt;
      expect(
        await visits.create(actors.operator, g.profile, body, key),
      ).toEqual(receipt);
      expect((await counts()).n).toBe(before.n + 1);
      expect((await counts()).op).toBe(before.op + 1);
    });
    it("non-visible/deleted-or-foreign manufacturer remains opaque and original visit cannot become an orphan", async () => {
      const row = await create(),
        h = await stand(actors.operator);
      await expect(
        visits.read(actors.expert, hidden.profile, row.id, true),
      ).rejects.toMatchObject({ code: "not_found" });
      await expect(
        visits.history(actors.director, g.profile, row.id, {
          beforeId: randomUUID(),
        }),
      ).rejects.toMatchObject({ code: "not_found" });
      try {
        await pool.query(
          "update organizations set type='observer' where id=$1",
          [g.org],
        );
        expect((await h.get(path(), "operator")).status).toBe(404);
        await expect(
          visits.read(actors.expert, g.profile, row.id, true),
        ).rejects.toMatchObject({ code: "not_found" });
      } finally {
        await pool.query(
          "update organizations set type='manufacturer' where id=$1",
          [g.org],
        );
      }
      await expect(
        pool.query("delete from manufacturer_profile where id=$1", [g.profile]),
      ).rejects.toMatchObject({ code: "23503" });
      expect((await visits.read(colleague, g.profile, row.id, false)).id).toBe(
        row.id,
      );
    });
    for (const phase of ["audit", "seal", "row"])
      it(
        "atomic " + phase + " failure rolls back mark/audit/receipt together",
        async () => {
          const before = await counts(),
            spy = vi
              .spyOn(
                visits as unknown as {
                  mutationHook: (phase: string, tx: Database) => Promise<void>;
                },
                "mutationHook",
              )
              .mockImplementation(async (p) => {
                if (p === phase) throw Error("Rollback visit fixture");
              });
          try {
            await expect(create()).rejects.toThrow("Rollback visit fixture");
          } finally {
            spy.mockRestore();
          }
          expect(await counts()).toEqual(before);
        },
      );
  },
);
