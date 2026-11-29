import { createHash } from 'node:crypto';

// NFR-11: only the isolated loopback staging deployment issues this opaque, per-container receipt.
// The broker independently derives the same value from the active Docker service.
export function qaInstanceReceipt(origin: string, container: string): string | null {
  if (origin !== 'http://127.0.0.1:18080' || !/^[0-9a-f]{12}$/.test(container)) return null;
  return createHash('sha256').update('imbc-qa-instance-v1:' + container).digest('hex');
}
