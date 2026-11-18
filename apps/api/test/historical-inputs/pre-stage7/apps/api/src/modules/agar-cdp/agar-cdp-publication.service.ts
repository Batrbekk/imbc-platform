import { Injectable } from '@nestjs/common';
import type { Database } from '../../database/database.module.js';
import { rebuildVerifiedCatalogProjection } from '../due-diligence/catalog-projection.js';

type Scope = { profileId: string; organizationId: string };
type RowScope = { id: string; profile_id: string; organization_id: string };

/** Required AGAR provider: reuses the actual Review/DD writer in the same profile-locked transaction. */
@Injectable()
export class AgarCdpPublicationService {
  async refresh(tx: Database, scope: Scope, before: RowScope | null, after: RowScope): Promise<void> {
    if (after.profile_id !== scope.profileId || after.organization_id !== scope.organizationId
      || (before !== null && (before.id !== after.id || before.profile_id !== scope.profileId
        || before.organization_id !== scope.organizationId)))
      throw new Error('AGAR projection scope mismatch');
    await rebuildVerifiedCatalogProjection(tx, scope);
  }
}
