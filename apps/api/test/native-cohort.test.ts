import { createHash } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  chmodSync,
  rmSync,
  symlinkSync,
  realpathSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertNativeTestUrl,
  nativeContext,
  verifyNativeCohort,
  type NativeContext,
} from "./support/native-cohort.js";
import {
  nativeArtifactPath,
  writeNativeArtifact,
} from "./support/native-artifacts.js";
const prior = {
  path: process.env.IMBC_NATIVE_CONTEXT,
  hash: process.env.IMBC_NATIVE_CONTEXT_SHA256,
};
let root: string | undefined;
function fixture() {
  root = realpathSync(mkdtempSync(join(tmpdir(), "imbc-native-context-unit-")));
  chmodSync(root, 0o700);
  mkdirSync(join(root, "private"), { mode: 0o700 });
  mkdirSync(join(root, "artifacts"), { mode: 0o700 });
  const c: NativeContext = {
    version: 1,
    nonce: "a".repeat(64),
    mode: "no-reset31",
    repositoryRoot: realpathSync(
      fileURLToPath(new URL("../../../", import.meta.url)),
    ),
    containerId: "b".repeat(64),
    imageId: "sha256:" + "c".repeat(64),
    startedAt: "synthetic-start",
    label: "imbc-native-abc",
    database: "imbc_auth_test",
    user: "synthetic",
    connectionString:
      "postgres://synthetic:private@127.0.0.1:55501/imbc_auth_test",
    port: 55501,
    artifactsRoot: join(root, "artifacts"),
  };
  const path = join(root, "private/context.json");
  writeFileSync(path, JSON.stringify(c), { mode: 0o600 });
  process.env.IMBC_NATIVE_CONTEXT = path;
  process.env.IMBC_NATIVE_CONTEXT_SHA256 = createHash("sha256")
    .update(JSON.stringify(c))
    .digest("hex");
  return { c, path };
}
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
  for (const [k, v] of [
    ["IMBC_NATIVE_CONTEXT", prior.path],
    ["IMBC_NATIVE_CONTEXT_SHA256", prior.hash],
  ] as const)
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
});
describe("native context prevents destructive authorization from a mere URL", () => {
  it("rejects an unbound URL before a reset query", async () => {
    delete process.env.IMBC_NATIVE_CONTEXT;
    delete process.env.IMBC_NATIVE_CONTEXT_SHA256;
    const query = vi.fn();
    await expect(
      verifyNativeCohort({ query } as never, true),
    ).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });
  it("rejects reset in no-reset31 before any SQL or Docker observation", async () => {
    fixture();
    const query = vi.fn();
    await expect(
      verifyNativeCohort({ query } as never, true),
    ).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });
  it("accepts only the exact private loopback identity, never a remote or reused port", () => {
    const { c } = fixture();
    expect(assertNativeTestUrl(c.connectionString)).toBe(c.connectionString);
    for (const url of [
      c.connectionString.replace("127.0.0.1", "example.local"),
      c.connectionString.replace("55501", "55502"),
      c.connectionString + "?host=example.local",
      c.connectionString.replace("imbc_auth_test", "postgres"),
    ])
      expect(() => assertNativeTestUrl(url)).toThrow();
  });
  it("rejects changed context bytes and symlink context", () => {
    const { path } = fixture();
    writeFileSync(path, "{}");
    expect(() => nativeContext()).toThrow();
    const link = join(root!, "link.json");
    symlinkSync(path, link);
    process.env.IMBC_NATIVE_CONTEXT = link;
    expect(() => nativeContext()).toThrow();
  });
  it("refuses artifact overwrite and directory traversal", () => {
    fixture();
    writeNativeArtifact("receipt.json", "original");
    expect(() => writeNativeArtifact("receipt.json", "new")).toThrow();
    expect(() => nativeArtifactPath("../old-owner.json")).toThrow();
  });
});
