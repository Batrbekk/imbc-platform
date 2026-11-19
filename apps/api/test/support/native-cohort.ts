import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

export type NativeMode =
  | "current"
  | "restore33"
  | "seed31"
  | "no-reset31"
  | "eondiris"
  | "smtp"
  | "process"
  | "nfr07-seed"
  | "nfr07-seed-full";
export interface NativeContext {
  version: 1;
  nonce: string;
  mode: NativeMode;
  repositoryRoot: string;
  containerId: string;
  imageId: string;
  startedAt: string;
  label: string;
  database: "imbc_auth_test" | "imbc_eondiris_test";
  user: string;
  connectionString: string;
  port: number;
  artifactsRoot: string;
  fullSeed?: { cohort: string; buildSha: string; runnerSha: string; configSha256: string; planSha256: string; nativeAttemptSha256: string };
  legacySeed?: { path: string; sha256: string };
  mailpit?: {
    containerId: string;
    imageId: string;
    smtpUrl: string;
    httpUrl: string;
  };
}
const fail = () => {
  throw new Error(
    "Verified disposable native cohort required; no database operation authorized",
  );
};
const modes: readonly string[] = [
  "current",
  "restore33",
  "seed31",
  "no-reset31",
  "eondiris",
  "smtp",
  "process",
  "nfr07-seed",
  "nfr07-seed-full",
];
export function nativeContext(): NativeContext {
  const path = process.env.IMBC_NATIVE_CONTEXT,
    expected = process.env.IMBC_NATIVE_CONTEXT_SHA256;
  if (
    !path ||
    !expected ||
    !isAbsolute(path) ||
    realpathSync(path) !== resolve(path)
  )
    return fail();
  const file = lstatSync(path),
    parent = statSync(dirname(path));
  if (
    !file.isFile() ||
    file.isSymbolicLink() ||
    (file.mode & 0o077) !== 0 ||
    (parent.mode & 0o077) !== 0 ||
    (process.getuid &&
      (file.uid !== process.getuid() || parent.uid !== process.getuid())) ||
    file.size > 65536
  )
    return fail();
  const bytes = readFileSync(path);
  if (createHash("sha256").update(bytes).digest("hex") !== expected)
    return fail();
  const c = JSON.parse(bytes.toString("utf8")) as NativeContext;
  if (
    c.version !== 1 ||
    !/^[a-f0-9]{64}$/.test(c.nonce) ||
    !modes.includes(c.mode) ||
    !/^[a-f0-9]{64}$/.test(c.containerId) ||
    !/^sha256:[a-f0-9]{64}$/.test(c.imageId) ||
    !/^imbc-native-[a-f0-9]+$/.test(c.label) ||
    !isAbsolute(c.repositoryRoot) ||
    !isAbsolute(c.artifactsRoot) ||
    !Number.isInteger(c.port) ||
    c.port < 1024 ||
    c.port > 65535 ||
    !["imbc_auth_test", "imbc_eondiris_test"].includes(c.database) ||
    !/^[a-z_][a-z0-9_]*$/.test(c.user)
  )
    return fail();
  if (
    c.repositoryRoot !==
      realpathSync(fileURLToPath(new URL("../../../../", import.meta.url))) ||
    c.artifactsRoot !== join(dirname(dirname(path)), "artifacts")
  )
    return fail();
  assertNativeTestUrl(c.connectionString, c);
  return c;
}
export function assertNativeTestUrl(
  value: string | undefined,
  c = nativeContext(),
): string {
  if (!value) return fail();
  const u = new URL(value),
    target = new URL(c.connectionString);
  if (
    u.protocol !== "postgres:" ||
    u.hostname !== "127.0.0.1" ||
    u.port !== String(c.port) ||
    u.pathname !== "/" + c.database ||
    u.search ||
    u.hash ||
    u.username !== c.user ||
    u.href !== target.href
  )
    return fail();
  return value;
}
export function nativeContainerId(): string {
  return nativeContext().containerId;
}
export function nativeImageId(): string {
  return nativeContext().imageId;
}
export function assertNativeMailpit(
  value: string | undefined,
  kind: "smtp" | "http",
): string {
  const c = nativeContext(),
    mail = c.mailpit;
  if (
    c.mode !== "smtp" ||
    !mail ||
    !value ||
    value !== (kind === "smtp" ? mail.smtpUrl : mail.httpUrl)
  )
    return fail();
  const url = new URL(value);
  if (
    url.hostname !== "127.0.0.1" ||
    url.protocol !== (kind === "smtp" ? "smtp:" : "http:") ||
    !url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return fail();
  const rows = JSON.parse(
    execFileSync("docker", ["inspect", mail.containerId], {
      encoding: "utf8",
      timeout: 10000,
    }),
  );
  const row = rows[0],
    bindings =
      row?.NetworkSettings?.Ports?.[kind === "smtp" ? "1025/tcp" : "8025/tcp"];
  if (
    rows.length !== 1 ||
    row.Id !== mail.containerId ||
    row.Image !== mail.imageId ||
    row.State?.Running !== true ||
    row.Config?.Labels?.["imbc.native.owner"] !== c.label ||
    row.Config?.Env?.some((s: string) => /^MP_SMTP_RELAY/.test(s)) ||
    !Array.isArray(bindings) ||
    bindings.length !== 1 ||
    bindings[0].HostIp !== "127.0.0.1" ||
    bindings[0].HostPort !== url.port
  )
    return fail();
  return value;
}
export async function verifyNativeCohort(
  pool: pg.Pool,
  reset = false,
): Promise<NativeContext> {
  const c = nativeContext();
  if (reset && (c.mode === "no-reset31" || c.mode === "nfr07-seed" || c.mode === "nfr07-seed-full")) return fail();
  let row: Record<string, any>;
  try {
    const rows = JSON.parse(
      execFileSync("docker", ["inspect", c.containerId], {
        encoding: "utf8",
        timeout: 10000,
      }),
    );
    if (!Array.isArray(rows) || rows.length !== 1) return fail();
    row = rows[0];
    if (c.mode === "nfr07-seed-full" && (row.Config?.Labels?.["imbc.native.nonce"] !== c.nonce ||
      row.HostConfig?.Memory !== 2 * 1024 ** 3 || row.HostConfig?.MemorySwap !== 2 * 1024 ** 3 ||
      row.HostConfig?.NanoCpus !== 2_000_000_000 || row.HostConfig?.PidsLimit !== 256 || !c.fullSeed)) return fail();
    const bindings = row.NetworkSettings?.Ports?.["5432/tcp"];
    if (
      row.Id !== c.containerId ||
      row.Image !== c.imageId ||
      row.State?.Running !== true ||
      row.State?.Restarting !== false ||
      row.State?.StartedAt !== c.startedAt ||
      row.Config?.Labels?.["imbc.native.owner"] !== c.label ||
      !Array.isArray(bindings) ||
      bindings.length !== 1 ||
      bindings[0].HostIp !== "127.0.0.1" ||
      bindings[0].HostPort !== String(c.port)
    )
      return fail();
    const result = await pool.query<{
      db: string;
      user: string;
      version: number;
      nonce: string;
      identifier: string;
    }>(
      `SELECT current_database() db,current_user AS "user",current_setting('server_version_num')::int version,
        shobj_description(oid,'pg_database') nonce,(pg_control_system()).system_identifier::text identifier
       FROM pg_database WHERE datname=current_database()`,
    );
    const fact = result.rows[0];
    const control = execFileSync(
      "docker",
      ["exec", c.containerId, "env", "LC_ALL=C", "pg_controldata"],
      { encoding: "utf8", timeout: 10000 },
    );
    const id = /^Database system identifier:\s*([0-9]+)\s*$/m.exec(
      control,
    )?.[1];
    if (
      !fact ||
      fact.db !== c.database ||
      fact.user !== c.user ||
      fact.version < 180000 ||
      fact.version >= 190000 ||
      fact.nonce !== "imbc-native-run:" + c.nonce ||
      fact.identifier !== id
    )
      return fail();
    return c;
  } catch {
    return fail();
  }
}
/** Executed before native test-module imports, including direct pool/restore call sites. */
export async function verifyNativeEnvironment(): Promise<void> {
  const supplied = [
    process.env.TEST_DATABASE_URL,
    process.env.EONDIRIS_TEST_DATABASE_URL,
  ].filter(Boolean);
  if (!supplied.length) return;
  const c = nativeContext();
  if (supplied.length !== 1) return fail();
  assertNativeTestUrl(supplied[0], c);
  const pool = new pg.Pool({ connectionString: c.connectionString, max: 1 });
  try {
    await verifyNativeCohort(pool);
  } finally {
    await pool.end();
  }
}
