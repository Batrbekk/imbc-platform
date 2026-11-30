import { z } from 'zod';

const id = z.uuid();
const at = z.iso.datetime({ offset: true });
const count = z.int().nonnegative();
const revision = z.string().regex(/^(0|[1-9]\d{0,18})$/);
export const smeTaskKindSchema = z.enum([
  'initial_profile',
  'profile_changes',
  'site_inspection',
  'agar_assessment',
  'due_diligence',
]);
export const smeTaskTabSchema = z.enum(['all', 'mine', 'free', 'in_progress', 'done']);
export const smeTaskPersonSchema = z.strictObject({ id, name: z.string().nullable() });
export const smeTaskItemSchema = z.strictObject({
  id,
  kind: smeTaskKindSchema,
  profileId: id,
  company: z.string(),
  bin: z.string().nullable(),
  createdAt: at,
  owner: smeTaskPersonSchema.nullable(),
  status: z.enum(['free', 'in_progress', 'completed', 'returned', 'cancelled']),
  revision,
  threadId: id.nullable(),
  productId: id.nullable(),
  closedAt: at.nullable(),
  /**
   * Третья строка задачи в очереди прототипа (`summary`): число разделов с правками, адрес площадки обследования,
   * продукция AGAR. Только данные профиля, которые роль и так читает; нет данных — `null`.
   */
  summary: z
    .strictObject({
      changedSections: count.nullable(),
      site: z.string().nullable(),
      product: z.strictObject({ nameRu: z.string().nullable(), nameEn: z.string().nullable() }).nullable(),
    })
    .optional(),
});
export const smeTaskListQuerySchema = z.strictObject({
  tab: smeTaskTabSchema.default('all'),
  q: z.string().trim().max(160).optional(),
  kind: smeTaskKindSchema.optional(),
  owner: z.union([id, z.literal('free')]).optional(),
  sort: z.enum(['newest', 'oldest', 'company']).default('newest'),
  offset: z.coerce.number().int().min(0).max(10_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export const smeTaskPageSchema = z.strictObject({
  items: z.array(smeTaskItemSchema),
  total: count,
  offset: count,
  limit: z.int().min(1),
  tabs: z.strictObject({ all: count, mine: count, free: count, in_progress: count.optional(), done: count }),
  owners: z.array(smeTaskPersonSchema),
  assignees: z.array(smeTaskPersonSchema.extend({ open: count })).optional(),
});
export const smeTaskActionSchema = z.strictObject({ expectedRevision: revision });
/** REV-01: комментарий руководителя при назначении необязателен (HANDOFF 28.11, DBML: поле допускает пустое значение). */
export const smeAssignTaskSchema = smeTaskActionSchema.extend({
  expertId: id,
  comment: z.string().trim().max(2000).nullable().optional(),
});
export const smeTaskSurveyResultSchema = smeTaskActionSchema.extend({ resultId: id });
export const smeTaskDetailSchema = z.strictObject({
  task: smeTaskItemSchema,
  history: z.array(
    z.strictObject({
      revision,
      at,
      action: z.enum(['claim', 'assign', 'release', 'complete']),
      actor: smeTaskPersonSchema.nullable(),
      owner: smeTaskPersonSchema.nullable(),
      previousOwner: smeTaskPersonSchema.nullable(),
      comment: z.string().nullable(),
    }),
  ),
  surveyResults: z.array(z.strictObject({ id, visitOn: z.iso.date(), result: z.enum(['yes', 'no']) })),
});
export const smeOverviewSchema = z.strictObject({
  free: count,
  mine: count,
  pendingDiligence: count,
  unanswered: count,
  upcoming: z.array(smeTaskItemSchema).max(4),
  recent: z
    .array(
      z.strictObject({
        id,
        threadId: id,
        company: z.string().nullable(),
        subject: z.string(),
        date: at,
        kind: z.enum(['inquiry', 'due_diligence']),
      }),
    )
    .max(4),
  agar: z.strictObject({
    year: z.int(),
    total: count,
    rosterLoaded: z.boolean(),
    counts: z.strictObject({
      under_assessment: count,
      recommendations_issued: count,
      in_implementation: count,
      ceased: count,
    }),
  }),
});
export type SmeTaskKind = z.infer<typeof smeTaskKindSchema>;
export type SmeTaskItem = z.infer<typeof smeTaskItemSchema>;
export type SmeTaskTab = z.infer<typeof smeTaskTabSchema>;
export type SmeTaskPage = z.infer<typeof smeTaskPageSchema>;
export type SmeTaskListQuery = z.infer<typeof smeTaskListQuerySchema>;
export type SmeTaskDetail = z.infer<typeof smeTaskDetailSchema>;
export type SmeOverview = z.infer<typeof smeOverviewSchema>;
