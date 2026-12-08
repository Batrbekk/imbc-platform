import {z} from 'zod';
import {LOCALES} from './enums.js';
export const noticeCategories=['inquiries','exports','reviews','programme','publications','accounts','news'] as const;
/** Events of the previous release; `GET /v1/notifications` (portal_notice_page) returns only these (NFR-06). */
export const legacyNoticeEvents=['incoming','reply','exportReady','subscription','review','assignment','reviewResult','diligence','programme','news','forecast','standard','account'] as const;
/**
 * In-app copies of emails NOT-06 (certificate), NOT-12/15/16 (freshness), NOT-10 (unlocked), NOT-11 (surveyed),
 * NOT-17 (subscriptionPause); director events of the approved design: localization, critical (0094).
 */
export const noticeEvents=[...legacyNoticeEvents,'certificate','freshness','unlocked','surveyed','subscriptionPause','localization','critical'] as const;
export const noticeRecord=z.strictObject({id:z.uuid(),category:z.enum(noticeCategories),event:z.enum(legacyNoticeEvents),createdAt:z.iso.datetime({offset:true}),read:z.boolean(),emailDelivered:z.boolean(),destination:z.string().startsWith('/')});
export const noticePage=z.strictObject({items:z.array(noticeRecord),unread:z.int().nonnegative(),total:z.int().nonnegative()});
const text=z.string().max(1024).nullable();
/**
 * A notice with what the recipient may already see on the linked screen (portal_notice_context): `kind` refines the
 * event (review result, freshness step, audit action), `subject` names the company or object, `reference` the number
 * or format, `detail` the request subject, `titles` the news headline in three languages, `count` the certificates.
 */
export const noticeFeedItem=z.strictObject({id:z.uuid(),category:z.enum(noticeCategories),event:z.enum(noticeEvents),createdAt:z.iso.datetime({offset:true}),read:z.boolean(),emailDelivered:z.boolean(),destination:z.string().startsWith('/'),
 kind:z.string().max(64).nullable(),subject:text,reference:text,detail:text,titles:z.record(z.string(),z.string()).nullable(),count:z.int().nonnegative().nullable()});
export const noticeFeedPage=z.strictObject({items:z.array(noticeFeedItem),unread:z.int().nonnegative(),total:z.int().nonnegative()});
export const noticeSorts=['recent','oldest','unread'] as const;
const day=z.iso.date();
const list=z.string().max(600).transform(v=>v.split(',').filter(Boolean)).pipe(z.array(z.enum(noticeEvents)).max(noticeEvents.length));
/** Query of `GET /v1/notifications/feed`: tabs are event groups, `qEvents` are events whose translated title holds `q`. */
export const noticeFeedQuery=z.strictObject({limit:z.coerce.number().int().min(1).max(100).default(20),offset:z.coerce.number().int().min(0).max(2000000).default(0),
 events:list.optional(),unread:z.enum(['true','false']).transform(v=>v==='true').optional(),from:day.optional(),to:day.optional(),sort:z.enum(noticeSorts).default('recent'),
 q:z.string().max(200).optional(),qEvents:list.optional(),lang:z.enum(LOCALES).optional()});
export const noticeReadWrite=z.strictObject({read:z.boolean()});
export const noticePreference=z.strictObject({category:z.enum(noticeCategories),inApp:z.boolean(),email:z.boolean(),emailConfigurable:z.boolean(),version:z.int().nonnegative()});
export const noticeSettings=z.strictObject({items:z.array(noticePreference)});
export const noticePrefWrite=z.strictObject({expectedVersion:z.int().nonnegative(),inApp:z.boolean(),email:z.boolean()});
export type NoticeEvent=typeof noticeEvents[number];
export type NoticeCategory=typeof noticeCategories[number];
export type NoticeFeedItem=z.infer<typeof noticeFeedItem>;
export type NoticeSort=typeof noticeSorts[number];
