import { catalogDownloadContext } from '@imbc/contracts';
import { ProblemException } from '../../common/problem.js';
import type { AuthContext } from '../auth/auth.types.js';

/** Opt-in browser precondition; the actual authorization is still enforced by the route and database. */
export function requireCatalogContext(auth: AuthContext, expected: string | undefined) {
  if (expected !== undefined && (!auth.user || expected !== catalogDownloadContext(auth.user)))
    throw new ProblemException(409, 'catalog_context_changed', 'Учётная запись изменилась. Откройте страницу заново.');
}
