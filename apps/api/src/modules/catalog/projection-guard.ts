import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';

/**
 * OPR-01, GEN-08: the projection guard of one profile. With migration 0121 — its cache, which answers exactly like
 * `catalog_projection_current`; without it (a database before 0121, as the subscription worker may meet during an
 * upgrade, NFR-06) — the full guard itself.
 */
export const projectionGuard = (profile: SQLWrapper, cached = true): SQL =>
  cached ? sql`catalog_projection_current_cached(${profile})` : sql`catalog_projection_current(${profile})`;

/** Capability probe for readers that may run on the database of the previous release. */
export const projectionCacheInstalledSql = sql`to_regprocedure('public.catalog_projection_current_cached(uuid)') is not null`;
