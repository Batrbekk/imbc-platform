import { z } from "zod";
import { SECTION_KINDS } from "./profile-sections.js";

const id = z.uuid().transform((v) => v.toLowerCase());
const utc6 = z.iso.datetime({ precision: 6, offset: false });
const text = (max: number) =>
  z
    .string()
    .transform((v) => v.trim())
    .refine((v) => !/[\u0000\uD800-\uDFFF]/u.test(v), "Invalid text")
    .refine(
      (v) => [...v].length > 0 && [...v].length <= max,
      "Required text exceeds limit",
    );
export const REQUEST_STATUSES = ["open", "closed"] as const;
export const requestStatusSchema = z.enum(REQUEST_STATUSES);
export const imbcRequestCreateSchema = z.strictObject({
  subject: text(256),
  message: text(20_000),
  profileId: id.nullable(),
});
export const imbcRequestAnswerSchema = z.strictObject({
  reply: text(20_000).nullable(),
  expectedUpdatedAt: utc6,
});
export const operatorRequestCreateSchema = z
  .strictObject({
    sectionKind: z.enum(SECTION_KINDS).nullable(),
    freeText: text(20_000).nullable(),
  })
  .refine(
    (v) => v.sectionKind !== null || v.freeText !== null,
    "A section or text is required",
  );
export const operatorRequestReplySchema = z.strictObject({
  reply: text(20_000),
  expectedUpdatedAt: utc6,
});
export const requestIdempotencySchema = id;
export const requestListQuerySchema = z.strictObject({
  status: requestStatusSchema.optional(),
  capabilityProfileId: id.optional(),
  offset: z.coerce.number().int().min(0).max(2_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
const profile = z.strictObject({ id, organizationName: z.string() });
const common = {
  id,
  status: requestStatusSchema,
  reply: z.string().nullable(),
  repliedAt: utc6.nullable(),
  createdAt: utc6,
  updatedAt: utc6,
};
/** Class D: exact requesting user, not every account of the operator organization. */
export const imbcRequestOwnSchema = z
  .strictObject({
    ...common,
    senderUserId: id,
    operatorOrganizationId: id,
    profile: profile.nullable(),
    subject: z.string(),
    message: z.string(),
  })
  .superRefine((v, c) => {
    if (v.status === "open" && (v.reply !== null || v.repliedAt !== null))
      c.addIssue({ code: "custom", message: "Open request has a reply" });
    if ((v.reply === null) !== (v.repliedAt === null))
      c.addIssue({ code: "custom", message: "Reply timestamp mismatch" });
  });
export const imbcRequestStaffSchema = z.strictObject({
  ...common,
  senderUserId: id,
  operatorOrganizationId: id,
  operatorOrganizationName: z.string(),
  senderName: z.string().nullable(),
  profile: profile.nullable(),
  subject: z.string(),
  message: z.string(),
  repliedByName: z.string().nullable(),
});
/** No operator identity, sender, operation or audit fields on the manufacturer DTO. */
export const operatorRequestManufacturerSchema = z
  .strictObject({
    ...common,
    profileId: id,
    organizationName: z.string(),
    sectionKind: z.enum(SECTION_KINDS).nullable(),
    freeText: z.string().nullable(),
  })
  .superRefine((v, c) => {
    if (v.sectionKind === null && v.freeText === null)
      c.addIssue({ code: "custom", message: "Missing ask" });
    if (v.status === "open" && (v.reply !== null || v.repliedAt !== null))
      c.addIssue({ code: "custom", message: "Open request has a reply" });
    if (v.status === "closed" && (v.reply === null || v.repliedAt === null))
      c.addIssue({
        code: "custom",
        message: "Closed request requires the one reply",
      });
  });
export const operatorRequestOwnSchema = z.strictObject({
  ...common,
  profileId: id,
  organizationName: z.string(),
  sectionKind: z.enum(SECTION_KINDS).nullable(),
  freeText: z.string().nullable(),
  senderUserId: id,
  operatorOrganizationId: id,
});
export const operatorRequestStaffSchema = z.strictObject({
  ...common,
  profileId: id,
  organizationName: z.string(),
  sectionKind: z.enum(SECTION_KINDS).nullable(),
  freeText: z.string().nullable(),
  senderUserId: id,
  operatorOrganizationId: id,
  operatorOrganizationName: z.string(),
  senderName: z.string().nullable(),
});
const page = <T extends z.ZodType>(item: T) =>
  z.strictObject({
    items: z.array(item).max(100),
    total: z.number().int().min(0),
    offset: z.number().int().min(0),
    limit: z.number().int().min(1).max(100),
  });
export const imbcRequestOwnListSchema = page(imbcRequestOwnSchema);
export const imbcRequestStaffListSchema = page(imbcRequestStaffSchema);
export const operatorRequestOwnListSchema = page(operatorRequestOwnSchema);
export const operatorRequestManufacturerListSchema = page(
  operatorRequestManufacturerSchema,
);
export const operatorRequestStaffListSchema = page(operatorRequestStaffSchema);
export const OPERATOR_REQUEST_ERROR_CODES = [
  "conflict",
  "forbidden",
  "not_found",
  "validation",
  "busy",
  "internal",
] as const;
export type ImbcRequestCreate = z.infer<typeof imbcRequestCreateSchema>;
export type ImbcRequestAnswer = z.infer<typeof imbcRequestAnswerSchema>;
export type OperatorRequestCreate = z.infer<typeof operatorRequestCreateSchema>;
export type OperatorRequestReply = z.infer<typeof operatorRequestReplySchema>;
export type ImbcRequestOwn = z.infer<typeof imbcRequestOwnSchema>;
export type ImbcRequestStaff = z.infer<typeof imbcRequestStaffSchema>;
export type OperatorRequestManufacturer = z.infer<
  typeof operatorRequestManufacturerSchema
>;
export type OperatorRequestOwn = z.infer<typeof operatorRequestOwnSchema>;
export type OperatorRequestStaff = z.infer<typeof operatorRequestStaffSchema>;
export type RequestListQuery = z.infer<typeof requestListQuerySchema>;

export const requestReconciliationQuerySchema = requestListQuerySchema.omit({
  status: true,
  capabilityProfileId: true,
});
export const requestReconciliationSchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        sourceTable: z.enum(["imbc_requests", "operator_requests"]),
        sourceId: id,
        sourceHash: z.string().regex(/^[0-9a-f]{64}$/),
        sourceRevision: z.string().regex(/^[0-9a-f]{40}$/),
        issueCodes: z.array(z.string()),
        imbcRequestId: id.nullable(),
        operatorRequestId: id.nullable(),
        original: z.record(z.string(), z.unknown()),
      }),
    )
    .max(100),
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  limit: z.number().int().min(1).max(100),
});
export type RequestReconciliation = z.infer<typeof requestReconciliationSchema>;

/** Ephemeral current GET evidence; never part of stored POST/replay receipts. */
export const requestCapabilitiesSchema = z.strictObject({
  canSend: z.boolean(), canReply: z.boolean(), canAnswer: z.boolean(), canReplay: z.boolean(),
});
export type RequestCapabilities = z.infer<typeof requestCapabilitiesSchema>;
export const imbcRequestOwnGetSchema=z.strictObject({record:imbcRequestOwnSchema,capabilities:requestCapabilitiesSchema});
export const imbcRequestStaffGetSchema=z.strictObject({record:imbcRequestStaffSchema,capabilities:requestCapabilitiesSchema});
export const operatorRequestOwnGetSchema=z.strictObject({record:operatorRequestOwnSchema,capabilities:requestCapabilitiesSchema});
export const operatorRequestStaffGetSchema=z.strictObject({record:operatorRequestStaffSchema,capabilities:requestCapabilitiesSchema});
export const operatorRequestManufacturerGetSchema=z.strictObject({record:operatorRequestManufacturerSchema,capabilities:requestCapabilitiesSchema});
export const imbcRequestOwnGetListSchema=imbcRequestOwnListSchema.extend({capabilities:requestCapabilitiesSchema});
export const imbcRequestStaffGetListSchema=imbcRequestStaffListSchema.extend({capabilities:requestCapabilitiesSchema});
export const operatorRequestOwnGetListSchema=operatorRequestOwnListSchema.extend({capabilities:requestCapabilitiesSchema});
export const operatorRequestStaffGetListSchema=operatorRequestStaffListSchema.extend({capabilities:requestCapabilitiesSchema});
export const operatorRequestManufacturerGetListSchema=operatorRequestManufacturerListSchema.extend({capabilities:requestCapabilitiesSchema});
