// Last observation wins. Never forward browser exceptions, account names, URLs or fixture input.
const reasons = new Set([
  'missing_approved_commodity',
  'missing_explicit_synthetic_membership',
  'approved_canonical_membership_unavailable',
  'profile_not_published',
  'profile_not_verified',
  'owned_profile_state_unavailable',
  'owned_fixture_unavailable',
  'invalid_owned_fixture',
]);
export class ProducerPrerequisite extends Error {
  constructor(reason) {
    super('producer_prerequisite');
    this.reason = reasons.has(reason) ? reason : 'owned_profile_state_unavailable';
  }
}
export async function settleProducerCases(chosen, { record, precondition, run, close }) {
  const result = {};
  let logFailed = false;
  async function save(name, status, value) {
    result[name] = status === 'passed' ? { status, evidence: value } : { status, reason: value };
    try {
      await record?.(name, status, value);
    } catch {
      logFailed = true;
    }
  }
  try {
    for (const name of chosen) {
      let why;
      try {
        why = await precondition(name, result);
      } catch {
        why = 'owned_profile_state_unavailable';
      }
      if (why) {
        await save(name, 'untested', reasons.has(why) ? why : 'owned_profile_state_unavailable');
        continue;
      }
      try {
        const evidence = await run(name);
        await save(name, 'passed', evidence);
      } catch (error) {
        if (error instanceof ProducerPrerequisite) await save(name, 'untested', error.reason);
        else await save(name, 'failed', 'browser_check_failed');
      }
    }
  } finally {
    try {
      await close();
    } catch {
      for (const name of chosen)
        if (result[name]?.status !== 'failed') await save(name, 'failed', 'owned_fixture_cleanup_failed');
    }
  }
  if (logFailed) throw Error('producer_evidence_recording_failed');
  return result;
}
