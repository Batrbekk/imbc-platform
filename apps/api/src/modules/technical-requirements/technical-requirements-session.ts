import { isTechnicalRequirementsStaffRole } from '@imbc/contracts';
import type { AuthContext, AuthUser } from '../auth/auth.types.js';
import { isInitialNdaPending } from '../auth/session.service.js';

export type TechnicalRequirementsReader = 'manufacturer' | 'staff';

export function isTechnicalRequirementsStaff(user: AuthUser) {
  return user.organizationType === 'imbc' && isTechnicalRequirementsStaffRole(user.role);
}

export function sameTechnicalRequirementsSession(
  original: AuthContext, current: AuthContext, reader: TechnicalRequirementsReader,
): boolean {
  return current.sessionId === original.sessionId &&
    current.user.id === original.user.id &&
    current.user.organizationId === original.user.organizationId &&
    current.mfaPassed && current.responsibilityAccepted &&
    (reader === 'manufacturer'
      ? current.user.role === 'manufacturer' && current.user.organizationType === 'manufacturer' && !isInitialNdaPending(current)
      : current.user.role === original.user.role && isTechnicalRequirementsStaff(current.user));
}
