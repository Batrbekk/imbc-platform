import {sql} from 'drizzle-orm';
import {boolean,check,integer,pgTable,primaryKey,timestamp,uuid} from 'drizzle-orm/pg-core';
import {manufacturerProfile} from './profile.js';
import {userAccounts} from './access.js';
export const adminRegistryState=pgTable('admin_registry_state',{
 profileId:uuid('profile_id').primaryKey().references(()=>manufacturerProfile.id),archived:boolean('archived').notNull(),
 version:integer('version').notNull(),changedAt:timestamp('changed_at',{withTimezone:true}).notNull().defaultNow(),
 changedBy:uuid('changed_by').notNull().references(()=>userAccounts.id)
},t=>[check('admin_registry_version_ck',sql`${t.version}>0`)]);
export const adminRegistryChange=pgTable('admin_registry_change',{
 actorId:uuid('actor_id').notNull().references(()=>userAccounts.id),operationKey:uuid('operation_key').notNull(),
 profileId:uuid('profile_id').notNull().references(()=>manufacturerProfile.id),archived:boolean('archived').notNull(),previousVersion:integer('previous_version').notNull(),
 at:timestamp('at',{withTimezone:true}).notNull().defaultNow()
},t=>[primaryKey({columns:[t.actorId,t.operationKey]}),check('admin_registry_previous_version_ck',sql`${t.previousVersion}>=0`)]);
