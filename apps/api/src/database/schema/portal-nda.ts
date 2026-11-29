import { sql } from 'drizzle-orm';
import {
  pgTable,
  uuid,
  text,
  jsonb,
  integer,
  boolean,
  date,
  timestamp,
  uniqueIndex,
  foreignKey,
  check,
} from 'drizzle-orm/pg-core';
import { ndaVersion, userAccounts } from './access.js';
export const portalNdaDocument = pgTable(
  'portal_nda_document',
  {
    id: uuid('id').primaryKey(),
    label: text('label').notNull(),
    texts: jsonb('texts').notNull().$type<Record<'ru' | 'kk' | 'en', string>>(),
    notes: text('notes').notNull().default(''),
    requireReacceptance: boolean('require_reacceptance').notNull().default(false),
    revision: integer('revision').notNull(),
    validFrom: date('valid_from'),
    validUntil: date('valid_until'),
    ndaVersionId: uuid('nda_version_id').references(() => ndaVersion.id),
    publishKey: uuid('publish_key'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid('updated_by')
      .notNull()
      .references(() => userAccounts.id),
  },
  (t) => [
    uniqueIndex('portal_nda_label_uq').on(sql`lower(${t.label})`),
    uniqueIndex('portal_nda_version_uq').on(t.ndaVersionId),
    uniqueIndex('portal_nda_publish_key_uq').on(t.publishKey),
    check(
      'portal_nda_draft_fields_ck',
      sql`${t.revision}>0 and length(btrim(${t.label})) between 1 and 32 and length(${t.notes})<=2000 and jsonb_typeof(${t.texts})='object' and ${t.texts} ?& array['ru','kk','en'] and (${t.texts} - array['ru','kk','en'])='{}'::jsonb and jsonb_typeof(${t.texts}->'ru')='string' and jsonb_typeof(${t.texts}->'kk')='string' and jsonb_typeof(${t.texts}->'en')='string' and greatest(length(${t.texts}->>'ru'),length(${t.texts}->>'kk'),length(${t.texts}->>'en'))<=50000 and (${t.validUntil} is null or ${t.validFrom} is not null and ${t.validUntil}>=${t.validFrom})`,
    ),
    check(
      'portal_nda_published_ck',
      sql`(${t.ndaVersionId} is null)=(${t.publishKey} is null) and (${t.ndaVersionId} is null or (${t.validFrom} is not null and ${t.texts}->>'ru' ~ '[^[:space:]]' and ${t.texts}->>'kk' ~ '[^[:space:]]' and ${t.texts}->>'en' ~ '[^[:space:]]'))`,
    ),
  ],
);
/** Separate from manufacturer-only Release 1 evidence: never manufacture a consent for another role/version. */
export const portalNdaStaffAcceptance = pgTable(
  'portal_nda_staff_acceptance',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ndaVersionId: uuid('nda_version_id')
      .notNull()
      .references(() => ndaVersion.id),
    accountId: uuid('account_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }).notNull().defaultNow(),
    ipAddress: text('ip_address').notNull(),
    locale: text('locale').notNull(),
  },
  (t) => [
    uniqueIndex('portal_nda_staff_acceptance_uq').on(t.accountId, t.ndaVersionId),
    foreignKey({
      name: 'portal_nda_staff_account_org_fk',
      columns: [t.accountId, t.organizationId],
      foreignColumns: [userAccounts.id, userAccounts.organizationId],
    }),
    check(
      'portal_nda_staff_acceptance_ck',
      sql`${t.locale} in ('ru','kk','en') and nullif(trim(${t.ipAddress}),'') is not null`,
    ),
  ],
);
