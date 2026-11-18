import { foreignKey, integer, pgTable, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { ndaVersion } from './access.js';

/** Historical NDA rows keep the Release 1 shape; only new ADM-10 operations have a receipt. */
export const ndaPublicationOperation = pgTable('nda_publication_operation', {
  operationKey: uuid('operation_key').primaryKey(),
  ndaVersionId: uuid('nda_version_id').notNull(),
  previousVersionNumber: integer('previous_version_number'),
}, (t) => [
  foreignKey({
    name: 'nda_publication_operation_version_fk',
    columns: [t.ndaVersionId], foreignColumns: [ndaVersion.id],
  }),
  foreignKey({
    name: 'nda_publication_operation_previous_fk',
    columns: [t.previousVersionNumber], foreignColumns: [ndaVersion.versionNumber],
  }),
  uniqueIndex('nda_publication_operation_version_uq').on(t.ndaVersionId),
]);
