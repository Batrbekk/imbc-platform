import { createHash, randomBytes } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import {
  readFileSync,
  writeFileSync,
  mkdtempSync,
  mkdirSync,
  realpathSync,
  readdirSync,
  statSync,
  lstatSync,
  existsSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import { pilotCount, readSeedPlan } from "./nfr07/seed-plan.mjs";
import { bindFullResult, createFullLease, diskFloor, enginePin, fullJson, privateBytes, verifyConditions } from "./nfr07/native-full.mjs";
import { PROFILE_COUNT } from "./nfr07/contract.mjs";
const ROOT = realpathSync(fileURLToPath(new URL("../", import.meta.url))),
  API = join(ROOT, "apps/api");
const require = createRequire(join(API, "package.json")),
  { Pool } = require("pg");
const vitest = join(
  dirname(require.resolve("vitest/package.json")),
  "vitest.mjs",
);
const sha = (b) => createHash("sha256").update(b).digest("hex");
const safeError = (message) => new Error(message);
const SMTP_PHASES = new Set([
  "local_smtp", "migration_invites", "release2_subscription_execution", "release2_subscription_warning",
]);
const NFR07_PILOT_PHASE = "nfr07_seed_pilot";
const NFR07_FULL_PHASE = "nfr07_seed_full";
const NFR07_PRODUCT = "e8f16925196e149220a3f7dca6e7421767c68ff6";
const NFR07_ALLOWED_COMPANION_FILES = new Set([
  "apps/api/test/nfr07-seed-pilot.native.ts",
  "apps/api/test/support/native-cohort.ts",
  "apps/api/test/support/profile-submit.ts",
  "apps/api/vitest.nfr07-pilot.config.ts",
  "docs/deployment/nfr07-load-acceptance.md",
  "docs/deployment/nfr07-session-preparation.md",
  "scripts/run-api-native.mjs",
  "scripts/run-api-native.test.mjs",
  ...["contract.test.mjs", "prepare.mjs", "run.mjs", "seed-plan.d.mts", "seed-plan.mjs", "seed-plan.test.mjs", "native-full.mjs", "native-full.test.mjs"]
    .map((file) => "scripts/nfr07/" + file),
  ...["admission.mjs", "browser.mjs", "cli.mjs", "core.mjs", "files.mjs", "package-lock.json", "package.json", "preparer.test.mjs"]
    .map((file) => "scripts/nfr07/session-preparer/" + file),
]);
const NFR07_PILOT_FILES = ["test/nfr07-seed-pilot.native.ts"];
export function validateSuiteManifest(manifest, files) {
  if (
    manifest.version !== 1 ||
    !manifest.groups ||
    typeof manifest.groups !== "object"
  )
    throw safeError("Native suite manifest invalid");
  const classified = Object.values(manifest.groups).flat();
  if (
    classified.some(
      (x) => typeof x !== "string" || !/^test\/[a-z0-9.-]+\.test\.ts$/.test(x),
    ) ||
    new Set(classified).size !== classified.length
  )
    throw safeError("Every API test must have exactly one named phase");
  if ([...classified].sort().join("\n") !== [...files].sort().join("\n"))
    throw safeError("API suite partition does not match discovery");
  return classified;
}
export function verifyFixtureBundle(root = ROOT) {
  const f = join(root, "apps/api/test/fixtures/file-cutover-2026-11-16");
  const pins = [
    [
      "file33.dump",
      "beabaa194f41e95fe4ba77246a17ae2fc6a4a887dd0cdd8ce66ca5e723582171",
      694593,
    ],
    [
      "file33-proof.json",
      "7c85b4daf9c923ca001a483a011b5cb5b85c6ee5b291a1bd321345acde344645",
      29949,
    ],
    [
      "legacy31-proof-original.json",
      "b5b47c13be37aeeb62f47f9e767a0c32fbe8b51318f6df782fd0d5ced65fc309",
      15456,
    ],
  ];
  for (const [name, hash, size] of pins) {
    const p = join(f, name),
      s = lstatSync(p);
    if (
      !s.isFile() ||
      s.isSymbolicLink() ||
      s.size !== size ||
      sha(readFileSync(p)) !== hash
    )
      throw safeError("Immutable historical fixture provenance failed");
  }
  const archive = join(
    root,
    "apps/api/test/fixtures/legacy31-source-2026-11-16.tar",
  );
  if (
    lstatSync(archive).isSymbolicLink() ||
    sha(readFileSync(archive)) !==
      "8ecd2f472274b5d288f252137b5e8eb7cbb70c2c9bbf92deab871feac873d3e4"
  )
    throw safeError("Immutable legacy31 archive provenance failed");
  const manifest = JSON.parse(
    readFileSync(archive.replace(/\.tar$/, ".MANIFEST.json")),
  );
  if (
    sha(readFileSync(archive.replace(/\.tar$/, ".MANIFEST.json"))) !==
    "a004209966efd432d523dbb3dd935b73f56274fd59e16b3fbc567cbc754c7bf1"
  )
    throw safeError("Immutable legacy31 manifest provenance failed");
  if (
    manifest.archiveSHA256 !== sha(readFileSync(archive)) ||
    manifest.sourceOwnerManifestSHA256 !==
      "00941a10ac4365f4cb1f281a388c010d16516d037b9a87074a7a336154ea05ec" ||
    manifest.transitiveSourceCount !== 141 ||
    manifest.files.length !== 175
  )
    throw safeError("Legacy31 provenance manifest failed");
  return manifest;
}
function cleanEnvironment() {
  const env = { ...process.env };
  for (const key of Object.keys(env))
    if (
      /^(TEST_|IMBC_NATIVE|IMBC_NFR07|EONDIRIS_|ADATA_|AWS_|AZURE_|S3_|OIDC_|REDIS_|SMTP_|SURVEY_NOTICE_|DATABASE_URL|PGBOSS_|KEYCLOAK_|DB_)/.test(
        key,
      )
    )
      delete env[key];
  return env;
}
function exec(args, input, env=process.env) {
  try {
    return execFileSync("docker", args, {
      input, env,
      encoding: "utf8",
      timeout: 20000,
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch {
    throw safeError(
      "Owned Docker operation failed; private diagnostics withheld",
    );
  }
}
function captureSources() {
  const found = [];
  function scan(folder) {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (
        entry.name === "node_modules" ||
        entry.name === "dist" ||
        entry.name === "artifacts"
      )
        continue;
      const p = join(folder, entry.name);
      if (entry.isDirectory()) scan(p);
      else if (entry.isFile())
        found.push({ path: relative(ROOT, p), sha256: sha(readFileSync(p)) });
    }
  }
  for (const p of [
    "apps/api/src",
    "apps/api/drizzle",
    "apps/api/test",
    "packages/contracts/src",
  ])
    scan(join(ROOT, p));
  for (const p of [
    "scripts/run-api-native.mjs",
    "scripts/native-errors-reporter.mjs",
    "scripts/run-api-native.test.mjs",
    "apps/api/package.json",
    "apps/api/vitest.config.ts",
    "apps/api/vitest.nfr07-pilot.config.ts",
    "scripts/nfr07/contract.mjs",
    "scripts/nfr07/seed-plan.mjs",
    "scripts/nfr07/native-full.mjs",
    ".github/workflows/ci.yml",
    ".nvmrc",
  ])
    found.push({ path: p, sha256: sha(readFileSync(join(ROOT, p))) });
  return found.sort((a, b) => a.path.localeCompare(b.path));
}
const children = new Set();
let stopping = false;
async function choosePort() {
  for (let n = 0; n < 50; n++) {
    const server = createServer();
    await new Promise((ok, no) => {
      server.once("error", no);
      server.listen(0, "127.0.0.1", ok);
    });
    const port = server.address().port;
    await new Promise((ok) => server.close(ok));
    if (![55432, 55433, 55434, 55435, 55436].includes(port)) return port;
  }
  throw safeError("Could not select an independent loopback port");
}
export async function prepareNativePlan() {
  const manifest = JSON.parse(
    readFileSync(join(API, "test/native-suite-manifest.json")),
  );
  validateSuiteManifest(
    manifest,
    readdirSync(join(API, "test"))
      .filter((x) => x.endsWith(".test.ts"))
      .map((x) => "test/" + x),
  );
  verifyFixtureBundle();
  const root = realpathSync(
      mkdtempSync(join(tmpdir(), "imbc-api-native-plan-")),
    ),
    phases = {};
  for (const name of Object.keys(manifest.groups))
    if (name !== "unit_only")
      phases[name] = {
        nonce: randomBytes(32).toString("hex"),
        port: await choosePort(),
        ...(SMTP_PHASES.has(name)
          ? { smtpPort: await choosePort(), httpPort: await choosePort() }
          : {}),
      };
  const path = join(root, "plan.json");
  writeFileSync(path, JSON.stringify({ version: 1, phases }), {
    flag: "wx",
    mode: 0o600,
  });
  return {
    path,
    resources: Object.entries(phases).map(([name, p]) => ({
      phase: name,
      label: "imbc-native-" + p.nonce.slice(0, 16),
      port: p.port,
      smtpPort: p.smtpPort,
      httpPort: p.httpPort,
    })),
  };
}
async function childRun(args, cwd, env, log, phaseId) {
  if (stopping) throw safeError("Native run interrupted");
  const child = spawn(process.execPath, args, {
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  const buffers = [];
  child.stdout.on("data", (b) => buffers.push(b));
  child.stderr.on("data", (b) => buffers.push(b));
  return await new Promise((ok, no) => {
    child.once("error", () => {
      children.delete(child);
      no(safeError("Native child could not start"));
    });
    child.once("close", (code, signal) => {
      children.delete(child);
      let output = Buffer.concat(buffers).toString();
      for (const secret of [
        env.TEST_DATABASE_URL,
        env.EONDIRIS_TEST_DATABASE_URL,
      ])
        if (secret)
          output = output.replaceAll(secret, "[private test database]");
      writeFileSync(log, output, { flag: "wx", mode: 0o600 });
      writeFileSync(
        log + ".lifecycle.json",
        JSON.stringify({
          phaseId,
          command: [process.execPath, ...args],
          cwd,
          exitCode: code,
          signal,
        }),
        { flag: "wx", mode: 0o600 },
      );
      code === 0
        ? ok()
        : no(
            safeError(
              "Native child failed; inspect its owned sanitized report",
            ),
          );
    });
  });
}
function recordPhaseFailure(phaseId, args, cwd, log, report, error) {
  const file = log + ".failure.json";
  if (existsSync(file)) return;
  let child = null;
  if (existsSync(log + ".lifecycle.json"))
    child = JSON.parse(readFileSync(log + ".lifecycle.json"));
  let summary = null;
  const available = existsSync(report);
  if (available) {
    try {
      const r = JSON.parse(readFileSync(report));
      summary = {
        success: r.success,
        passed: r.numPassedTests,
        failed: r.numFailedTests,
        pending: r.numPendingTests,
        todo: r.numTodoTests,
        files: r.testResults?.length ?? 0,
      };
    } catch {
      summary = { invalidJSON: true };
    }
  }
  writeFileSync(
    file,
    JSON.stringify(
      {
        phaseId,
        command: [process.execPath, ...args],
        cwd,
        reportPath: report,
        reportAvailable: available,
        reportSummary: summary,
        child,
        error: error.message,
      },
      null,
      2,
    ),
    { flag: "wx", mode: 0o600 },
  );
}
export async function runNativeChild({ phaseId, args, cwd, env, log, report }) {
  try {
    await childRun(args, cwd, env, log, phaseId);
    if (!existsSync(report))
      throw safeError("Native phase did not write its own JSON report");
    return JSON.parse(readFileSync(report));
  } catch (error) {
    recordPhaseFailure(phaseId, args, cwd, log, report, error);
    throw error;
  }
}
function readReport(path, selected) {
  const r = JSON.parse(readFileSync(path));
  const actual = r.testResults
    .map((x) => relative(API, x.name).replaceAll("\\", "/"))
    .sort();
  if (
    !r.success ||
    r.numFailedTests ||
    r.numPendingTests ||
    r.numTodoTests ||
    !r.numPassedTests ||
    actual.join("\n") !== [...selected].sort().join("\n") ||
    r.testResults.some(
      (f) =>
        !f.assertionResults.length ||
        f.assertionResults.some((t) => t.status !== "passed"),
    )
  )
    throw safeError(
      "Every named native assertion must execute and pass, with zero skips/todos",
    );
  return {
    files: actual,
    passed: r.numPassedTests,
    failed: r.numFailedTests,
    pending: r.numPendingTests,
    todo: r.numTodoTests,
  };
}
async function phaseRun(name, selected, env, dir) {
  const output = join(dir, name + ".json");
  const errors = join(dir, name + "-unhandled.json");
  const log = join(dir, name + ".log");
  const args = [
    vitest,
    "run",
    ...([NFR07_PILOT_PHASE, NFR07_FULL_PHASE].includes(name) ? ["--config", "vitest.nfr07-pilot.config.ts"] : []),
    ...selected,
    "--reporter=default",
    "--reporter=json",
    "--reporter=" + join(ROOT, "scripts/native-errors-reporter.mjs"),
    "--outputFile.json=" + output,
  ];
  try {
    await runNativeChild({
      phaseId: name,
      args,
      cwd: API,
      env: { ...env, IMBC_NATIVE_ERRORS_FILE: errors },
      log,
      report: output,
    });
    if (JSON.parse(readFileSync(errors)).count !== 0)
      throw safeError("Native unhandled errors must be zero");
    return readReport(output, selected);
  } catch (error) {
    recordPhaseFailure(name, args, API, log, output, error);
    throw error;
  }
}
async function ready(c, user, db, command=exec) {
  for (let n = 0; n < 100; n++) {
    try {
      const comm = command(["exec", c, "cat", "/proc/1/comm"]).trim();
      command(["exec", c, "pg_isready", "-U", user, "-d", db]);
      if (comm === "postgres") return;
    } catch {}
    await new Promise((ok) => setTimeout(ok, 200));
  }
  throw safeError("Owned PostgreSQL did not become ready");
}
function saveContext(c, privateDir) {
  const path = join(privateDir, "context.json");
  writeFileSync(path, JSON.stringify(c), { mode: 0o600 });
  return {
    IMBC_NATIVE_CONTEXT: path,
    IMBC_NATIVE_CONTEXT_SHA256: sha(readFileSync(path)),
  };
}
async function extractLegacy(dir, manifest, c, env) {
  const old = join(dir, "legacy31-execution");
  mkdirSync(old, { mode: 0o700 });
  execFileSync(
    "tar",
    [
      "-xf",
      join(API, "test/fixtures/legacy31-source-2026-11-16.tar"),
      "-C",
      old,
    ],
    { timeout: 10000 },
  );
  for (const pin of manifest.files) {
    const p = join(old, pin.path);
    if (lstatSync(p).isSymbolicLink() || sha(readFileSync(p)) !== pin.sha256)
      throw safeError("Extracted legacy archive changed");
  }
  const nodeModules = join(API, "node_modules");
  symlinkSync(nodeModules, join(old, "apps/api/node_modules"));
  writeFileSync(join(old, "package.json"), JSON.stringify({ type: "module" }));
  const entry = join(old, manifest.entrypoint),
    original = readFileSync(entry, "utf8");
  const contextHelper = join(API, "test/support/native-cohort.ts"),
    artifactHelper = join(API, "test/support/native-artifacts.ts");
  let edited = original
    .replace(
      "if(new URL(process.env.TEST_DATABASE_URL!).port!=='55434')throw new Error('Owner exclusive55434');",
      "assertNativeTestUrl(process.env.TEST_DATABASE_URL);",
    )
    .replace(
      "writeFileSync('/tmp/imbc-file-cutover-nonempty-seed-proof.json',",
      "writeNativeArtifact('legacy31-seed-proof.json',",
    );
  if (
    edited === original ||
    !edited.includes("writeNativeArtifact('legacy31-seed-proof.json',")
  )
    throw safeError("Exact legacy execution-only IO adapter failed");
  edited =
    `import { assertNativeTestUrl } from ${JSON.stringify(contextHelper)};\nimport { writeNativeArtifact } from ${JSON.stringify(artifactHelper)};\n` +
    edited;
  writeFileSync(entry, edited);
  // The original archive stays unchanged; only these two declared execution-copy adapters differ.
  const database = join(old, "apps/api/test/support/database.ts");
  const dbOriginal = readFileSync(database, "utf8");
  writeFileSync(
    database,
    `import { verifyNativeCohort } from ${JSON.stringify(contextHelper)};\n` +
      dbOriginal.replace(
        "export async function resetDatabase(pool: pg.Pool): Promise<void> {",
        "export async function resetDatabase(pool: pg.Pool): Promise<void> {\n await verifyNativeCohort(pool,true);",
      ),
  );
  const config = join(old, "apps/api/vitest.native.config.mts");
  writeFileSync(
    config,
    `import swc from 'unplugin-swc';\nimport {defineConfig} from 'vitest/config';\nexport default defineConfig({plugins:[swc.vite({tsconfigFile:false,module:{type:'es6'},jsc:{parser:{decorators:true},transform:{legacyDecorator:true,decoratorMetadata:true},keepClassNames:true,target:'es2023'}})],resolve:{alias:{'@imbc/contracts':${JSON.stringify(join(old, "packages/contracts/src/index.ts"))}}},test:{include:['test/file-cutover-legacy-seed.integration.test.ts'],environment:'node',fileParallelism:false,setupFiles:[${JSON.stringify(join(API, "test/support/native-setup.ts"))}]}});\n`,
  );
  const report = join(dir, "legacy31-source-seed.json");
  const errors = join(dir, "legacy31-source-seed-unhandled.json");
  const log = join(dir, "legacy31-source-seed.log");
  const phaseId = "legacy31_no_reset:source_seed";
  const args = [
    vitest,
    "run",
    "--config",
    config,
    "--reporter=default",
    "--reporter=json",
    "--reporter=" + join(ROOT, "scripts/native-errors-reporter.mjs"),
    "--outputFile.json=" + report,
  ];
  try {
    const r = await runNativeChild({
      phaseId,
      args,
      cwd: join(old, "apps/api"),
      env: { ...env, IMBC_NATIVE_ERRORS_FILE: errors },
      log,
      report,
    });
    if (JSON.parse(readFileSync(errors)).count !== 0)
      throw safeError("Legacy seed unhandled errors must be zero");
    if (
      !r.success ||
      r.numFailedTests ||
      r.numPendingTests ||
      r.numTodoTests ||
      r.numPassedTests !== 1
    )
      throw safeError("Actual legacy31 seed must run and pass");
  } catch (error) {
    recordPhaseFailure(
      phaseId,
      args,
      join(old, "apps/api"),
      log,
      report,
      error,
    );
    throw error;
  }
  const receipt = join(c.artifactsRoot, "legacy31-seed-proof.json");
  const proof = JSON.parse(readFileSync(receipt));
  if (proof.before["public.policy_rule"]?.n !== 76 || proof.drained !== true)
    throw safeError("Actual old31 policy76/drain seed required");
  writeFileSync(
    join(dir, "legacy-execution-adapters.json"),
    JSON.stringify(
      {
        originalEntrySHA256: sha(Buffer.from(original)),
        executedEntrySHA256: sha(Buffer.from(edited)),
        originalDatabaseSHA256: sha(Buffer.from(dbOriginal)),
        executedDatabaseSHA256: sha(readFileSync(database)),
        generatedConfigurationSHA256: sha(readFileSync(config)),
        generatedPackageMetadataSHA256: sha(
          readFileSync(join(old, "package.json")),
        ),
        seedReceiptSHA256: sha(readFileSync(receipt)),
        limits:
          "Only execution-copy cohort/output adapters and explicit current SWC legacy decorators/metadata configuration; immutable source/archive untouched",
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  return { path: receipt, sha256: sha(readFileSync(receipt)) };
}
export async function runNative(options = {}) {
  if (!/^v26\./.test(process.version))
    throw safeError("Node26 is required for native CI");
  const seed = nfr07Options(options);
  const manifest = JSON.parse(
    readFileSync(join(API, "test/native-suite-manifest.json")),
  );
  validateSuiteManifest(
    manifest,
    readdirSync(join(API, "test"))
      .filter((x) => x.endsWith(".test.ts"))
      .map((x) => "test/" + x),
  );
  const archive = verifyFixtureBundle(); // Before any reset/container side effect.
  const selected = seed ? [seed.full ? NFR07_FULL_PHASE : NFR07_PILOT_PHASE] : options.phase ? [options.phase] : Object.keys(manifest.groups);
  if (!seed && selected.some((x) => !manifest.groups[x]))
    throw safeError("Unknown native phase");
  let pinned;
  if (options.phase !== "unit_only") {
    if (
      process.env.DOCKER_HOST &&
      !process.env.DOCKER_HOST.startsWith("unix://")
    )
      throw safeError("Native CI requires a local Docker daemon");
    const dockerContext = JSON.parse(exec(["context", "inspect"]))[0];
    if (!dockerContext?.Endpoints?.docker?.Host?.startsWith("unix://"))
      throw safeError("Native CI requires a verified local Docker context");
    if (seed?.full) {
      const endpoint = dockerContext.Endpoints.docker.Host;
      if (process.env.DOCKER_HOST && process.env.DOCKER_HOST !== endpoint) throw safeError("NFR-07 full requires one Docker endpoint");
      const dockerEnv = { ...process.env };
      for (const key of ["DOCKER_HOST","DOCKER_CONTEXT","DOCKER_TLS_VERIFY","DOCKER_CERT_PATH"]) delete dockerEnv[key];
      pinned = enginePin(endpoint, (args, input) => exec(args, input, dockerEnv));
    }
  }
  let planned;
  if (options.plan) {
    const s = lstatSync(options.plan);
    if (!s.isFile() || s.isSymbolicLink() || (s.mode & 0o077) !== 0)
      throw safeError("Private native plan required");
    planned = JSON.parse(readFileSync(options.plan));
    if (planned.version !== 1) throw safeError("Native plan invalid");
  }
  const before = captureSources(),
    run = mkdtempSync(join(tmpdir(), "imbc-api-native-")),
    runDir = realpathSync(run);
  console.log(JSON.stringify({ status: "started", runDirectory: runDir }));
  const envBase = cleanEnvironment(),
    all = [];
  let fullRun;
  const onSignal = () => {
    stopping = true;
    for (const child of children) {
      child.kill("SIGTERM");
      const timer = setTimeout(() => {
        if (children.has(child)) child.kill("SIGKILL");
      }, 10000);
      timer.unref();
    }
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    for (const name of selected) {
      if (stopping) throw safeError("Native run interrupted before next phase");
      const dir = join(runDir, name);
      mkdirSync(dir, { mode: 0o700 });
      const outputs = join(dir, "artifacts");
      mkdirSync(outputs, { mode: 0o700 });
      if (name === "unit_only") {
        all.push({
          name,
          ...(await phaseRun(name, manifest.groups[name], envBase, dir)),
        });
        continue;
      }
      const choice = planned?.phases?.[name];
      if (
        planned &&
        (!choice ||
          !/^[a-f0-9]{64}$/.test(choice.nonce) ||
          !Number.isInteger(choice.port) ||
          choice.port < 1024 ||
          choice.port > 65535 ||
          [55432, 55433, 55434, 55435, 55436].includes(choice.port))
      )
        throw safeError("Native planned resource invalid");
      const nonce = choice?.nonce ?? randomBytes(32).toString("hex"),
        label = "imbc-native-" + nonce.slice(0, 16),
        user = "imbc_test_owner";
      const db = name === "eondiris" ? "imbc_eondiris_test" : "imbc_auth_test",
        password = randomBytes(32).toString("hex");
      const privateDir = join(dir, "private");
      mkdirSync(privateDir, { mode: 0o700 });
      const envFile = join(privateDir, "postgres.env");
      writeFileSync(
        envFile,
        `POSTGRES_USER=${user}\nPOSTGRES_DB=${db}\nPOSTGRES_PASSWORD=${password}\n`,
        { mode: 0o600 },
      );
      let id, mailpit, fullLease, fullCleanup, fullBinding, fullReceipt, fullPart;
      const command = pinned?.command ?? exec;
      const cleanup = [];
      try {
        const cached = fullJson(command(["image", "inspect", "postgres:18-alpine"]));
        const image = cached[0].Id;
        if (seed?.full) {
          diskFloor(dir);
          if(cached.length!==1 || cached[0].Os!=="linux" || Object.keys(cached[0].Config?.Volumes??{}).some(k=>k!=="/var/lib/postgresql"))
            throw safeError("NFR-07 full requires cached Linux Postgres without extra volumes");
          fullBinding={cohort:seed.cohort,buildSha:seed.buildSha,runnerSha:seed.runnerSha,configSha256:seed.configSha256,
            planSha256:seed.sha256,nativeAttemptSha256:sha(Buffer.from(nonce))};
          fullLease=createFullLease({run:dir,pinned,label,nonce,image,binding:fullBinding});
          fullLease.admit();
        }
        const createArgs = [
          "create",
          "--name",
          label + "-pg",
          "--label",
          "imbc.native.owner=" + label,
          "--env-file",
          envFile,
          "-p",
          "127.0.0.1:" + (choice?.port ?? "") + ":5432",
          "--mount",
          "type=tmpfs,destination=/var/lib/postgresql",
          image,
        ];
        id = fullLease ? fullLease.create() : command(createArgs).trim();
        if (fullLease) { fullLease.start(); fullLease.measure(); }
        else command(["start", id]);
        await ready(id, user, db, command);
        const row = fullJson(command(["inspect", id]))[0],
          bindings = row.NetworkSettings.Ports["5432/tcp"];
        if (
          bindings.length !== 1 ||
          bindings[0].HostIp !== "127.0.0.1" ||
          [55432, 55433, 55434, 55435, 55436].includes(
            Number(bindings[0].HostPort),
          )
        )
          throw safeError("Owned PG loopback binding failed");
        const port = Number(bindings[0].HostPort),
          connectionString = `postgres://${user}:${password}@127.0.0.1:${port}/${db}`;
        const pool = new Pool({ connectionString, max: 1 });
        try {
          const others = (
            await pool.query(
              "select count(*)::int n from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid() and backend_type='client backend'",
            )
          ).rows[0].n;
          if (others !== 0) throw safeError("Owned database is not exclusive");
          await pool.query(
            `COMMENT ON DATABASE "${db}" IS 'imbc-native-run:${nonce}'`,
          );
        } finally {
          await pool.end();
        }
        const mode = SMTP_PHASES.has(name) ? "smtp" : {
          [NFR07_PILOT_PHASE]: "nfr07-seed",
          [NFR07_FULL_PHASE]: "nfr07-seed-full",
          current_native: "current",
          release1_runtime_readiness: "current",
          initial_import: "current",
          release1_join: "current",
          release2_forecast: "current",
          release2_forecast_intake: "current",
          release2_forecast_publication: "current",
          release2_forecast_read: "current",
          release2_nda: "current",
          release2_account_nda: "current",
          release2_pull_admin: "current",
          release2_forecast_admin: "current",
          release2_technical_requirements: "current",
          release2_technical_requirements_read: "current",
          release2_agar_requests: "current",
          release2_export_subscriptions: "current",
          historical33_restore: "restore33",
          legacy31_no_reset: "seed31",
          captured_process: "process",
          eondiris: "eondiris",
        }[name];
        const c = {
          version: 1,
          nonce,
          mode,
          repositoryRoot: ROOT,
          containerId: id,
          imageId: image,
          startedAt: row.State.StartedAt,
          label,
          database: db,
          user,
          connectionString,
          port,
          artifactsRoot: outputs,
          ...(fullBinding ? {fullSeed: fullBinding} : {}),
        };
        let env = {
          ...envBase,
          ...saveContext(c, privateDir),
          [name === "eondiris"
            ? "EONDIRIS_TEST_DATABASE_URL"
            : "TEST_DATABASE_URL"]: connectionString,
        };
        if (pinned) {
          delete env.DOCKER_CONTEXT; delete env.DOCKER_TLS_VERIFY; delete env.DOCKER_CERT_PATH;
          env.DOCKER_HOST=pinned.host; // native-cohort checks must inspect the very same pinned Unix endpoint.
        }
        if (seed) {
          env = {
            ...env,
            IMBC_NFR07_SEED_PLAN: seed.path,
            IMBC_NFR07_SEED_PLAN_SHA256: seed.sha256,
            IMBC_NFR07_SEED_BUILD_SHA: seed.buildSha,
            IMBC_NFR07_SEED_RUNNER_SHA: seed.runnerSha,
            IMBC_NFR07_SEED_COUNT: String(seed.count),
            IMBC_NFR07_SEED_SCOPE: seed.full ? "full" : "pilot",
          };
        }
        if (SMTP_PHASES.has(name)) {
          const mi = JSON.parse(
            exec(["image", "inspect", "axllent/mailpit:latest"]),
          )[0].Id;
          mailpit = exec([
            "create",
            "--name",
            label + "-mail",
            "--label",
            "imbc.native.owner=" + label,
            "-p",
            "127.0.0.1:" + (choice?.smtpPort ?? "") + ":1025",
            "-p",
            "127.0.0.1:" + (choice?.httpPort ?? "") + ":8025",
            mi,
          ]).trim();
          exec(["start", mailpit]);
          for (let retry = 0; ; retry++) {
            try {
              exec(["exec", mailpit, "/mailpit", "readyz"]);
              break;
            } catch {
              if (retry >= 50)
                throw safeError("Local Mailpit did not become ready");
              await new Promise((ok) => setTimeout(ok, 200));
            }
          }
          const m = JSON.parse(exec(["inspect", mailpit]))[0];
          c.mailpit = {
            containerId: mailpit,
            imageId: mi,
            smtpUrl:
              "smtp://127.0.0.1:" +
              m.NetworkSettings.Ports["1025/tcp"][0].HostPort,
            httpUrl:
              "http://127.0.0.1:" +
              m.NetworkSettings.Ports["8025/tcp"][0].HostPort,
          };
          env = {
            ...env,
            ...saveContext(c, privateDir),
            SURVEY_NOTICE_TEST_SMTP_URL: c.mailpit.smtpUrl,
            SURVEY_NOTICE_TEST_MAILPIT_URL: c.mailpit.httpUrl,
          };
        }
        if (name === "legacy31_no_reset") {
          c.legacySeed = await extractLegacy(dir, archive, c, env);
          c.mode = "no-reset31";
          const check = new Pool({ connectionString, max: 1 });
          try {
            if (
              (
                await check.query(
                  "select count(*)::int n from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid() and backend_type='client backend'",
                )
              ).rows[0].n !== 0
            )
              throw safeError("Legacy source process did not drain");
          } finally {
            await check.end();
          }
          env = { ...env, ...saveContext(c, privateDir) };
        }
        let capacity, capacityFailed=false;
        if(fullLease) capacity=setInterval(()=>{try{diskFloor(dir,false);}catch{if(!capacityFailed){capacityFailed=true;onSignal();}}},3000);
        try {
          const result = await phaseRun(name, seed ? NFR07_PILOT_FILES : manifest.groups[name], env, dir);
          if(fullLease){diskFloor(dir,false);if(capacityFailed)throw safeError("NFR-07 capacity dropped");
            fullReceipt=privateBytes(join(outputs,"nfr07-seed-full.json"));fullPart=result;
            await fullLease.withVerifiedExportWindow({artifacts:outputs,receipt:fullReceipt,...result}, async source => {
              // A separately reviewed portable exporter may run here, after business proof and before owned PostgreSQL removal.
              // This rehearsal emits no snapshot. A future exporter must bind the source and independently verify restore.
              source.assertLive();
            });
          }
          all.push({ name, mode: c.mode, ...result });
        } finally {if(capacity)clearInterval(capacity);}
      } finally {
        if (fullLease) {
          // Ambiguous creation/start/removal leaves the cross-checkout reservation in place, including when absent twice.
          fullCleanup=fullLease.cleanup();
        } else if (!seed?.full) {
          // Captured identity and label both must match. Never use container names for removal.
          const extraFile = join(outputs, "owned-process-containers.jsonl");
          try {
            for (const line of readFileSync(extraFile, "utf8")
              .split("\n")
              .filter(Boolean)) {
              const cid = JSON.parse(line).id;
              if (!/^[a-f0-9]{64}$/.test(cid))
                throw safeError("Invalid captured process receipt");
              let row;
              try {
                row = JSON.parse(exec(["inspect", cid]))[0];
              } catch {
                if (exec(["ps", "-aq", "--no-trunc"]).split(/\s+/).includes(cid))
                  throw safeError("Captured process cleanup observation failed");
                cleanup.push({ capturedId: cid, alreadyRemoved: true });
                continue;
              }
              if (
                row.Id !== cid ||
                row.Config.Labels["imbc.native.owner"] !== label
              )
                throw safeError("Owned process identity mismatch");
              exec(["rm", "--force", cid]);
              cleanup.push({ capturedId: cid, removed: true });
            }
          } catch (error) {
            if (error.code !== "ENOENT") throw error;
          }
          for (const cid of [mailpit, id].filter(Boolean)) {
            const row = JSON.parse(exec(["inspect", cid]))[0];
            if (
              row.Id !== cid ||
              row.Config.Labels["imbc.native.owner"] !== label
            )
              throw safeError("Owned cleanup identity mismatch");
            exec(["rm", "--force", cid]);
            cleanup.push({ capturedId: cid, removed: true });
          }
          writeFileSync(join(dir, "cleanup.json"), JSON.stringify(cleanup), {
            mode: 0o600,
          });
        }
      }
      if(fullLease) fullRun={lease:fullLease,run:dir,artifacts:outputs,binding:fullBinding,receipt:fullReceipt,cleanup:fullCleanup,...fullPart};
    }
    if(fullRun) await new Promise(resolve=>setImmediate(resolve));
    if (stopping)
      throw safeError("Interrupted native run cannot publish success");
    const after = captureSources();
    if (JSON.stringify(before) !== JSON.stringify(after))
      throw safeError("Native test source or historical fixture drift");
    const result = {
      success: true,
      runDirectory: runDir,
      phases: all,
      testFiles: all.reduce((n, p) => n + p.files.length, 0),
      passed: all.reduce((n, p) => n + p.passed, 0),
      failed: 0,
      pending: 0,
      todo: 0,
      sourceDrift: 0,
    };
    if(seed?.full){
      if(!fullRun)throw safeError("NFR-07 terminal result absent");
      const current=nfr07Options(options);
      if(current.runnerSha!==seed.runnerSha||current.sha256!==seed.sha256||current.configSha256!==seed.configSha256)
        throw safeError("NFR-07 source/plan changed");
      fullRun.lease.check(fullRun.cleanup);
      result.nfr07Seed=bindFullResult(fullRun);
      await new Promise(resolve=>setImmediate(resolve));if(stopping)throw safeError("Interrupted full seed");
      fullRun.lease.release(fullRun.cleanup);
      await new Promise(resolve=>setImmediate(resolve));if(stopping)throw safeError("Interrupted full seed");
    }
    writeFileSync(
      join(runDir, "RESULT.json"),
      JSON.stringify(result, null, 2),
      { flag: "wx", mode: 0o600 },
    );
    return result;
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
  }
}

function nfr07Options(options) {
  const full = options.nfr07SeedFull !== undefined;
  if (!full && options.nfr07SeedPilot === undefined && options.pilotCount === undefined) return null;
  if (options.phase || options.plan || (full && (options.nfr07SeedPilot !== undefined || options.pilotCount !== undefined)))
    throw safeError("NFR-07 seed mode must run alone in a new native cohort.");
  const path = full ? options.nfr07SeedFull : options.nfr07SeedPilot;
  if (!path) throw safeError("NFR-07 seed mode requires a private canonical plan.");
  const count = full ? PROFILE_COUNT : pilotCount(options.pilotCount);
  const { plan, sha256 } = readSeedPlan(path);
  if (full) verifyConditions(path,plan.configSha256);
  const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  function git(...args) {
    try {
      const output = execFileSync('git', ['-C', ROOT, ...args], { env: gitEnv, encoding: 'utf8', timeout: 10000,
        stdio: ['ignore', 'pipe', 'pipe'] });
      return args.includes('-z') ? output : output.trim();
    } catch { throw safeError('NFR-07 seed source checkout could not be verified.'); }
  }
  const runnerSha = git('rev-parse', 'HEAD');
  if (git('status', '--porcelain') || (!full && runnerSha !== plan.buildSha))
    throw safeError('NFR-07 seed mode requires clean source at the expected Git SHA.');
  if (full && (
    plan.buildSha !== NFR07_PRODUCT ||
    git('merge-base', NFR07_PRODUCT, runnerSha) !== NFR07_PRODUCT ||
    git('diff', '--no-renames', '--name-only', '-z', NFR07_PRODUCT, runnerSha)
      .split('\0').filter(Boolean).some((file) => !NFR07_ALLOWED_COMPANION_FILES.has(file))
  )) throw safeError('NFR-07 full seed tooling must preserve the exact catalog build.');
  return { path, sha256, buildSha: plan.buildSha, configSha256:plan.configSha256, cohort:plan.cohort, runnerSha, count, full };
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2);
  let phase,
    plan,
    nfr07SeedPilot,
    nfr07SeedFull,
    pilotCount,
    prepare = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--phase" && !phase && args[i + 1]) phase = args[++i];
    else if (args[i] === "--plan" && !plan && args[i + 1]) plan = args[++i];
    else if (args[i] === "--nfr07-seed-pilot" && !nfr07SeedPilot && args[i + 1]) nfr07SeedPilot = args[++i];
    else if (args[i] === "--nfr07-seed-full" && nfr07SeedFull === undefined && args[i + 1]) nfr07SeedFull = args[++i];
    else if (args[i] === "--pilot-count" && pilotCount === undefined && args[i + 1]) pilotCount = args[++i];
    else if (args[i] === "--prepare" && args.length === 1) prepare = true;
    else
      throw safeError(
        "Usage: run-api-native.mjs [--phase NAME] [--plan PATH] | --prepare | --nfr07-seed-pilot PATH [--pilot-count 10..20] | --nfr07-seed-full PATH",
      );
  }
  (prepare ? prepareNativePlan() : runNative({ phase, plan, nfr07SeedPilot, nfr07SeedFull, pilotCount }))
    .then((r) => console.log(JSON.stringify(r)))
    .catch((e) => {
      console.error(e.message);
      process.exitCode = 1;
    });
}
