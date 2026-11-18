import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { nativeContext } from "./native-cohort.js";
const registry = {
  "file33.dump": [
    "beabaa194f41e95fe4ba77246a17ae2fc6a4a887dd0cdd8ce66ca5e723582171",
    694593,
  ],
  "file33-proof.json": [
    "7c85b4daf9c923ca001a483a011b5cb5b85c6ee5b291a1bd321345acde344645",
    29949,
  ],
  "legacy31-proof-original.json": [
    "b5b47c13be37aeeb62f47f9e767a0c32fbe8b51318f6df782fd0d5ced65fc309",
    15456,
  ],
} as const;
export type HistoricalFileId = keyof typeof registry;
export function readHistoricalFile(id: HistoricalFileId): Buffer {
  // Called only inside an already verified native hook; no import-time external I/O.
  nativeContext();
  const pin = registry[id];
  if (!pin) throw new Error("Unknown immutable historical fixture");
  const path = fileURLToPath(
    new URL("../fixtures/file-cutover-2026-11-16/" + id, import.meta.url),
  );
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size !== pin[1])
    throw new Error("Historical fixture unavailable");
  const bytes = readFileSync(path);
  if (createHash("sha256").update(bytes).digest("hex") !== pin[0])
    throw new Error("Historical fixture provenance mismatch");
  return bytes;
}
const count = z.number().int().nonnegative(),
  id = z.uuid(),
  facts = z.record(
    z.string(),
    z.strictObject({ n: count, hash: z.string().regex(/^[a-f0-9]{32}$/) }),
  );
const pins = z.strictObject({ id, file_object_id: id, file_version_id: id });
const scope = z.strictObject({
  organization_id: id,
  profile_id: id,
  tier: z.literal("tier_2"),
});
const notice = z.strictObject({
  profile_id: id,
  organization_id: id,
  generation: z.literal("1"),
  site_surveyed: z.literal(true),
});
export const legacySeedProofSchema = z
  .strictObject({
    jobPartitions: z.array(
      z.strictObject({
        id,
        partition: z.string().regex(/^pgboss_auth_test\.[a-z0-9_]+$/),
      }),
    ),
    runtime: z.string().min(1),
    before: facts,
    card: scope,
    notice,
    pins,
    drained: z.literal(true),
    nonempty: count,
    rows: count,
  })
  .superRefine((value, ctx) => {
    if (
      value.card.profile_id !== value.notice.profile_id ||
      value.card.organization_id !== value.notice.organization_id
    )
      ctx.addIssue({
        code: "custom",
        message: "Legacy scope/persisted publication mismatch",
      });
    if (value.before["public.policy_rule"]?.n !== 76)
      ctx.addIssue({
        code: "custom",
        message: "Original legacy policy76 required",
      });
  });
const file33ProofSchema = z
  .strictObject({
    bounded: z.string().min(1),
    before: facts,
    after: facts,
    nonempty: count,
    rows: count,
    retirement: z.strictObject({ archived: count, retired: count }),
    results: z.strictObject({
      verified: count,
      missing: count,
      checksum_mismatch: count,
      size_mismatch: count,
      type_unavailable: count,
      storage_unavailable: count,
    }),
    requiredRootReconciliation: z.strictObject({
      scope,
      expectedPersisted: notice,
      pins,
      effectiveSiteSurveyed: z.literal(false),
      expectedStoredTier: z.literal("tier_1"),
      mustRefreshBeforeServing: z.literal(true),
    }),
  })
  .superRefine((value, ctx) => {
    const r = value.requiredRootReconciliation;
    if (
      r.scope.profile_id !== r.expectedPersisted.profile_id ||
      r.scope.organization_id !== r.expectedPersisted.organization_id
    )
      ctx.addIssue({
        code: "custom",
        message: "Historical report/publication scope mismatch",
      });
    if (JSON.stringify(value.before) !== JSON.stringify(value.after))
      ctx.addIssue({
        code: "custom",
        message: "Original file33 archival proof changed",
      });
  });
export function readHistoricalFile33Proof() {
  return file33ProofSchema.parse(
    JSON.parse(readHistoricalFile("file33-proof.json").toString("utf8")),
  );
}
