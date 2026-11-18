import { sql } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import { rebuildVerifiedCatalogProjection } from '../due-diligence/catalog-projection.js';
export async function syncProfileCertificateSchedules(tx:Database,scope:{profileId:string;organizationId:string},actorId:string|null=null) {
 await tx.execute(sql`select quarterly_sync_certificates(${scope.profileId},${actorId}::uuid)`);
 await tx.execute(sql`select quarterly_expiry_state(${scope.profileId})`);
 await rebuildVerifiedCatalogProjection(tx,scope);
}
export async function acceptProfileFreshnessReview(tx:Database,assignmentId:string,auditId:string) {
 await tx.execute(sql`select quarterly_accepted_review(${assignmentId}::uuid,${auditId}::uuid)`);
}
