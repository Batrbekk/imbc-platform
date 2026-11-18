import { createHash } from 'node:crypto';

export function adminSessionScope(sessionId: string): string {
  return createHash('sha256').update('imbc-admin-session-scope-v1:').update(sessionId).digest('hex');
}
