import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { catalogV2Available } from '../modules/catalog/catalog-company-projector.js';
import { rebuildVerifiedCatalogProjection } from '../modules/due-diligence/catalog-projection.js';
import { boundLockWaits } from './lock-waits.js';
import * as schema from './schema/index.js';

const PAGE_SIZE = 64;

/** Rebuild only previously published projections, without changing surveys or generating notices. */
export async function backfillCatalogProjection(pool: pg.Pool): Promise<{
  migrated: number;
  noLongerVisible: number;
}> {
  const db = drizzle(pool, { schema, casing: 'snake_case' });
  const result = { migrated: 0, noLongerVisible: 0 };
  if (!(await catalogV2Available(db))) return result;
  let after: string | null = null;
  for (;;) {
    const ids: { profileId: string }[] = (await db.execute<{ profileId: string }>(sql`
      select profile_id as "profileId" from catalog_visible
      where projection_version=1 and (${after}::uuid is null or profile_id>${after}::uuid)
      order by profile_id limit ${PAGE_SIZE}`)).rows;
    if (!ids.length) return result;
    for (const { profileId } of ids) {
      const state = await db.transaction(async (tx) => {
        await boundLockWaits(tx);
        const p = (await tx.execute<{ organizationId: string }>(sql`
          select organization_id as "organizationId" from manufacturer_profile
          where id=${profileId} for no key update`)).rows[0];
        if (!p || !(await tx.execute(sql`
          select 1 from catalog_visible where profile_id=${profileId} and projection_version=1`)).rows.length)
          return null;
        return rebuildVerifiedCatalogProjection(tx, { profileId, organizationId: p.organizationId },
          undefined, 'projection_only');
      });
      if (state === true) result.migrated++;
      if (state === false) result.noLongerVisible++;
    }
    after = ids.at(-1)!.profileId;
  }
}
