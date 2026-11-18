import { createHash } from "node:crypto";
import {
  lstatSync,
  readFileSync,
  realpathSync,
  writeFileSync,
  appendFileSync,
} from "node:fs";
import { join } from "node:path";
import { nativeContext } from "./native-cohort.js";
export function nativeArtifactPath(name: string): string {
  if (!/^[a-z0-9][a-z0-9._-]{0,100}$/.test(name))
    throw new Error("Invalid native artifact name");
  const root = nativeContext().artifactsRoot,
    stat = lstatSync(root);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    realpathSync(root) !== root ||
    (stat.mode & 0o077) !== 0
  )
    throw new Error("Private native artifact directory required");
  return join(root, name);
}
export function writeNativeArtifact(name: string, content: string): void {
  // One immutable per-run receipt. A second write is an error, never owner-output overwrite.
  writeFileSync(nativeArtifactPath(name), content, { flag: "wx", mode: 0o600 });
}
export function registerNativeOwnedContainer(id: string): void {
  if (!/^[a-f0-9]{64}$/.test(id))
    throw new Error("Captured native container ID required");
  appendFileSync(
    nativeArtifactPath("owned-process-containers.jsonl"),
    JSON.stringify({ id }) + "\n",
    { mode: 0o600 },
  );
}
export function readNativeSeedProof(): unknown {
  const seed = nativeContext().legacySeed;
  if (
    !seed ||
    seed.path !== nativeArtifactPath("legacy31-seed-proof.json") ||
    lstatSync(seed.path).isSymbolicLink()
  )
    throw new Error("Verified paired legacy31 seed receipt required");
  const bytes = readFileSync(seed.path);
  if (createHash("sha256").update(bytes).digest("hex") !== seed.sha256)
    throw new Error("Paired seed receipt hash mismatch");
  return JSON.parse(bytes.toString("utf8"));
}
