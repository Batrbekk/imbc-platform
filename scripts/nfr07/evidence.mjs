import {
  LIMITS_MS, LOAD_DURATION_MS, loopbackOrigin, OBSERVATION_GAP_MS, OPERATOR_COUNT, PROFILE_COUNT,
  RUN_TIMEOUT_MS, UPLOAD_BYTES, UPLOAD_COUNT, USER_COUNT, validBuildConfig, WARMUP_MS,
} from './contract.mjs';

export const assert = (condition, message) => { if (!condition) throw new Error(message); };
export const fields = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const rawKeys = [
  'kind', 'mode', 'cohort', 'target', 'buildSha', 'configSha256', 'profiles', 'configuredVus', 'measuredUsers',
  'invalidResponseRate', 'steadyWindow', 'observations', 'search', 'company', 'upload', 'login', 'browserRendering',
  'thresholdsPassed',
];
const contextKeys = ['cohort', 'target', 'buildSha', 'configSha256'];
const baseThresholds = ['imbc_invalid_response', 'imbc_active_users_measured', 'imbc_search_samples', 'imbc_company_samples'];
const httpThresholds = ['imbc_search_ms', 'imbc_company_ms', 'imbc_upload_ms', 'imbc_upload_samples'];
const isTime = value => Number.isSafeInteger(value) && value > 0 && value <= Number.MAX_SAFE_INTEGER - RUN_TIMEOUT_MS;
const milliseconds = value => Number.isFinite(value) && value >= 0;
const count = value => Number.isSafeInteger(value) && value >= 0;
const validWindow = value => fields(value, ['fromUnixMs', 'untilUnixMs']) &&
  isTime(value.fromUnixMs) && isTime(value.untilUnixMs) && value.fromUnixMs < value.untilUnixMs;
const validStats = value => fields(value, ['samples', 'p95Ms']) &&
  count(value.samples) && value.samples >= OPERATOR_COUNT && milliseconds(value.p95Ms);

export const sameAcceptanceContext = (a, b) => contextKeys.every(key => a[key] === b[key]);

export function validateCompletedReport(report, mode) {
  const required = mode === 'browser-companion' ? baseThresholds : [...baseThresholds, ...httpThresholds];
  const users = mode === 'browser-companion' ? USER_COUNT - 1 : USER_COUNT;
  const fail = 'A load summary is incomplete, failed, or lacks successful completion.';
  assert(['http', 'browser-companion'].includes(mode) &&
    fields(report, [...rawKeys, 'schemaVersion', 'completion']) &&
    report.schemaVersion === 2 && report.kind === 'imbc-nfr07-http-leg' && report.mode === mode &&
    typeof report.cohort === 'string' && /^[a-f0-9]{12}$/.test(report.cohort) &&
    validBuildConfig(report.buildSha, report.configSha256) &&
    fields(report.completion, ['exitCode', 'runWindow']) && report.completion.exitCode === 0 &&
    validWindow(report.completion.runWindow) && report.profiles === PROFILE_COUNT &&
    report.configuredVus === users && report.measuredUsers === users && report.invalidResponseRate === 0 &&
    validStats(report.search) && validStats(report.company) &&
    fields(report.upload, ['bytes', 'samples', 'maxMs']) && report.upload.bytes === UPLOAD_BYTES &&
    report.login === 'not-measured-by-k6-http' && report.browserRendering === 'not-measured-by-k6-http' &&
    fields(report.thresholdsPassed, required) && required.every(key => report.thresholdsPassed[key] === true) &&
    fields(report.steadyWindow, ['fromUnixMs', 'untilUnixMs']) &&
    fields(report.observations, ['scenarioStartedAtUnixMs', 'finishedUsers', 'fullVusRate', 'largestGapMs']), fail);
  loopbackOrigin(report.target);
  const { completion: { runWindow }, steadyWindow, observations } = report;
  const scenario = observations.scenarioStartedAtUnixMs;
  assert(runWindow.untilUnixMs - runWindow.fromUnixMs <= RUN_TIMEOUT_MS &&
    isTime(scenario) && runWindow.fromUnixMs <= scenario &&
    scenario + LOAD_DURATION_MS <= runWindow.untilUnixMs, fail);
  if (mode === 'browser-companion') {
    assert(report.upload.samples === 0 && report.upload.maxMs === null &&
      validWindow(steadyWindow) &&
      steadyWindow.fromUnixMs >= scenario + WARMUP_MS &&
      steadyWindow.fromUnixMs <= scenario + WARMUP_MS + OBSERVATION_GAP_MS &&
      steadyWindow.untilUnixMs >= scenario + LOAD_DURATION_MS - OBSERVATION_GAP_MS &&
      steadyWindow.untilUnixMs < scenario + LOAD_DURATION_MS &&
      observations.finishedUsers === users && observations.fullVusRate === 1 &&
      milliseconds(observations.largestGapMs) && observations.largestGapMs > 0 && observations.largestGapMs <= OBSERVATION_GAP_MS,
    'A companion summary lacks observed full-VU coverage from warmup to the final measurement band.');
  } else {
    assert(isTime(steadyWindow.fromUnixMs) && steadyWindow.fromUnixMs >= scenario + WARMUP_MS &&
      steadyWindow.fromUnixMs < scenario + LOAD_DURATION_MS &&
      (steadyWindow.untilUnixMs === null || (isTime(steadyWindow.untilUnixMs) &&
        steadyWindow.fromUnixMs <= steadyWindow.untilUnixMs && steadyWindow.untilUnixMs < scenario + LOAD_DURATION_MS)) &&
      count(observations.finishedUsers) && observations.finishedUsers <= users &&
      milliseconds(observations.fullVusRate) && observations.fullVusRate <= 1 &&
      (observations.largestGapMs === null || milliseconds(observations.largestGapMs)) &&
      report.search.p95Ms <= LIMITS_MS.search && report.company.p95Ms <= LIMITS_MS.company &&
      report.upload.samples === UPLOAD_COUNT && milliseconds(report.upload.maxMs) && report.upload.maxMs <= LIMITS_MS.upload, fail);
  }
  return report;
}

export function completedReport(raw, expected, runWindow) {
  assert(fields(raw, rawKeys) && sameAcceptanceContext(raw, expected), 'The load summary does not match the run context.');
  return validateCompletedReport({ ...raw, schemaVersion: 2, completion: { exitCode: 0, runWindow } }, expected.mode);
}
