import { z } from 'zod';

// An opaque comparison value for the current web session; never a credential.
export const PULL_ADMIN_DETAILS_HEADER='X-IMBC-Pull-Metadata-Version';
export const PULL_ADMIN_SESSION_HEADER = 'X-IMBC-Pull-Admin-Session';
export const pullAdminSessionScopeSchema = z.string().regex(/^[a-f0-9]{64}$/);
const scope = { organizationId: z.uuid(), sessionScope: pullAdminSessionScopeSchema };
const timestamp = z.iso.datetime();
const prefix = z.string().regex(/^[a-f0-9]{12}$/);
const metadata = { id: z.uuid(), keyPrefix: prefix, issuedAt: timestamp, expiresAt: timestamp.nullable() };

export const pullAdminIssueInputSchema = z.strictObject({ expiresAt: timestamp.nullable().optional(),purpose:z.string().trim().min(1).max(160).optional() });
export const pullAdminCredentialSchema = z.strictObject({
  ...metadata,
  revokedAt: timestamp.nullable(),
  lastUsedAt: timestamp.nullable(),
});
export const pullAdminListSchema = z.strictObject({ ...scope, credentials: z.array(pullAdminCredentialSchema) });
export const pullAdminDetailsSchema=pullAdminListSchema.extend({credentials:z.array(pullAdminCredentialSchema.extend({purpose:z.string().max(160).nullable()}))});
export const pullAdminIssuedSchema = z.strictObject({
  ...scope, ...metadata, key: z.string().regex(/^[a-f0-9]{12}\.[a-f0-9]{64}$/),
}).refine(row => row.key.startsWith(row.keyPrefix + '.'), { message: 'key_prefix_mismatch' });
export const pullAdminRevokedSchema = z.strictObject({ ...scope, id: z.uuid(), revokedAt: timestamp });
export type PullAdminCredential = z.infer<typeof pullAdminCredentialSchema>;
