import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, id } from './_shared.js';
import { organizations, userAccounts } from './access.js';
import { fileObject, fileVersion } from './files.js';
import { dictionaryEntry } from './reference.js';

export const technicalRequirementsKind = pgEnum('technical_requirements_kind', ['str', 'ktre']);

/** Stable IMBC-owned product shared by document revisions and later approved applicability mappings. */
export const technicalRequirementsProduct = pgTable(
  'technical_requirements_product',
  {
    id: id(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    commodityGroupId: uuid('commodity_group_id')
      .notNull()
      .references(() => dictionaryEntry.id),
    productLabel: text('product_label').notNull(),
    createdAt: createdAt(),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
  },
  (t) => [
    unique('technical_requirements_product_id_org_uq').on(t.id, t.organizationId),
    unique('technical_requirements_product_label_uq').on(t.organizationId, t.commodityGroupId, t.productLabel),
    index('technical_requirements_product_org_page_idx').on(t.organizationId, t.id),
    check(
      'technical_requirements_product_label_ck',
      sql`char_length(${t.productLabel}) between 1 and 240
      and ${t.productLabel}=btrim(${t.productLabel}) and ${t.productLabel} !~ '[[:cntrl:]]'`,
    ),
    check('technical_requirements_product_retired_ck', sql`${t.retiredAt} >= ${t.createdAt}`),
  ],
);

/** The exact immutable version is pinned in addition to its file object. Removal preserves both. */
export const technicalRequirementsFile = pgTable(
  'technical_requirements_file',
  {
    id: id(),
    technicalRequirementsProductId: uuid('technical_requirements_product_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    kind: technicalRequirementsKind('kind').notNull(),
    fileObjectId: uuid('file_object_id').notNull(),
    fileVersionId: uuid('file_version_id').notNull(),
    uploadedBy: uuid('uploaded_by')
      .notNull()
      .references(() => userAccounts.id),
    uploadedAt: timestamp('uploaded_at', { withTimezone: true }).notNull(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
  },
  (t) => [
    foreignKey({
      name: 'technical_requirements_file_product_owner_fk',
      columns: [t.technicalRequirementsProductId, t.organizationId],
      foreignColumns: [technicalRequirementsProduct.id, technicalRequirementsProduct.organizationId],
    }),
    foreignKey({
      name: 'technical_requirements_file_object_owner_fk',
      columns: [t.fileObjectId, t.organizationId],
      foreignColumns: [fileObject.id, fileObject.organizationId],
    }),
    foreignKey({
      name: 'technical_requirements_file_version_object_fk',
      columns: [t.fileVersionId, t.fileObjectId],
      foreignColumns: [fileVersion.id, fileVersion.fileObjectId],
    }),
    uniqueIndex('technical_requirements_file_one_live_uq')
      .on(t.technicalRequirementsProductId, t.kind)
      .where(sql`${t.removedAt} is null`),
    unique('technical_requirements_file_object_uq').on(t.fileObjectId),
    index('technical_requirements_file_history_idx').on(t.technicalRequirementsProductId, t.id),
    check('technical_requirements_file_removed_ck', sql`${t.removedAt} >= ${t.uploadedAt}`),
  ],
);
