import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LIMITS_MS, percentile95, PROFILE_COUNT, USER_COUNT } from './contract.mjs';

const DEMONSTRATION_MIN = 20;
const shape = (value, keys) => value && typeof value === 'object' && Object.keys(value).length === keys.length &&
  keys.every(k => Object.hasOwn(value, k));
function assert(value, message) { if (!value) throw new Error(message); }

export function checkSamples(windows, samples) {
  assert(Array.isArray(windows) && windows.length > 0 && windows.length <= 50, 'Supply successful companion run summaries.');
  for (const w of windows) {
    assert(w?.kind === 'imbc-nfr07-http-leg' && w.mode === 'browser-companion' &&
      /^[a-f0-9]{12}$/.test(w.cohort) && w.profiles === PROFILE_COUNT && w.configuredVus === USER_COUNT - 1 &&
      w.measuredUsers === USER_COUNT - 1 && w.invalidResponseRate === 0 &&
      Number.isSafeInteger(w.steadyWindow?.fromUnixMs) && Number.isSafeInteger(w.steadyWindow?.untilUnixMs) &&
      w.steadyWindow.fromUnixMs < w.steadyWindow.untilUnixMs &&
      ['imbc_invalid_response', 'imbc_active_users_measured', 'imbc_search_samples', 'imbc_company_samples']
        .every(name => w.thresholdsPassed?.[name] === true), 'A companion summary is incomplete or failed.');
  }
  assert(Array.isArray(samples) && samples.length <= 250, 'Supply sanitized browser samples.');
  const result = {};
  for (const row of samples) {
    assert(shape(row, ['cohort', 'phase', 'startedAtUnixMs', 'elapsedMs', 'outcome']) &&
      ['remembered-device', 'first-device'].includes(row.phase) &&
      Number.isSafeInteger(row.startedAtUnixMs) && Number.isSafeInteger(row.elapsedMs) &&
      row.elapsedMs > 0 && row.elapsedMs <= 120_000 && ['ok', 'failed'].includes(row.outcome),
    'Invalid browser sample; include only numeric timings and a declared phase/outcome.');
    assert(windows.some(w => w.cohort === row.cohort && w.steadyWindow.fromUnixMs <= row.startedAtUnixMs &&
      w.steadyWindow.untilUnixMs >= row.startedAtUnixMs + row.elapsedMs),
    'A browser sample is outside the verified 199-user companion window.');
  }
  // A single companion browser account cannot provide parallel/duplicated samples.
  const timeline = [...samples].sort((a, b) => a.startedAtUnixMs - b.startedAtUnixMs);
  assert(timeline.every((row, i) => !i || timeline[i - 1].startedAtUnixMs + timeline[i - 1].elapsedMs <= row.startedAtUnixMs),
    'Browser samples overlap or were duplicated.');
  for (const phase of ['remembered-device', 'first-device']) {
    const group = samples.filter(r => r.phase === phase);
    const p95Ms = percentile95(group.map(r => r.elapsedMs));
    const serviceFailures = group.filter(r => r.outcome !== 'ok').length;
    result[phase] = { samples: group.length, p95Ms, serviceFailures,
      qualifiesSampleThreshold: group.length >= DEMONSTRATION_MIN && serviceFailures === 0 && p95Ms <= LIMITS_MS.login };
  }
  return { kind: 'imbc-nfr07-browser-evidence', limitMs: LIMITS_MS.login, result };
}

async function readJson(path) {
  assert(isAbsolute(path ?? '') && (await stat(path)).size <= 256 * 1024, 'Supply an absolute path to bounded sanitized JSON.');
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch { throw new Error('Invalid evidence JSON.'); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 4) throw new Error('Provide companion summaries array, then browser samples array.');
    const [windows, samples] = await Promise.all(process.argv.slice(2).map(readJson));
    const summary = checkSamples(windows, samples);
    console.log(JSON.stringify(summary, null, 2));
    if (Object.values(summary.result).some(row => !row.qualifiesSampleThreshold)) process.exitCode = 1;
  } catch (error) {
    console.error(error?.code ? 'Unable to read sanitized browser evidence.' : error.message);
    process.exitCode = 1;
  }
}
