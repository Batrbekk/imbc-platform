import { sleep } from 'k6';
import http from 'k6/http';
import { SharedArray } from 'k6/data';
import { b64decode, b64encode } from 'k6/encoding';
import exec from 'k6/execution';
import { Counter, Rate, Trend } from 'k6/metrics';
import {
  catalogRoster, LIMITS_MS, LOAD_DURATION_MS, markerMatches, markerPath, meMatches, OBSERVATION_GAP_MS, OPERATOR_COUNT,
  PROFILE_COUNT, UPLOAD_BYTES, UPLOAD_COUNT, USER_COUNT, UUID, validRoster, validateFixture, WARMUP_MS,
} from './contract.mjs';

if (__ENV.IMBC_NFR07_CONFIRMED !== 'synthetic-disposable-v2' || !__ENV.IMBC_NFR07_RESULT)
  throw new Error('Use the explicit disposable NFR-07 runner.');
const companion = __ENV.IMBC_NFR07_MODE === 'browser-companion';
if (!companion && __ENV.IMBC_NFR07_MODE !== 'http') throw new Error('Unknown NFR-07 workload.');

// In k6 every VU initializes its own JS VM. Share cookies and the PDF once; only four VUs decode the file.
const bundle = new SharedArray('imbc_nfr07_bundle', () => {
  const input = validateFixture(JSON.parse(open(__ENV.IMBC_NFR07_FIXTURE)));
  const { target, cohort, buildSha, configSha256, cookieName } = input;
  return [{ target, cohort, buildSha, configSha256, cookieName }, ...input.sessions];
});
const cfg = bundle[0];
const pdf = new SharedArray('imbc_nfr07_upload', () => {
  if (companion) return [];
  const input = open(__ENV.IMBC_NFR07_PDF, 'b');
  if (input.byteLength !== UPLOAD_BYTES) throw new Error('Unexpected synthetic PDF size.');
  return [b64encode(input)];
});
const expectedVus = companion ? USER_COUNT - 1 : USER_COUNT;
const search = new Trend('imbc_search_ms', true);
const company = new Trend('imbc_company_ms', true);
const upload = new Trend('imbc_upload_ms', true);
const invalid = new Rate('imbc_invalid_response');
const searchCount = new Counter('imbc_search_samples');
const companyCount = new Counter('imbc_company_samples');
const uploadCount = new Counter('imbc_upload_samples');
const participants = new Counter('imbc_active_users_measured');
const finalParticipants = new Counter('imbc_users_observed_in_final_band');
const measuredScenario = new Trend('imbc_scenario_start_unix_ms');
const measuredStart = new Trend('imbc_measured_start_unix_ms');
const measuredEnd = new Trend('imbc_measured_end_unix_ms');
const observedFullVus = new Rate('imbc_full_vus_observed');
const observationGap = new Trend('imbc_vu_observation_gap_ms');

export const options = {
  scenarios: { imbc: { executor: 'constant-vus', vus: expectedVus, duration: `${LOAD_DURATION_MS / 1000}s`, gracefulStop: '35s' } },
  setupTimeout: '150s',
  maxRedirects: 0,
  batch: 8,
  batchPerHost: 8,
  insecureSkipTLSVerify: false,
  userAgent: 'IMBC-NFR07/synthetic-local',
  systemTags: ['scenario', 'status', 'method', 'name', 'expected_response'],
  summaryTrendStats: ['p(95)', 'min', 'max'],
  thresholds: {
    imbc_invalid_response: ['rate==0'],
    imbc_active_users_measured: [`count==${expectedVus}`],
    imbc_search_samples: ['count>=196'],
    imbc_company_samples: ['count>=196'],
    ...(companion ? {} : {
      imbc_search_ms: [`p(95)<=${LIMITS_MS.search}`],
      imbc_company_ms: [`p(95)<=${LIMITS_MS.company}`],
      imbc_upload_ms: [`max<=${LIMITS_MS.upload}`],
      imbc_upload_samples: [`count==${UPLOAD_COUNT}`],
    }),
  },
};

function params(name, user, timeout = '15s') {
  return {
    redirects: 0,
    timeout,
    tags: { name },
    headers: {
      Accept: 'application/json',
      ...(user ? { Cookie: cfg.cookieName + '=' + user.session, Origin: cfg.target } : {}),
    },
  };
}
function json(response, status = 200) {
  if (response.status !== status) return null;
  try { return response.json(); } catch { return null; }
}
const searchRoot = '/api/v1/catalog/search';
const ownPath = '/api/v1/profiles/own';
const uploadPath = ownPath + '/sections/documents/files/document_file';

export function setup() {
  const marker = http.get(cfg.target + markerPath(cfg.cohort), params('fixture-marker'));
  if (!markerMatches(json(marker), cfg)) throw new Error('Disposable marker or acceptance context does not match; no session sent.');
  const accountIds = new Set();
  const ownProfiles = {};
  for (let offset = 1; offset <= USER_COUNT; offset += 8) {
    const users = Array.from({ length: Math.min(8, USER_COUNT + 1 - offset) }, (_, i) => bundle[offset + i]);
    const results = http.batch(users.map(user => ['GET', cfg.target + '/api/auth/me', null, params('session-preflight', user)]));
    for (let i = 0; i < users.length; i++) {
      const actual = json(results[i]);
      if (!meMatches(actual, users[i]) || accountIds.has(actual.user.id)) throw new Error('Synthetic identity preflight failed.');
      accountIds.add(actual.user.id);
    }
  }
  const roster = [];
  for (let page = 1; page <= PROFILE_COUNT / 100; page++) {
    const result = http.get(cfg.target + searchRoot + '?page=' + page + '&pageSize=100', params('catalog-preflight', bundle[1]));
    roster.push(...catalogRoster(json(result), page, cfg.cohort));
  }
  if (!validRoster(roster, cfg.cohort)) throw new Error('Synthetic roster has missing or duplicate profiles.');
  const profileIds = new Set(roster.map(row => row.profileId));
  for (let i = OPERATOR_COUNT + 1; i <= USER_COUNT; i++) {
    const own = json(http.get(cfg.target + ownPath, params('owner-preflight', bundle[i])));
    if (typeof own?.profileId !== 'string' || !profileIds.has(own.profileId) || own.status !== 'verified')
      throw new Error('Upload user must own an editable profile in the synthetic cohort.');
    ownProfiles[i] = own.profileId;
  }
  return { roster, ownProfiles };
}

let lastObservedAt = null;
let finalObservation = false;
let uploaded = false;
function isSteady(now) {
  if (now < exec.scenario.startTime + WARMUP_MS || now >= exec.scenario.startTime + LOAD_DURATION_MS) return false;
  const full = exec.instance.vusActive === expectedVus;
  observedFullVus.add(full);
  return full;
}
function observeCompletedWork(now) {
  if (lastObservedAt === null) {
    participants.add(1);
    measuredScenario.add(exec.scenario.startTime);
    measuredStart.add(now);
  } else {
    observationGap.add(now - lastObservedAt);
  }
  lastObservedAt = now;
  if (!finalObservation && now >= exec.scenario.startTime + LOAD_DURATION_MS - OBSERVATION_GAP_MS) {
    // Each VU contributes an actual completed observation. Use the earliest of those final observations.
    finalParticipants.add(1);
    measuredEnd.add(now);
    finalObservation = true;
  }
}
function measure(metric, count, response, started, isValid, measured) {
  if (!measured) return false;
  count.add(1);
  metric.add(Date.now() - started);
  const ok = isValid(response);
  invalid.add(!ok);
  return ok;
}

export default function ({ roster, ownProfiles }) {
  const slot = exec.vu.idInTest + (companion ? 1 : 0); // first operator is reserved for the companion browser
  if (slot < 1 || slot > USER_COUNT) exec.test.abort('Unexpected VU outside the bounded cohort.');
  const user = bundle[slot];
  const now = Date.now();
  const elapsed = now - exec.scenario.startTime;
  const measured = isSteady(now);
  let completedMeasuredWork = false;
  if (user.role === 'operator') {
    const i = (slot * 997 + exec.vu.iterationInScenario * 193) % roster.length;
    const card = roster[i];
    const query = '?q=' + encodeURIComponent(card.name) + '&sort=name&page=1&pageSize=25';
    const started = Date.now();
    const page = http.get(cfg.target + searchRoot + query, params('search', user));
    const searchOk = measure(search, searchCount, page, started, r => {
      const body = json(r);
      return body?.contractVersion === 2 && body.view === 'public' && Array.isArray(body.items) &&
        body.items.some(row => row?.profileId === card.profileId);
    }, measured);
    const openedAt = Date.now();
    const companyMeasured = isSteady(openedAt);
    const detail = http.get(cfg.target + '/api/v1/catalog/companies/' + card.profileId, params('company', user));
    const companyOk = measure(company, companyCount, detail, openedAt, r => {
      const body = json(r);
      return body?.contractVersion === 2 && body.view === 'public' && body.profileId === card.profileId &&
        body.verifiedSections && typeof body.verifiedSections === 'object';
    }, companyMeasured);
    completedMeasuredWork = searchOk && companyOk;
  } else {
    // One private candidate per account, staggered; no section mutation or repeated upload loop.
    if (!companion && measured && !uploaded && elapsed >= 60_000 + (slot - OPERATOR_COUNT - 1) * 10_000) {
      uploaded = true;
      const payload = { file: http.file(b64decode(pdf[0]), 'nfr07-synthetic.pdf', 'application/pdf') };
      const started = Date.now();
      const result = http.post(cfg.target + uploadPath, payload, params('upload', user, '35s'));
      completedMeasuredWork = measure(upload, uploadCount, result, started, r => {
        const file = json(r, 201)?.upload;
        return typeof file?.fileId === 'string' && UUID.test(file.fileId) &&
          typeof file.versionId === 'string' && UUID.test(file.versionId) && file.versionNumber === 1 &&
          file.mediaType === 'application/pdf' && file.byteSize === UPLOAD_BYTES && file.contentAvailable === true;
      }, true);
    } else {
      const own = json(http.get(cfg.target + ownPath, params('own-profile', user)));
      if (measured) {
        completedMeasuredWork = own?.profileId === ownProfiles[slot];
        invalid.add(!completedMeasuredWork);
      }
    }
  }
  const finishedAt = Date.now();
  if (isSteady(finishedAt) && completedMeasuredWork) observeCompletedWork(finishedAt);
  sleep(2 + (slot % 8) / 4);
}

export function handleSummary(data) {
  const metric = (name) => data.metrics[name]?.values ?? {};
  const summary = {
    kind: 'imbc-nfr07-http-leg',
    mode: companion ? 'browser-companion' : 'http',
    cohort: cfg.cohort,
    target: cfg.target,
    buildSha: cfg.buildSha,
    configSha256: cfg.configSha256,
    profiles: PROFILE_COUNT,
    configuredVus: expectedVus,
    measuredUsers: metric('imbc_active_users_measured').count ?? 0,
    invalidResponseRate: metric('imbc_invalid_response').rate ?? null,
    steadyWindow: {
      fromUnixMs: metric('imbc_measured_start_unix_ms').max ?? null,
      untilUnixMs: metric('imbc_measured_end_unix_ms').min ?? null,
    },
    observations: {
      scenarioStartedAtUnixMs: metric('imbc_scenario_start_unix_ms').min ?? null,
      finishedUsers: metric('imbc_users_observed_in_final_band').count ?? 0,
      fullVusRate: metric('imbc_full_vus_observed').rate ?? null,
      largestGapMs: metric('imbc_vu_observation_gap_ms').max ?? null,
    },
    search: { samples: metric('imbc_search_samples').count ?? 0, p95Ms: metric('imbc_search_ms')['p(95)'] ?? null },
    company: { samples: metric('imbc_company_samples').count ?? 0, p95Ms: metric('imbc_company_ms')['p(95)'] ?? null },
    upload: { bytes: UPLOAD_BYTES, samples: metric('imbc_upload_samples').count ?? 0, maxMs: metric('imbc_upload_ms').max ?? null },
    login: 'not-measured-by-k6-http',
    browserRendering: 'not-measured-by-k6-http',
    thresholdsPassed: Object.fromEntries(Object.entries(data.metrics)
      .filter(([name, value]) => name.startsWith('imbc_') && value.thresholds)
      .map(([name, value]) => [name, Object.values(value.thresholds).every(result => result.ok === true)])),
  };
  return { [__ENV.IMBC_NFR07_RESULT]: JSON.stringify(summary) + '\n' };
}
