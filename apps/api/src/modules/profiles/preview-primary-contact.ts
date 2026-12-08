import { sql } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import type { ManufacturerPreview } from '@imbc/contracts';

/** Only after owner/assignment authorization, with the exact revision selected by that operation. */
export async function previewPrimaryContact(tx: Database, organizationId: string, revisionId: string) {
  type Primary = NonNullable<ManufacturerPreview['primaryContact']>;
  const result = await tx.execute<Primary>(sql`select full_name as "fullName", position, email, phone from contact
    where section_revision_id=${revisionId} and organization_id=${organizationId} and is_focal_point
    order by position_in_list limit 1`);
  return result.rows[0] ?? null;
}
