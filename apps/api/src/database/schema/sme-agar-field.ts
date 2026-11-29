import { sql } from 'drizzle-orm';
import { pgTable, uuid, text, smallint, check, unique } from 'drizzle-orm/pg-core';
import { agarCdpOperation, agarCdpRecord } from './agar-cdp.js';
import { productLine } from './profile-content.js';
import { technicalRequirementsFile } from './technical-requirements.js';
// Each row is evidence of a new SME decision; no history is inferred from a product status.
export const smeAgarDecision = pgTable(
  'sme_agar_decision',
  {
    operationId: uuid('operation_id')
      .primaryKey()
      .references(() => agarCdpOperation.id),
    recordId: uuid('record_id')
      .notNull()
      .references(() => agarCdpRecord.id),
    productLineId: uuid('product_line_id')
      .notNull()
      .references(() => productLine.id),
    strAttachmentId: uuid('str_attachment_id')
      .notNull()
      .references(() => technicalRequirementsFile.id),
    status: text('status').notNull(),
    plan: text('plan').notNull(),
    programYear: smallint('program_year'),
  },
  (t) => [
    unique('sme_agar_decision_record_uq').on(t.recordId),
    check(
      'sme_agar_decision_status_ck',
      sql`${t.status} in ('under_assessment','recommendations_issued','in_implementation','ceased')`,
    ),
    check('sme_agar_decision_plan_ck', sql`char_length(${t.plan}) between 1 and 10000 and ${t.plan}=btrim(${t.plan})`),
    check('sme_agar_decision_year_ck', sql`${t.programYear} between 2000 and 9999`),
  ],
);
