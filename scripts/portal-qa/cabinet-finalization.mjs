import { writeFileSync } from 'node:fs';

// Preserve route/role observations even if the final broker receipt is negative.
// Only the full, confirmed close may turn passed observations into a passing process receipt.
export async function finalizeCabinets(receipt, close, path) {
  try {
    await close();
    receipt.finalized = true;
  } catch (error) {
    receipt.finalized = false;
    receipt.scopeCloseFailed = true;
    receipt.finalizationFailure =
      error?.code === 'qa_request_outcome_unknown' ? 'request-outcome-unknown' : 'close-unconfirmed';
  } finally {
    receipt.passed = receipt.finalized && receipt.roles.length > 0 && receipt.roles.every((r) => r.passed === true);
    receipt.finished = new Date().toISOString();
    if (path) writeFileSync(path, JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  }
  return receipt.passed;
}
