import {sql} from 'drizzle-orm';
import {boolean,check,integer,pgTable,text,timestamp,uuid} from 'drizzle-orm/pg-core';
import {userAccounts} from './access.js';

/** ADM-11 / AUTH-03: installation-wide limits may only narrow the approved maxima. */
export const portalRuntimeSettings=pgTable('portal_runtime_settings',{
 singleton:boolean('singleton').primaryKey().default(true),version:integer('version').notNull().default(0),
 maxFileMb:integer('max_file_mb').notNull().default(25),formats:text('formats').array().notNull().default(sql`ARRAY['PDF','DOCX','XLSX','JPG','PNG']::text[]`),
 idleMinutes:integer('idle_minutes').notNull().default(30),changedBy:uuid('changed_by').references(()=>userAccounts.id),
 changedAt:timestamp('changed_at',{withTimezone:true}).notNull().defaultNow(),
},t=>[
 check('portal_settings_bounds_ck',sql`${t.singleton} AND ${t.version}>=0 AND ${t.maxFileMb} BETWEEN 1 AND 25 AND ${t.idleMinutes} BETWEEN 5 AND 30`),
 check('portal_settings_formats_ck',sql`array_position(${t.formats},NULL) IS NULL AND cardinality(${t.formats}) BETWEEN 1 AND 5 AND cardinality(${t.formats})=(('PDF'=ANY(${t.formats}))::int+('DOCX'=ANY(${t.formats}))::int+('XLSX'=ANY(${t.formats}))::int+('JPG'=ANY(${t.formats}))::int+('PNG'=ANY(${t.formats}))::int)`),
]);
