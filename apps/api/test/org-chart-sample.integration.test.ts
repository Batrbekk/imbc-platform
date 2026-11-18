import "reflect-metadata";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  ROLES,
  orgChartSampleCurrentSchema,
  orgChartSampleStateSchema,
  orgChartSampleUploadSchema,
  type Role,
} from "@imbc/contracts";
import { drizzle } from "drizzle-orm/node-postgres";
import type pg from "pg";
import { PgBoss } from "pg-boss";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { AuditService } from "../src/common/audit.service.js";
import type { Env } from "../src/config/env.js";
import type { Database } from "../src/database/database.module.js";
import * as schema from "../src/database/schema/index.js";
import type { AuthUser } from "../src/modules/auth/auth.types.js";
import { FilesController } from "../src/modules/files/files.controller.js";
import { FilesService } from "../src/modules/files/files.service.js";
import { OrgChartSampleController } from "../src/modules/files/org-chart-sample.controller.js";
import {
  OrgChartSampleService,
  ORG_CHART_SAMPLE_ROUTES as ROUTES,
} from "../src/modules/files/org-chart-sample.service.js";
import {
  migrateThrough,
  openTestPool,
  resetDatabase,
} from "./support/database.js";
import { seedFileActors } from "./support/file-actors.js";
import { type HttpStand, startHttp } from "./support/http.js";
import { MemoryObjectStorage } from "./support/memory-storage.js";

const FILES = "sample-private-files";
const fixture = (name = "sample.pdf") =>
  readFileSync(new URL(`./fixtures/files/${name}`, import.meta.url));
const form = (name = "Құрылым үлгісі.pdf", bytes: Buffer = fixture()) => {
  const result = new FormData();
  result.append(
    "file",
    new Blob([new Uint8Array(bytes)], { type: "application/pdf" }),
    name,
  );
  return result;
};
const gate = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "organisation chart sample: completed private registration, current activation, history and exact role scope",
  () => {
    vi.setConfig({ testTimeout: 30000, hookTimeout: 60000 });
    let pool: pg.Pool,
      db: Database,
      boss: PgBoss,
      storage: MemoryObjectStorage,
      audit: AuditService,
      files: FilesService,
      samples: OrgChartSampleService,
      http: HttpStand;
    let actors: Record<Role, AuthUser>;
    const env = { S3_BUCKET_FILES: FILES } as Env;
    const content = (id: string, query = "") =>
      `/api/v1/files/${id}/content${query}`;
    const upload = async (name?: string, bytes?: Buffer) => {
      const response = await http.upload(
        ROUTES.sample,
        "administrator",
        form(name, bytes),
      );
      expect(response.status).toBe(201);
      return orgChartSampleUploadSchema.parse(await response.json()).upload;
    };
    const row = async (fileId: string) =>
      (
        await pool.query(
          "select v.* from file_version v where file_object_id=$1 order by version_number desc",
          [fileId],
        )
      ).rows[0]!;
    const state = () => samples.state();
    const counts = async () =>
      (
        await pool.query(`select (select count(*)::int from file_object) objects,
    (select count(*)::int from file_version) versions,(select count(*)::int from org_chart_sample) samples,
    (select count(*)::int from pgboss_auth_test.job where name='file-scan') jobs`)
      ).rows[0]!;
    const call = async (path: string, role: Role, method = "GET") =>
      fetch(http.base + path, {
        method,
        headers: { cookie: `imbc-session=${role}` },
      });
    beforeAll(async () => {
      pool = openTestPool();
      await resetDatabase(pool);
      await migrateThrough(pool);
      db = drizzle(pool, { schema, casing: "snake_case" });
      boss = new PgBoss({
        connectionString: process.env.TEST_DATABASE_URL!,
        schema: "pgboss_auth_test",
        supervise: false,
        schedule: false,
      });
      await boss.start();
      const manufacturer = (
        await pool.query(
          "insert into organizations(type,name,bin) values('manufacturer','Sample fixture','241900000001') returning id",
        )
      ).rows[0]!.id as string;
      actors = await seedFileActors(pool, manufacturer);
      storage = new MemoryObjectStorage();
      audit = new AuditService(db);
      files = new FilesService(db, boss, storage, env, audit);
      samples = new OrgChartSampleService(db, pool, files, audit);
      http = await startHttp({
        controllers: [FilesController, OrgChartSampleController],
        providers: [
          { provide: FilesService, useValue: files },
          { provide: OrgChartSampleService, useValue: samples },
        ],
        actors,
      });
    });
    beforeEach(async () => {
      storage.objects.clear();
      await pool.query(
        "delete from org_chart_sample; delete from file_version; delete from file_object",
      );
    });
    afterEach(() => vi.restoreAllMocks());
    afterAll(async () => {
      await http?.close();
      await boss?.stop({ graceful: false });
      await pool?.end();
    });

    it("starts with a strict current-only empty state and no invented latest upload", async () => {
      expect(await state()).toEqual({ current: null });
      expect(
        orgChartSampleCurrentSchema.parse(
          await (await http.get(ROUTES.current, "manufacturer")).json(),
        ),
      ).toEqual({ current: null });
      expect(
        (await http.get(ROUTES.currentContent, "manufacturer")).status,
      ).toBe(404);
    });
    it("encrypted PDF is accepted and activated only after private bytes and audit commit", async () => {
      const saved = await upload(
        "protected.pdf",
        fixture("owner-password.pdf"),
      );
      expect(saved.contentAvailable).toBe(true);
      const response = await http.get(content(saved.fileId), "manufacturer");
      expect(response.status).toBe(200);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(
        fixture("owner-password.pdf"),
      );
    });
    it("registers exact immutable metadata, administrative owner and current flag without scan jobs", async () => {
      const saved = await upload();
      const version = await row(saved.fileId);
      expect(saved).toMatchObject({
        originalName: "Құрылым үлгісі.pdf",
        byteSize: fixture().length,
        contentAvailable: true,
      });
      expect(version).toMatchObject({
        version_number: 1,
        uploaded_by: actors.administrator.id,
        storage_verified_at: expect.any(Date),
        checksum: createHash("sha256").update(fixture()).digest("hex"),
      });
      expect(storage.objects.get(`${FILES}/${version.storage_key}`)).toEqual(
        fixture(),
      );
      expect(
        (
          await pool.query(
            "select organization_id,purpose,data_class from file_object where id=$1",
            [saved.fileId],
          )
        ).rows[0],
      ).toMatchObject({
        organization_id: actors.administrator.organizationId,
        purpose: "organisation_chart_sample",
        data_class: "e_administration",
      });
      expect(
        (
          await pool.query(
            "select is_current from org_chart_sample where file_object_id=$1",
            [saved.fileId],
          )
        ).rows[0],
      ).toEqual({ is_current: true });
      expect((await counts()).jobs).toBe(0);
      expect(JSON.stringify(saved)).not.toContain(version.storage_key);
      const history = (
        await pool.query(
          "select diff,user_id from audit_entries where action='org_chart_sample.uploaded' and diff->>'fileObjectId' in (select file_object_id::text from org_chart_sample)",
        )
      ).rows;
      expect(history).toEqual([
        {
          diff: { fileObjectId: saved.fileId },
          user_id: actors.administrator.id,
        },
      ]);
      expect(JSON.stringify(history)).not.toContain("Құрылым");
    });
    it("replacement changes current atomically and retains the exact previous sample and audited transition", async () => {
      const first = await upload("first.pdf");
      const second = await upload("second.pdf");
      expect((await state()).current?.fileId).toBe(second.fileId);
      expect(
        (
          await pool.query(
            "select file_object_id,is_current from org_chart_sample order by uploaded_at,id",
          )
        ).rows,
      ).toEqual([
        { file_object_id: first.fileId, is_current: false },
        { file_object_id: second.fileId, is_current: true },
      ]);
      expect(
        (
          await pool.query(
            "select user_id,diff from audit_entries where action='org_chart_sample.current_changed' and object_id in (select id::text from org_chart_sample) order by at,id",
          )
        ).rows,
      ).toEqual([
        {
          user_id: actors.administrator.id,
          diff: { from: null, to: first.fileId },
        },
        {
          user_id: actors.administrator.id,
          diff: { from: first.fileId, to: second.fileId },
        },
      ]);
      expect(storage.keys(FILES)).toHaveLength(2);
    });
    it("concurrent first uploads serialize current activation and retain both histories", async () => {
      const a = gate(),
        b = gate(),
        put = storage.put.bind(storage);
      let calls = 0;
      vi.spyOn(storage, "put").mockImplementation(async (...args) => {
        await put(...args);
        if (++calls === 1) {
          a.resolve();
          await b.promise;
        }
      });
      const first = upload("A.pdf");
      await a.promise;
      const second = await upload("B.pdf");
      b.resolve();
      await first;
      const rows = (
        await pool.query(
          "select file_object_id,is_current from org_chart_sample order by uploaded_at desc,id desc",
        )
      ).rows;
      expect(rows).toHaveLength(2);
      expect(rows.filter((r) => r.is_current)).toEqual([rows[0]]);
      expect((await state()).current?.fileId).toBe(rows[0]!.file_object_id);
      expect(rows.some((r) => r.file_object_id === second.fileId)).toBe(true);
      expect((await counts()).jobs).toBe(0);
    });
    it.each(["storage", "audit"] as const)(
      "%s failure leaves the old current and removes only the failed new private object",
      async (phase) => {
        const previous = await upload();
        const before = await counts();
        const keys = [...storage.objects.keys()];
        if (phase === "storage") {
          const put = storage.put.bind(storage);
          vi.spyOn(storage, "put").mockImplementationOnce(async (...args) => {
            await put(...args);
            throw new Error("Storage acknowledgement unavailable");
          });
        } else
          vi.spyOn(audit, "record").mockRejectedValueOnce(
            new Error("Audit unavailable"),
          );
        const response = await http.upload(
          ROUTES.sample,
          "administrator",
          form("failed.pdf"),
        );
        expect(response.status).toBe(phase === "storage" ? 503 : 500);
        expect(await counts()).toEqual(before);
        expect([...storage.objects.keys()]).toEqual(keys);
        expect((await state()).current?.fileId).toBe(previous.fileId);
      },
    );
    it("rechecks administrator authority after bytes are staged and preserves the current on denial", async () => {
      const previous = await upload();
      const before = await counts(),
        keys = [...storage.objects.keys()],
        put = storage.put.bind(storage);
      vi.spyOn(storage, "put").mockImplementationOnce(async (...args) => {
        await put(...args);
        await pool.query("update user_accounts set role='expert' where id=$1", [
          actors.administrator.id,
        ]);
      });
      try {
        const response = await http.upload(
          ROUTES.sample,
          "administrator",
          form("stale.pdf"),
        );
        expect(response.status).toBe(403);
        expect(await counts()).toEqual(before);
        expect([...storage.objects.keys()]).toEqual(keys);
        expect((await state()).current?.fileId).toBe(previous.fileId);
      } finally {
        await pool.query(
          "update user_accounts set role='administrator' where id=$1",
          [actors.administrator.id],
        );
      }
    });
    it.each(ROLES)(
      "current description and exact GET/HEAD use actual persisted %s scope",
      async (role) => {
        const saved = await upload();
        const allowed = ["manufacturer", "administrator", "director"].includes(
          role,
        );
        const description = await http.get(ROUTES.current, role);
        expect(description.status).toBe(allowed ? 200 : 403);
        if (allowed) {
          const parsed = orgChartSampleCurrentSchema.parse(
            await description.json(),
          );
          expect(parsed.current?.originalName).toBe(saved.originalName);
          expect(parsed.current).not.toHaveProperty("fileId");
        }
        const get = await http.get(ROUTES.currentContent, role),
          head = await call(ROUTES.currentContent, role, "HEAD");
        expect(get.status).toBe(allowed ? 200 : 403);
        expect(head.status).toBe(allowed ? 200 : 403);
        expect((await head.arrayBuffer()).byteLength).toBe(0);
        if (allowed) {
          expect(Buffer.from(await get.arrayBuffer())).toEqual(fixture());
          for (const key of [
            "content-type",
            "content-length",
            "content-disposition",
            "cache-control",
            "x-content-type-options",
          ])
            expect(head.headers.get(key)).toBe(get.headers.get(key));
        } else {
          const denied = (
            await pool.query(
              "select object_type,object_id,diff from audit_entries where action='file.read' and outcome='denied' and user_id=$1",
              [actors[role].id],
            )
          ).rows;
          expect(denied.length).toBeGreaterThan(0);
          expect(JSON.stringify(denied)).not.toContain(saved.originalName);
        }
      },
    );
    it.each(ROLES)(
      "old sample bytes are kept for admin/director and denied to %s according to current-only producer rights",
      async (role) => {
        const old = await upload("old.pdf");
        const current = await upload("new.pdf");
        const response = await http.get(content(old.fileId), role);
        expect(response.status).toBe(
          ["administrator", "director"].includes(role) ? 200 : 403,
        );
        if (response.status === 200)
          expect(Buffer.from(await response.arrayBuffer())).toEqual(fixture());
        expect((await http.get(content(current.fileId), role)).status).toBe(
          ["administrator", "director", "manufacturer"].includes(role)
            ? 200
            : 403,
        );
      },
    );
    it("HEAD verifies exact bytes without download audit and unavailable bytes produce controlled409", async () => {
      const saved = await upload();
      const version = await row(saved.fileId),
        get = vi.spyOn(storage, "get");
      expect(
        (
          await call(
            content(saved.fileId, "?version=1"),
            "manufacturer",
            "HEAD",
          )
        ).status,
      ).toBe(200);
      expect(get).toHaveBeenCalledOnce();
      expect(
        (
          await pool.query(
            "select 1 from audit_entries where action='file.downloaded' and object_id=$1",
            [version.id],
          )
        ).rowCount,
      ).toBe(0);
      storage.objects.delete(`${FILES}/${version.storage_key}`);
      const missing = await http.get(
        content(saved.fileId, "?version=1"),
        "manufacturer",
      );
      expect(missing.status).toBe(409);
      expect(await missing.json()).toMatchObject({
        code: "file_content_unavailable",
      });
      expect(
        (await http.get(content(saved.fileId, "?version=2"), "director"))
          .status,
      ).toBe(404);
    });
    it("known unavailable current evidence does not become a fake current or guessed latest version", async () => {
      const saved = await upload();
      await pool.query(
        "update file_version set storage_verified_at=null where file_object_id=$1",
        [saved.fileId],
      );
      expect(orgChartSampleStateSchema.parse(await state())).toEqual({
        current: null,
      });
      expect(
        (await http.get(ROUTES.currentContent, "manufacturer")).status,
      ).toBe(404);
      expect(
        (
          await pool.query(
            "select original_name,version_number from file_version where file_object_id=$1",
            [saved.fileId],
          )
        ).rows,
      ).toEqual([{ original_name: saved.originalName, version_number: 1 }]);
    });
  },
);
