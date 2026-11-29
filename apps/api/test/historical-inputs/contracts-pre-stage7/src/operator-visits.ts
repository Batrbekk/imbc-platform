import { z } from "zod";
import { profileFileSchema } from "./profile-files.js";

const uuid = z.uuid();
const day = z.iso.date();
const clock = z.iso.datetime({ precision: 6, offset: false });
export const OPERATOR_VISIT_DECISIONS = [
  "waiting",
  "validated",
  "rejected",
] as const;
export const operatorVisitCreateSchema = z.strictObject({
  visitedOn: day,
  fileId: uuid.nullable(),
});
export const operatorVisitDecisionSchema = z
  .strictObject({
    decision: z.enum(["validated", "rejected"]),
    expectedDecision: z.enum(OPERATOR_VISIT_DECISIONS),
    expectedDecidedAt: clock.nullable(),
  })
  .superRefine((value, ctx) => {
    if (
      (value.expectedDecision === "waiting") !==
      (value.expectedDecidedAt === null)
    )
      ctx.addIssue({
        code: "custom",
        path: ["expectedDecidedAt"],
        message: "decision_cursor_mismatch",
      });
  });
export const operatorVisitQuerySchema = z.strictObject({
  offset: z.coerce.number().int().min(0).max(2_147_483_647).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export const operatorVisitHistoryQuerySchema = z.strictObject({
  beforeId: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
const fields = {
  id: uuid,
  profileId: uuid,
  operatorOrganizationId: uuid,
  visitedOn: day,
  file: profileFileSchema.nullable(),
  recordedBy: uuid,
  recordedByName: z.string().nullable(),
  recordedAt: clock,
};
/** Class D operator read deliberately has no decision or decider fields. */
export const operatorVisitReadSchema = z.strictObject(fields);
export const operatorVisitReviewReadSchema = z
  .strictObject({
    ...fields,
    operatorOrganizationName: z.string(),
    decision: z.enum(OPERATOR_VISIT_DECISIONS),
    decidedBy: uuid.nullable(),
    decidedByName: z.string().nullable(),
    decidedAt: clock.nullable(),
  })
  .superRefine((value, ctx) => {
    const waiting = value.decision === "waiting";
    if (
      waiting !== (value.decidedBy === null && value.decidedAt === null) ||
      (!waiting && (value.decidedBy === null || value.decidedAt === null))
    )
      ctx.addIssue({ code: "custom", message: "decision_provenance_mismatch" });
  });
const collection = {
  profileId: uuid,
  organizationName: z.string(),
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  limit: z.number().int().min(1).max(100),
};
export const operatorVisitsReadSchema = z.strictObject({
  ...collection,
  items: z.array(operatorVisitReadSchema).max(100),
});
export const operatorVisitReviewsReadSchema = z.strictObject({
  ...collection,
  canDecide: z.boolean(),
  items: z.array(operatorVisitReviewReadSchema).max(100),
});
export const operatorVisitHistorySchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        id: uuid,
        action: z.enum(["operator_visit.created", "operator_visit.decided"]),
        at: clock,
        actorName: z.string().nullable(),
        before: operatorVisitReviewReadSchema.nullable(),
        after: operatorVisitReviewReadSchema,
      }),
    )
    .max(100),
  nextCursor: uuid.nullable(),
});
export const OPERATOR_VISIT_ERROR_CODES = [
  "forbidden",
  "not_found",
  "conflict",
  "validation",
  "validation_failed",
  "file_content_unavailable",
  "file_content_corrupt",
  "storage_unavailable",
  "file_too_large",
  "file_type_not_allowed",
  "file_type_mismatch",
  "file_structure_unsupported",
  "file_empty",
  "busy",
  "internal",
] as const;
export type OperatorVisitRead = z.infer<typeof operatorVisitReadSchema>;
export type OperatorVisitReviewRead = z.infer<
  typeof operatorVisitReviewReadSchema
>;
export type OperatorVisitsRead = z.infer<typeof operatorVisitsReadSchema>;
export type OperatorVisitReviewsRead = z.infer<
  typeof operatorVisitReviewsReadSchema
>;
export type OperatorVisitHistory = z.infer<typeof operatorVisitHistorySchema>;

export type OperatorVisitDecision = z.infer<typeof operatorVisitDecisionSchema>;
