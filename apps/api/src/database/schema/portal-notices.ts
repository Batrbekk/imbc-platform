import {sql} from 'drizzle-orm';
import {pgTable,uuid,text,timestamp,integer,boolean,check,index,unique,primaryKey} from 'drizzle-orm/pg-core';
import {id} from './_shared.js';
import {userAccounts,organizations} from './access.js';
import {role} from './enums.js';
import {notification} from './notifications.js';
export const portalNotice=pgTable('portal_notice',{
 id:id(), userId:uuid('user_id').notNull().references(()=>userAccounts.id),orgId:uuid('org_id').notNull().references(()=>organizations.id),role:role('role').notNull(),
 category:text('category').notNull(),event:text('event').notNull(),dedupKey:text('dedup_key').notNull(),targetId:uuid('target_id'),createdAt:timestamp('created_at',{withTimezone:true}).notNull().defaultNow(),readAt:timestamp('read_at',{withTimezone:true}),mailId:uuid('mail_id').references(()=>notification.id),
},t=>[unique('notice_user_event_key').on(t.userId,t.dedupKey),index('notice_recipient_cursor').on(t.userId,t.orgId,t.role,t.createdAt,t.id),check('portal_notice_category_ck',sql`category in ('inquiries','exports','reviews','programme','publications','accounts')`)]);
export const portalNoticePreference=pgTable('portal_notice_preference',{userId:uuid('user_id').notNull().references(()=>userAccounts.id),orgId:uuid('org_id').notNull().references(()=>organizations.id),role:role('role').notNull(),category:text('category').notNull(),inApp:boolean('in_app').notNull(),email:boolean('email').notNull(),version:integer('version').notNull().default(1)},
t=>[primaryKey({columns:[t.userId,t.orgId,t.role,t.category]}),check('portal_notice_pref_ck',sql`version>0 and (category in ('inquiries','exports','reviews','programme','publications','accounts') or (role='operator' and category='news'))`)]);
