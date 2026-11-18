import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LIMITS_MS, percentile95 } from './contract.mjs';
import { assert, fields, sameAcceptanceContext, validateCompletedReport } from './evidence.mjs';

const DEMONSTRATION_MIN = 20;

export function checkSamples(windows, samples) {
  assert(Array.isArray(windows) && windows.length > 0 && windows.length <= 50, 'Supply successful companion run summaries.');
  const runs = windows.map(w => validateCompletedReport(w, 'browser-companion'))
    .sort((a, b) => a.completion.runWindow.fromUnixMs - b.completion.runWindow.fromUnixMs);
  const [reference] = runs;
  assert(runs.every(run => sameAcceptanceContext(run, reference)),
    'Companion runs must share the same cohort, target, build and configuration.');
  assert(runs.every((run, i) => !i || runs[i - 1].completion.runWindow.untilUnixMs <= run.completion.runWindow.fromUnixMs),
    'Companion runs overlap, including setup and shutdown, or were duplicated.');
  assert(Array.isArray(samples) && samples.length <= 250, 'Supply sanitized browser samples.');
  const result = {};
  for (const row of samples) {
    assert(fields(row, ['cohort', 'phase', 'startedAtUnixMs', 'elapsedMs', 'outcome']) &&
      ['remembered-device', 'first-device'].includes(row.phase) &&
      Number.isSafeInteger(row.startedAtUnixMs) && Number.isSafeInteger(row.elapsedMs) &&
      row.elapsedMs > 0 && row.elapsedMs <= 120_000 && ['ok', 'failed'].includes(row.outcome),
    'Invalid browser sample; include only numeric timings and a declared phase/outcome.');
    assert(runs.some(w => w.cohort === row.cohort && w.steadyWindow.fromUnixMs <= row.startedAtUnixMs &&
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
  const { cohort, target, buildSha, configSha256 } = reference;
  return { kind: 'imbc-nfr07-browser-evidence', cohort, target, buildSha, configSha256, companionRuns: runs.length,
    limitMs: LIMITS_MS.login, result };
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
