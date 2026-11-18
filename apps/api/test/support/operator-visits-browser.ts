import "reflect-metadata";
import { randomUUID } from "node:crypto";
import {
  readFileSync,
  writeFileSync,
  appendFileSync,
  mkdirSync,
} from "node:fs";
import { Readable } from "node:stream";
import { ROLES, roleHome, type Role } from "@imbc/contracts";
import { Controller, Get, Module } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { AuditService } from "../../src/common/audit.service.js";
import { configureHttp } from "../../src/common/http.js";
import { ProblemDetailsFilter } from "../../src/common/problem.js";
import { POLICY } from "../../src/common/policy.js";
import { applyAppRoleGrants } from "../../src/database/app-role.js";
import type { Database } from "../../src/database/database.module.js";
import * as schema from "../../src/database/schema/index.js";
import { ENV, type Env } from "../../src/config/env.js";
import { Auth, SessionGuard } from "../../src/modules/auth/guards.js";
import type {
  AuthContext,
  AuthUser,
} from "../../src/modules/auth/auth.types.js";
import { SessionService } from "../../src/modules/auth/session.service.js";
import {
  OperatorVisitsController,
  OperatorVisitReviewsController,
} from "../../src/modules/operator-visits/operator-visits.controller.js";
import { OperatorVisitsService } from "../../src/modules/operator-visits/operator-visits.service.js";
import { VisitUploadService } from "../../src/modules/operator-visits/visit-upload.service.js";
import {
  VisitUploadController,
  VisitUploadGuard,
} from "../../src/modules/operator-visits/visit-upload.controller.js";
import { FilesController } from "../../src/modules/files/files.controller.js";
import { FilesService } from "../../src/modules/files/files.service.js";
import {
  ObjectStorageError,
  type ObjectStorage,
} from "../../src/modules/files/object-storage.js";
import {
  UPLOAD_SLOTS,
  UploadSlots,
} from "../../src/modules/files/upload-slots.js";
import { CatalogController } from "../../src/modules/catalog/catalog.controller.js";
import { CatalogService } from "../../src/modules/catalog/catalog.service.js";
import { ReviewsController } from "../../src/modules/reviews/reviews.controller.js";
import { ReviewsService } from "../../src/modules/reviews/reviews.service.js";
import { openTestPool, resetDatabase } from "./database.js";
import {
  prepareOperatorVisitsDatabase,
  migrateOperatorVisits,
} from "./operator-visits-database.js";
import { seedSubmissionProfile } from "./profile-submit.js";
import { createVerifiedFixtureWorkflow } from "./verified-fixture.js";
import { ORGANIZATION_TYPE } from "./organization-type.js";
import { TEST_POLICY } from "./policy.js";
/** Own disposable PG, real business services; local cookie session/private object storage are bounded fixtures. */
class BrowserStorage implements ObjectStorage {
  data = new Map<string, Buffer>();
  async put(bucket: string, key: string, bytes: Buffer) {
    this.data.set(bucket + "/" + key, Buffer.from(bytes));
  }
  async get(bucket: string, key: string) {
    const bytes = this.data.get(bucket + "/" + key);
    if (!bytes) throw new ObjectStorageError("get", "NoSuchKey");
    return Readable.from([bytes]);
  }
  async copy(from: string, key: string, to: string) {
    const bytes = this.data.get(from + "/" + key);
    if (!bytes) throw new ObjectStorageError("copy", "NoSuchKey");
    this.data.set(to + "/" + key, Buffer.from(bytes));
  }
  async remove(bucket: string, key: string) {
    this.data.delete(bucket + "/" + key);
  }
}
const dir = "/tmp/imbc-operator-visits-browser-20261117-01";
mkdirSync(dir, { recursive: true });
if (new URL(process.env.TEST_DATABASE_URL!).port !== "55437")
  throw Error("New owned fixture only");
const pool = openTestPool();
await resetDatabase(pool);
await prepareOperatorVisitsDatabase(pool);
const workflow = await createVerifiedFixtureWorkflow(pool),
  g = await seedSubmissionProfile(pool),
  pending = await seedSubmissionProfile(pool);
await workflow.verify(g);
await workflow.green(g);
await workflow.verify(pending); // exact pending review queue uses a subsequent valid changed submission below only if needed.
await migrateOperatorVisits(pool);
const imbc = (
    await pool.query("select id from organizations where type='imbc'")
  ).rows[0].id,
  actors = {} as Record<Role, AuthUser>;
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
      [org, role + "@browser-visits.local", role, "Browser " + role],
    )
  ).rows[0];
  actors[role] = {
    id: a.id,
    organizationId: org,
    organizationType: ORGANIZATION_TYPE[role],
    role,
    email: role + "@browser-visits.local",
    fullName: "Browser " + role,
    locale: "en",
  };
}
const roleName = "imbc_visits_browser_" + randomUUID().replaceAll("-", ""),
  password = randomUUID();
await pool.query(
  `create role ${pg.escapeIdentifier(roleName)} login password ${pg.escapeLiteral(password)}`,
);
await applyAppRoleGrants(pool, roleName);
const dsn = new URL(process.env.TEST_DATABASE_URL!);
dsn.username = roleName;
dsn.password = password;
const appPool = new pg.Pool({ connectionString: dsn.href, max: 8 }),
  db = drizzle(appPool, { schema, casing: "snake_case" }) as Database,
  audit = new AuditService(db),
  storage = new BrowserStorage(),
  visits = new OperatorVisitsService(appPool, audit);
const files = new FilesService(
    db,
    {
      send: () => {
        throw Error("No file queue");
      },
    } as never,
    storage,
    { S3_BUCKET_FILES: "visits-private" } as Env,
    audit,
  ),
  uploads = new VisitUploadService(appPool, files, audit),
  catalog = new CatalogService(
    db,
    { get: async () => null, set: async () => null } as never,
    audit,
  ),
  reviews = new ReviewsService(appPool, audit);
const one = await visits.create(
  actors.operator,
  g.profile,
  { visitedOn: "2024-02-29", fileId: null },
  randomUUID(),
);
let authBusy = false;
@Controller("auth")
class FixtureMe {
  @Get("me") me(@Auth() a: AuthContext) {
    return {
      user: a.user,
      gates: { mfa: true, responsibility: true },
      homePath: roleHome(a.user.role),
    };
  }
}
class BrowserModule {}
Module({
  controllers: [
    FixtureMe,
    OperatorVisitsController,
    OperatorVisitReviewsController,
    VisitUploadController,
    FilesController,
    CatalogController,
    ReviewsController,
  ],
  providers: [
    { provide: POLICY, useValue: TEST_POLICY },
    { provide: AuditService, useValue: audit },
    { provide: OperatorVisitsService, useValue: visits },
    { provide: FilesService, useValue: files },
    { provide: VisitUploadService, useValue: uploads },
    VisitUploadGuard,
    { provide: CatalogService, useValue: catalog },
    { provide: ReviewsService, useValue: reviews },
    {
      provide: UPLOAD_SLOTS,
      useValue: new UploadSlots({ process: 4, account: 2 }),
    },
    {
      provide: ENV,
      useValue: {
        SESSION_COOKIE_NAME: "visits-session",
        PUBLIC_URL: "http://127.0.0.1:18322",
      },
    },
    {
      provide: SessionService,
      useValue: {
        resolve: async (token: string) => {
          if (!ROLES.includes(token as Role)) return null;
          return {
            sessionId: randomUUID(),
            user: actors[token as Role],
            mfaPassed: true,
            responsibilityAccepted: true,
          };
        },
      },
    },
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_FILTER, useClass: ProblemDetailsFilter },
  ],
})(BrowserModule);
const app = await NestFactory.create<NestExpressApplication>(BrowserModule, {
  logger: false,
});
configureHttp(app);
app.use((req: any, res: any, next: any) => {
  const started = Date.now();
  res.once("finish", () =>
    appendFileSync(
      dir + "/network.ndjson",
      JSON.stringify({
        at: new Date().toISOString(),
        method: req.method,
        path: req.originalUrl,
        status: res.statusCode,
        ms: Date.now() - started,
      }) + "\n",
    ),
  );
  next();
});
app.use("/__fixture/login", (req: any, res: any) => {
  const role = req.query.role;
  if (!ROLES.includes(role)) return res.sendStatus(400);
  res.cookie("visits-session", role, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
  });
  const to =
    role === "operator"
      ? `/companies/${g.profile}`
      : ["expert", "director"].includes(role)
        ? `/imbc/profiles/${g.profile}/operator-visits`
        : `/imbc/profiles/${g.profile}/operator-visits`;
  res.redirect(to);
});
app.use("/__fixture/control", async (req: any, res: any) => {
  const mode = req.query.mode;
  if (mode === "authBusy") authBusy = true;
  else if (mode === "normal") {
    authBusy = false;
    await pool.query(
      "update policy_rule set effect='allow' where role='operator' and action='operator_marks.write'",
    );
  } else if (mode === "scopeDenied")
    await pool.query(
      "update policy_rule set effect='deny' where role='operator' and action='operator_marks.write'",
    );
  else return res.sendStatus(400);
  res.json({ mode });
});
app.use("/api/auth/me", (req: any, res: any, next: any) =>
  authBusy
    ? res
        .status(503)
        .json({
          status: 503,
          code: "busy",
          title: "Fixture auth transport unavailable",
        })
    : next(),
);
await app.listen(18321, "127.0.0.1");
writeFileSync(
  dir + "/ready.json",
  JSON.stringify(
    {
      base: "http://127.0.0.1:18321",
      web: "http://127.0.0.1:18322",
      profileId: g.profile,
      visitId: one.id,
      actors: Object.fromEntries(
        Object.entries(actors).map(([role, a]) => [
          role,
          { id: a.id, organizationId: a.organizationId },
        ]),
      ),
    },
    null,
    2,
  ) + "\n",
);
let closing = false;
const close = async () => {
  if (closing) return;
  closing = true;
  await app.close();
  await appPool.end();
  await workflow.close();
  await pool.query(`drop owned by ${pg.escapeIdentifier(roleName)}`);
  await pool.query(`drop role ${pg.escapeIdentifier(roleName)}`);
  await pool.end();
  writeFileSync(
    dir + "/closed.json",
    JSON.stringify({ app: true, pools: true, queue: true, role: true }) + "\n",
  );
  process.exit(0);
};
process.on("SIGTERM", () => void close());
process.on("SIGINT", () => void close());
