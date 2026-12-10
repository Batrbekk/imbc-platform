import { z } from 'zod';
import { portalInquiryAttachmentSchema } from './portal-inquiries.js';
export const workKindSchema = z.enum(['cooperation', 'visit', 'note']);
// Clients with the original strict v1 decoder keep receiving the boolean-only representation.
export const engagementFormatHeader = 'x-imbc-engagement-stages';
export const engagementStages = ['none', 'avl', 'trial_orders', 'contract'] as const;
export const engagementStageSchema = z.enum(engagementStages);
const recordedStage = z.enum([...engagementStages, 'legacy_engaged']);
export type EngagementStage = z.infer<typeof engagementStageSchema>;
export type RecordedStage = z.infer<typeof recordedStage>;
export function recordedEngagement(stage: EngagementStage | null | undefined, value: boolean | null): RecordedStage {
  return stage ?? (value ? 'legacy_engaged' : 'none');
}
const fileIds = z
  .array(z.uuid())
  .max(12)
  .refine((ids) => new Set(ids).size === ids.length)
  .default([]);
const common = { text: z.string().trim().max(1000).default(''), attachmentIds: fileIds };
const kinds = [
  z.strictObject({ ...common, kind: z.literal('cooperation'), cooperation: z.union([engagementStageSchema, z.boolean()]) }),
  z.strictObject({ ...common, kind: z.literal('visit'), date: z.iso.date() }),
  z.strictObject({ ...common, kind: z.literal('note'), text: z.string().trim().min(1).max(2000) }),
] as const;
export const workCreateSchema = z.discriminatedUnion('kind', kinds);
export const workVersionSchema = z.strictObject({ expectedVersion: z.int().positive() });
// P1-06 (аудит 02.12.2026): автор изменяет и удаляет свою запись любого вида, в том числе заметку, как в
// прототипе 28.11 (delta v1.4, OP-03; вместо OPR-23 «заметки не редактируются»). Чужую запись сервер не меняет.
export const workUpdateSchema = z.discriminatedUnion('kind', [
  kinds[0].extend(workVersionSchema.shape),
  kinds[1].extend(workVersionSchema.shape),
  kinds[2].extend(workVersionSchema.shape),
]);
export const workFileSchema = portalInquiryAttachmentSchema;
export const workRowSchema = z.strictObject({
  id: z.uuid(),
  kind: workKindSchema,
  authorName: z.string().nullable(),
  own: z.boolean(),
  date: z.iso.date(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }).nullable(),
  version: z.int().positive(),
  cooperation: z.boolean().nullable(),
  engagementStage: engagementStageSchema.nullable().optional(),
  text: z.string(),
  attachments: z.array(workFileSchema),
});
export const workListSchema = z.strictObject({
  cooperation: z.boolean().nullable(),
  engagementStage: engagementStageSchema.nullable().optional(),
  peerMarks: z.array(z.strictObject({
    operator: z.enum(['TCO', 'KPO', 'NCOC']),
    stage: recordedStage,
  })).max(2).optional(),
  legacyPending: z.boolean(),
  review: z
    .strictObject({
      requested: z.boolean(),
      confirmed: z.boolean().nullable(),
      decision: z.enum(['waiting', 'validated', 'rejected']),
    })
    .nullable(),
  counts: z.strictObject({
    cooperation: z.int().nonnegative(),
    visit: z.int().nonnegative(),
    note: z.int().nonnegative(),
  }),
  items: z.array(workRowSchema),
});
export const workDeletedSchema = z.strictObject({ id: z.uuid(), deleted: z.literal(true) });
export type WorkRow = z.infer<typeof workRowSchema>;
export type WorkList = z.infer<typeof workListSchema>;
export type WorkKind = z.infer<typeof workKindSchema>;
export type WorkCreate = z.infer<typeof workCreateSchema>;
export type WorkFile = z.infer<typeof workFileSchema>;

/** Read-only IMBC view. Note attachments and operator cooperation comments stay out of this projection. */
export const staffWorkKindSchema = z.enum(['note', 'visit']);
export const staffWorkPageSize = 50;
export const staffWorkQuerySchema = z.strictObject({
  kind: staffWorkKindSchema,
  offset: z.coerce.number().int().min(0).max(1000000).default(0),
});
export const staffWorkPageSchema = z.strictObject({
  items: z.array(z.strictObject({
    id: z.uuid(),
    kind: staffWorkKindSchema,
    authorName: z.string().nullable(),
    organizationName: z.string(),
    date: z.iso.date(),
    text: z.string(),
    attachments: z.array(workFileSchema),
    /**
     * A visit moved from the earlier page (migration 0107, owner's decision 30.11.2026) keeps the IMBC decision it had
     * there (IMBC-04: visible to IMBC only). New visits are saved without a decision (delta v1.4, OPR-21).
     */
    legacyDecision: z.enum(['waiting', 'validated', 'rejected']).optional(),
  })),
  hasMore: z.boolean(),
});
/**
 * «Взаимодействия» of the IMBC director (roles-matrix 28.11: «читает сводные показатели»): numbers of operator visits and
 * notes on a profile across the earlier pages and the operator's new «Работа с компанией» section. Counts only, no content.
 * `visits` is `null` for a reader without the IMBC visit review (IMBC-04).
 */
export const staffWorkSummarySchema = z.strictObject({
  visits: z.int().nonnegative().nullable(),
  notes: z.int().nonnegative(),
});
export type StaffWorkSummary = z.infer<typeof staffWorkSummarySchema>;
