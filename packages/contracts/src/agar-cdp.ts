import { z } from "zod";
import { profileFileSchema } from "./profile-files.js";

/** IMBC-21/23/24; the exact DBML473–488 enum, independent of execution and report presence. */
export const AGAR_CDP_KINDS = ["agar", "cdp"] as const;
export const AGAR_CDP_STATUSES = [
  "requested",
  "shortlisted",
  "visit_done",
  "technical_assessment_done",
  "report_issued",
  "recommendations_in_progress",
  "recommendation_issued",
  "paused",
  "discontinued",
] as const;
export const AGAR_CDP_TIER3_STATUSES = [
  "report_issued",
  "recommendations_in_progress",
  "recommendation_issued",
] as const satisfies readonly (typeof AGAR_CDP_STATUSES)[number][];
export type AgarCdpStatus = (typeof AGAR_CDP_STATUSES)[number];
export const agarCdpStatusSchema = z.enum(AGAR_CDP_STATUSES);
export const agarCdpTimestampSchema = z.iso.datetime({ precision: 6 });
export const agarCdpIdempotencyKeySchema = z.uuid();

/** A status predicate only. Publication additionally requires the exact current verified product graph. */
export function qualifiesProductTier3(status: AgarCdpStatus): boolean {
  return (AGAR_CDP_TIER3_STATUSES as readonly string[]).includes(status);
}

/** DBML numeric(5,2): no float coercion, guessed migration scales, signs or rounding. */
export const agarCdpExecutionPercentSchema = z
  .string()
  .regex(/^(?:[0-9]|[1-9][0-9]|100)(?:\.[0-9]{1,2})?$/, {
    message: "execution_percent_format",
  })
  .refine(
    (value) => {
      const [whole, fractional = ""] = value.split(".");
      return Number(whole) * 100 + Number(fractional.padEnd(2, "0")) <= 10_000;
    },
    { message: "execution_percent_range" },
  )
  .nullable();

const uuid = z.uuid();
const comment = z
  .string()
  .max(10_000)
  .refine((value) => !/[\u0000\uD800-\uDFFF]/u.test(value), {
    message: "text_format",
  })
  .nullable();
const fields = {
  status: agarCdpStatusSchema,
  executionPercent: agarCdpExecutionPercentSchema,
  reportFileId: uuid.nullable(),
  comment,
};

/** New expert work is AGAR. Requested is established only by an actual request, not an SME input flag. */
export const agarCdpExpertCreateSchema = z.strictObject({
  ...fields,
  productLineIdentityId: uuid,
  status: agarCdpStatusSchema.exclude(["requested"]),
});
/** The server preserves kind/product/source/request provenance and checks requested against the saved request. */
export const agarCdpUpdateSchema = z.strictObject({
  ...fields,
  expectedUpdatedAt: agarCdpTimestampSchema,
});

export const agarCdpRecordReadSchema = z
  .strictObject({
    id: uuid,
    profileId: uuid,
    organizationId: uuid,
    productLineIdentityId: uuid,
    kind: z.enum(AGAR_CDP_KINDS),
    status: agarCdpStatusSchema,
    executionPercent: agarCdpExecutionPercentSchema,
    comment,
    reportFileId: uuid.nullable(),
    reportFileVersionId: uuid.nullable(),
    reportFileVersionNumber: z.number().int().positive().nullable(),
    requestedByManufacturer: z.boolean(),
    source: z.enum(["expert", "migration"]),
    recordedBy: uuid.nullable(),
    createdAt: agarCdpTimestampSchema,
    updatedAt: agarCdpTimestampSchema,
    needsReconciliation: z.boolean(),
  })
  .superRefine((record, ctx) => {
    if (record.status === "requested" && !record.requestedByManufacturer)
      ctx.addIssue({
        code: "custom",
        path: ["status"],
        message: "requested_requires_actual_request",
      });
    if (record.source === "expert" && record.recordedBy === null)
      ctx.addIssue({
        code: "custom",
        path: ["recordedBy"],
        message: "expert_author_required",
      });
    const version = record.reportFileVersionId !== null;
    if (
      version !== (record.reportFileVersionNumber !== null) ||
      (version && record.reportFileId === null) ||
      (!version && record.reportFileId !== null && !record.needsReconciliation)
    )
      ctx.addIssue({
        code: "custom",
        path: ["reportFileVersionId"],
        message: "report_version_pin_mismatch",
      });
  });

/** Only saved exact pins in Class C. Report absence is permitted even for tier3-qualifying statuses. */
export const agarCdpRecordViewSchema = agarCdpRecordReadSchema
  .safeExtend({
    report: profileFileSchema.nullable(),
    recordedByName: z.string().nullable(),
  })
  .superRefine((record, ctx) => {
    if (
      record.reportFileId === null
        ? record.report !== null
        : record.report === null ||
          record.report.fileId !== record.reportFileId ||
          record.report.versionId !== record.reportFileVersionId ||
          record.report.versionNumber !== record.reportFileVersionNumber
    )
      ctx.addIssue({
        code: "custom",
        path: ["report"],
        message: "report_metadata_pin_mismatch",
      });
  });

export const agarCdpListQuerySchema = z.strictObject({
  offset: z.coerce.number().int().nonnegative().max(1_000_000).default(0),
  limit: z.coerce.number().int().positive().max(100).default(50),
  productLineIdentityId: uuid.optional(),
});
export const agarCdpHistoryQuerySchema = z.strictObject({
  beforeId: uuid.optional(),
  limit: z.coerce.number().int().positive().max(50).default(25),
});
export const agarCdpListSchema = z.strictObject({
  profileId: uuid,
  organizationId: uuid,
  organizationName: z.string(),
  canEdit: z.boolean(),
  items: z.array(agarCdpRecordViewSchema).max(100),
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  limit: z.number().int().positive().max(100),
});
const agarCdpOriginKeys = [
  "id",
  "profileId",
  "organizationId",
  "productLineIdentityId",
  "kind",
  "source",
  "recordedBy",
  "createdAt",
] as const;
export const agarCdpHistoryEntrySchema = z
  .strictObject({
    id: uuid,
    at: agarCdpTimestampSchema,
    action: z.enum(["agar_cdp.created", "agar_cdp.updated", "agar_cdp.migrated"]),
    actorId: uuid,
    actorName: z.string().nullable(),
    before: agarCdpRecordViewSchema.nullable(),
    after: agarCdpRecordViewSchema,
  })
  .superRefine((entry, ctx) => {
    if ((entry.action !== "agar_cdp.updated") !== (entry.before === null))
      ctx.addIssue({
        code: "custom",
        path: ["before"],
        message: "history_action_before_mismatch",
      });
    if (entry.before !== null) {
      for (const key of agarCdpOriginKeys) {
        if (entry.before[key] !== entry.after[key])
          ctx.addIssue({
            code: "custom",
            path: ["after", key],
            message: "history_origin_mismatch",
          });
      }
    }
    // A trusted Stage9 request can later establish provenance; do not invent a permanently immutable request boolean.
  });
export const agarCdpHistorySchema = z
  .strictObject({
    items: z.array(agarCdpHistoryEntrySchema).max(50),
    nextCursor: uuid.nullable(),
  })
  .superRefine((history, ctx) => {
    const first = history.items[0]?.after;
    if (first === undefined) return;
    for (const [index, entry] of history.items.entries()) {
      for (const key of agarCdpOriginKeys) {
        if (entry.after[key] !== first[key])
          ctx.addIssue({
            code: "custom",
            path: ["items", index, "after", key],
            message: "history_record_scope_mismatch",
          });
      }
    }
  });

/** IMBC-22: own manufacturer status only; no Class C report, percentage, comment or history. */
export const ownAgarCdpStatusSchema = z.strictObject({
  id: uuid,
  productLineIdentityId: uuid,
  kind: z.enum(AGAR_CDP_KINDS),
  status: agarCdpStatusSchema,
});
export const ownAgarCdpStatusListSchema = z.strictObject({
  profileId: uuid,
  items: z.array(ownAgarCdpStatusSchema).max(100),
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  limit: z.number().int().positive().max(100),
});
/** Exact verified product names make operator tier3 membership readable; no Class C record fields. */
export const catalogTier3ProductSchema = z.strictObject({
  productLineIdentityId: uuid,
  nameEn: z.string().nullable(),
  nameRu: z.string().nullable(),
});
/** The company can have more than one response page of products. Observers omit this field altogether. */
export const catalogTier3ProductsSchema = z
  .array(catalogTier3ProductSchema)
  .refine(
    (values) =>
      new Set(values.map((value) => value.productLineIdentityId.toLowerCase()))
        .size === values.length,
    { message: "product_duplicate" },
  );

export type AgarCdpExpertCreate = z.infer<typeof agarCdpExpertCreateSchema>;
export type AgarCdpUpdate = z.infer<typeof agarCdpUpdateSchema>;
export type AgarCdpRecordRead = z.infer<typeof agarCdpRecordReadSchema>;
export type AgarCdpRecordView = z.infer<typeof agarCdpRecordViewSchema>;
export type OwnAgarCdpStatus = z.infer<typeof ownAgarCdpStatusSchema>;
