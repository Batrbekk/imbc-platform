import { z } from 'zod';
import { SECTION_KINDS } from './profile-sections.js';

// OP-05 / OPR-25–30: all row, detail, counter and file projections are specific to the viewer.
const uuid = z.uuid().transform((v) => v.toLowerCase());
const instant = z.iso.datetime({ offset: true });
const count = z.int().nonnegative();
const version = z.int().positive();
const bounded = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .refine((s) => [...s].length <= max && !/[\u0000\uD800-\uDFFF]/u.test(s), 'Invalid text');
const party = z.enum(['imbc', 'operator', 'manufacturer']);
const sender = z.enum(['expert', 'operator', 'manufacturer']);
const status = z.enum(['open', 'received_reply', 'closed_without_reply']);
const direction = z.enum(['incoming', 'outgoing', 'direct']);
const fileIds = z
  .array(uuid)
  .max(12)
  .refine((ids) => new Set(ids).size === ids.length, 'Duplicate file')
  .default([]);
const selected = <T extends z.ZodType<string>>(item: T) =>
  z
    .union([item, z.array(item).max(50)])
    .transform((value) => (Array.isArray(value) ? [...new Set(value)] : [value]))
    .optional()
    .default([]);
export const portalInquiryListQuerySchema = z
  .strictObject({
    direction: z.enum(['all', 'incoming', 'outgoing', 'direct']).default('all'),
    q: z.string().trim().max(256).optional(),
    counterparty: selected(party),
    status: selected(status),
    author: selected(bounded(256)),
    /** SME-07 «Тип / Контрагент»: a direct dialogue matches operators and manufacturers; DD requests are their own type. */
    type: selected(z.enum(['operators', 'manufacturers', 'diligence'])),
    anonymous: z.union([z.boolean(), z.enum(['true', 'false']).transform((s) => s === 'true')]).default(false),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    sort: z.enum(['id', 'recipient', 'author', 'date', 'status', 'subject']).default('date'),
    order: z.enum(['asc', 'desc']).default('desc'),
    offset: z.coerce.number().int().min(0).max(2_000_000).default(0),
    limit: z.coerce.number().int().min(1).max(100).default(10),
  })
  .refine((x) => !x.from || !x.to || x.from <= x.to, 'Invalid date interval');
export const portalInquiryCreateSchema = z
  .strictObject({
    counterparty: party,
    profileId: uuid.nullish(),
    operatorOrganizationId: uuid.nullish(),
    sectionKind: z.enum(SECTION_KINDS).nullish(),
    subject: bounded(256),
    body: bounded(20_000),
    anonymous: z.boolean().default(false),
    attachmentIds: fileIds,
  })
  .refine(
    (x) =>
      (!x.anonymous || x.counterparty === 'manufacturer') &&
      (x.counterparty !== 'manufacturer' || !!x.profileId) &&
      (x.counterparty === 'operator' ? !!x.operatorOrganizationId : !x.operatorOrganizationId),
    'Invalid recipient',
  );
export const portalInquiryRecipientQuerySchema = z.strictObject({
  kind: z.enum(['operator', 'manufacturer']),
  q: bounded(100),
});
export const portalInquiryRecipientsSchema = z.strictObject({
  items: z.array(z.strictObject({ id: uuid, name: bounded(512) })).max(25),
});
export const portalInquiryAppendSchema = z.strictObject({ body: bounded(20_000), attachmentIds: fileIds });
export const portalInquiryReadSchema = z.strictObject({ isRead: z.boolean(), version });
export const portalInquiryReadAllSchema = z.strictObject({ asOf: instant });
export const portalInquiryIdempotencySchema = uuid;
export const portalInquiryAttachmentSchema = z.strictObject({
  id: uuid,
  name: z.string().min(1),
  mimeType: z.string().min(1),
  sizeBytes: z
    .int()
    .positive()
    .max(25 * 1024 * 1024),
});
export const portalInquiryRowSchema = z.strictObject({
  id: uuid,
  displayId: z.string().min(1),
  subject: z.string(),
  direction,
  counterparty: party,
  counterpartyName: z.string().nullable(),
  /** Only the supervising expert can receive both participants of a direct inquiry. */
  staffDirect: z.strictObject({ operator: z.string(), manufacturer: z.string() }).optional(),
  authorName: z.string().nullable(),
  authorRole: sender,
  profile: z.strictObject({ id: uuid, organizationName: z.string() }).nullable(),
  sectionKind: z.string().nullable(),
  status,
  anonymous: z.boolean(),
  isRead: z.boolean(),
  createdAt: instant,
  updatedAt: instant,
  version,
  attachmentCount: count,
  /** SME-07: only the expert's list marks a thread opened by an operator's Due Diligence request. */
  diligence: z.boolean().optional(),
});
export const portalInquiryMessageSchema = z.strictObject({
  id: uuid,
  senderRole: sender,
  authorName: z.string().nullable(),
  body: z.string(),
  sentAt: instant,
  attachments: z.array(portalInquiryAttachmentSchema),
});
export const portalInquiryBadgeSchema = z.strictObject({ unreadRepliedCount: count });
export const portalInquiryListSchema = z.strictObject({
  items: z.array(portalInquiryRowSchema).max(100),
  total: count,
  offset: count,
  limit: z.int().min(1).max(100),
  tabs: z.strictObject({ all: count, incoming: count, outgoing: count, direct: count.optional() }),
  kpis: z.strictObject({ all: count, waiting: count, replied: count, private: count }),
  unreadCount: count,
  unreadRepliedCount: count,
  authors: z.array(z.string()),
  asOf: instant,
});
export const portalInquiryDetailSchema = z.strictObject({
  thread: portalInquiryRowSchema,
  messages: z.array(portalInquiryMessageSchema),
  canReply: z.boolean(),
});
export const portalInquiryReadReceiptSchema = portalInquiryReadSchema;
export const portalInquiryBulkReadReceiptSchema = z.strictObject({ updated: count });
export type PortalInquiryRow = z.output<typeof portalInquiryRowSchema>;
export type PortalInquiryList = z.output<typeof portalInquiryListSchema>;
export type PortalInquiryDetail = z.output<typeof portalInquiryDetailSchema>;
export type PortalInquiryMessage = z.output<typeof portalInquiryMessageSchema>;
export type PortalInquiryAttachment = z.output<typeof portalInquiryAttachmentSchema>;
export type PortalInquiryListQuery = z.output<typeof portalInquiryListQuerySchema>;
export type PortalInquiryCreate = z.output<typeof portalInquiryCreateSchema>;
export type PortalInquiryAppend = z.output<typeof portalInquiryAppendSchema>;
export type PortalInquiryRead = z.output<typeof portalInquiryReadSchema>;
