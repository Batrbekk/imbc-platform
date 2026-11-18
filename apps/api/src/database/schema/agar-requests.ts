import { sql } from 'drizzle-orm';
import { check, foreignKey, pgTable, primaryKey, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { userAccounts } from './access.js';
import { agarCdpOperation } from './agar-cdp.js';
import { auditEntries } from './platform.js';
import { productLineIdentity, sectionRevision } from './profile.js';
import { productLine } from './profile-content.js';
import { technicalRequirementsFile, technicalRequirementsProduct } from './technical-requirements.js';

/** SME applicability to an exact verified product row; the last immutable audit ID is the compare-and-set generation. */
export const productLineRequirementsProduct = pgTable('product_line_requirements_product', {
  productLineIdentityId: uuid('product_line_identity_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
  technicalRequirementsProductId: uuid('technical_requirements_product_id').notNull()
    .references(() => technicalRequirementsProduct.id),
  approvedProductLineId: uuid('approved_product_line_id').notNull(),
  approvalId: uuid('approval_id').notNull().references(() => auditEntries.id),
  approvedBy: uuid('approved_by').notNull().references(() => userAccounts.id),
  approvedAt: timestamp('approved_at', { withTimezone: true }).notNull(),
  revokedBy: uuid('revoked_by').references(() => userAccounts.id),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
}, (t) => [
  primaryKey({ name: 'product_line_requirements_product_pk', columns: [t.productLineIdentityId, t.technicalRequirementsProductId] }),
  unique('product_line_requirements_approval_uq').on(t.approvalId),
  foreignKey({ name: 'product_line_requirements_identity_fk', columns: [t.productLineIdentityId, t.organizationId],
    foreignColumns: [productLineIdentity.id, productLineIdentity.organizationId] }),
  foreignKey({ name: 'product_line_requirements_approved_line_fk', columns: [t.approvedProductLineId, t.productLineIdentityId, t.organizationId],
    foreignColumns: [productLine.id, productLine.identityId, productLine.organizationId] }),
  check('product_line_requirements_revocation_ck', sql`(${t.revokedBy} is null)=(${t.revokedAt} is null)
      and ${t.revokedAt} >= ${t.approvedAt}`),
]);

/** Private, immutable proof of a request; the attachment retains its original version even after replacement. */
export const agarCdpRequestEvidence = pgTable('agar_cdp_request_evidence', {
  operationId: uuid('operation_id').primaryKey(),
  recordId: uuid('record_id').notNull(),
  productLineIdentityId: uuid('product_line_identity_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
  verifiedSectionRevisionId: uuid('verified_section_revision_id').notNull().references(() => sectionRevision.id),
  productLineId: uuid('product_line_id').notNull(),
  mappingApprovalId: uuid('mapping_approval_id').notNull().references(() => auditEntries.id),
  strAttachmentId: uuid('str_attachment_id').notNull().references(() => technicalRequirementsFile.id),
  requestedAt: timestamp('requested_at', { withTimezone: true }).notNull(),
}, (t) => [
  // The migration makes the existing operation link deferred. Evidence is inserted before its sealed operation.
  foreignKey({ name: 'agar_cdp_request_evidence_operation_fk', columns: [t.operationId], foreignColumns: [agarCdpOperation.id] }),
  foreignKey({ name: 'agar_cdp_request_evidence_product_fk', columns: [t.productLineId, t.productLineIdentityId, t.organizationId],
    foreignColumns: [productLine.id, productLine.identityId, productLine.organizationId] }),
  unique('agar_cdp_request_evidence_record_uq').on(t.recordId),
]);
