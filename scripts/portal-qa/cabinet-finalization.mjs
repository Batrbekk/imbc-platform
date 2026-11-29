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

// GEN-08/NFR-11: preserve the observed actions even if a browser context or the broker cannot close.
export async function finalizeRequestRoundTrip(proof, contexts, closeBrowser, path) {
  const observed = proof.passed === true;
  const closed = await Promise.allSettled(contexts.map((close) => Promise.resolve().then(close)));
  if (closed.some((result) => result.status === 'rejected')) proof.cleanupFailed = true;
  try {
    await closeBrowser();
    proof.finalized = true;
  } catch (error) {
    proof.finalized = false;
    proof.scopeCloseFailed = true;
    proof.finalizationFailure =
      error?.code === 'qa_request_outcome_unknown' ? 'request-outcome-unknown' : 'close-unconfirmed';
  }
  proof.passed = observed && proof.finalized && !proof.cleanupFailed;
  if (path) writeFileSync(path, JSON.stringify(proof, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  return proof.passed;
}
