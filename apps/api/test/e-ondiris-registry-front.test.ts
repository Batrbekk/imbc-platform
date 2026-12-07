import { describe, expect, it, vi } from 'vitest';
import { loadEnv } from '../src/config/env.js';
import type { EOndirisCaptureResult, EOndirisConnector } from '../src/modules/e-ondiris/capture.js';
import { EOndirisReadScheduler } from '../src/modules/e-ondiris/read-scheduler.js';
import {
  E_ONDIRIS_PAGE_LIMIT,
  E_ONDIRIS_REGISTRY_FRONT_URL,
  EOndirisRegistryFrontConnector,
} from '../src/modules/e-ondiris/registry-front.connector.js';
import {
  DisabledEOndirisFeedConnector,
  EOndirisRegistryFeed,
  EOndirisWorker,
  eOndirisManufacturerBins,
} from '../src/modules/e-ondiris/worker.js';
import { E_ONDIRIS_DAILY_QUEUE_OPTIONS, QUEUES, SCHEDULES } from '../src/jobs/queues.js';

// Synthetic only: no real registry request (EXT-02). BIN 000000000010 has a valid check digit.
const BIN = '000000000010';
const OTHER_BIN = '000000000020';
const row = (i: number, over: Record<string, unknown> = {}) => ({
  product_code: `synthetic-barcode-${i}`,
  registration_number: String(1000 + i),
  bin_iin: BIN,
  company_name: 'Synthetic Local Factory',
  oked_codes: '24100',
  oked_names: 'Synthetic OKED',
  region_kato: 'Synthetic place',
  production_address: 'Synthetic site',
  website: '',
  phone: '+7 700 000 00 00',
  email: 'contact@synthetic.local',
  product_name: `Synthetic product ${i}`,
  production_capacity: '34215.00 т/год',
  tnved_code_10: '0101000000',
  kpved_code: '20.15.32',
  kpved_name: 'Synthetic KPVED',
  enstru_code: '010000.000.000001',
  enstru_name: 'Synthetic ENSTRU',
  agsk3_code: 'x',
  agsk3_name: 'x',
  dvc_percent: '98.89',
  localization_level: '3/4',
  registry_inclusion_date: '2026-10-24',
  comment: null,
  data_source: 'synthetic',
  is_active: true,
  hidden_at: null,
  hidden_reason: null,
  ntin: null,
  ...over,
});

type Reply = { status: number; body?: unknown; headers?: Record<string, string> };
/** Registry-front envelope paged by the requested page/limit (the real server caps limit at 100). */
const envelope = (rows: unknown[], page: number, limit: number, total = rows.length) => ({
  success: true,
  data: rows.slice((page - 1) * limit, page * limit),
  meta: {
    total,
    totalOrganizations: rows.length > 0 ? 1 : 0,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
    hasNextPage: page * limit < total,
    hasPrevPage: page > 1,
  },
});

function stubFetch(reply: (url: URL, call: number) => Reply | Promise<Reply> | 'hang') {
  const urls: URL[] = [];
  const fn = vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    urls.push(url);
    const r = await reply(url, urls.length);
    if (r === 'hang')
      return new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error(String(url)), { name: 'TimeoutError' })),
        ),
      );
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), {
      status: r.status,
      headers: r.headers,
    });
  });
  return { fetch: fn as unknown as typeof fetch, urls };
}

const connector = (
  fetch: typeof globalThis.fetch,
  over: { sleep?: (ms: number) => Promise<void>; requestTimeoutMs?: number } = {},
) =>
  new EOndirisRegistryFrontConnector({
    baseUrl: 'https://registry.synthetic.local/awp-api/registry-front',
    fetch,
    now: () => new Date('2026-12-06T04:00:00.000Z'),
    sleep: over.sleep ?? (async () => undefined),
    timing: { requestTimeoutMs: over.requestTimeoutMs ?? 1_000, minIntervalMs: 0 },
  });

const paged = (rows: unknown[], total?: number) =>
  stubFetch((url) => {
    const page = Number(url.searchParams.get('page'));
    const limit = Math.min(Number(url.searchParams.get('limit')), E_ONDIRIS_PAGE_LIMIT);
    return { status: 200, body: envelope(rows, page, limit, total) };
  });

describe('e-Ondiris registry-front connector (EXT-02, MAN-25)', () => {
  it('assembles every page of one BIN into one provider capture observed at the start of the read', async () => {
    const rows = Array.from({ length: 231 }, (_, i) => row(i));
    const { fetch, urls } = paged(rows);
    const result = await connector(fetch).pull(BIN);
    expect(result.kind).toBe('received');
    if (result.kind !== 'received') throw new Error('expected capture');
    expect(result.capture).toMatchObject({
      bin: BIN,
      provenance: 'provider',
      coverage: 'all_observed_bin_rows',
      observedAt: new Date('2026-12-06T04:00:00.000Z'),
    });
    expect(result.capture.records).toHaveLength(231);
    expect(
      urls.map((u) => [u.searchParams.get('page'), u.searchParams.get('limit'), u.searchParams.get('bin_iin')]),
    ).toEqual([
      ['1', '100', BIN],
      ['2', '100', BIN],
      ['3', '100', BIN],
    ]);
    // MAN-25: barcode, AGSK-3, comment, data source and NTIN are never kept.
    const kept = JSON.stringify(result.capture);
    for (const excluded of ['synthetic-barcode', 'agsk3', 'data_source', 'ntin']) expect(kept).not.toContain(excluded);
  });

  it('an empty registry answer is a legal capture with no rows ("the registry does not know the BIN")', async () => {
    const { fetch, urls } = paged([]);
    const result = await connector(fetch).pull(BIN);
    expect(result).toMatchObject({ kind: 'received', capture: { bin: BIN, records: [] } });
    expect(urls).toHaveLength(1);
  });

  it('meta.total disagreeing with the assembled rows is quarantined, never a partial copy', async () => {
    const rows = Array.from({ length: 3 }, (_, i) => row(i));
    // Server claims 5 rows but has no further page.
    const short = stubFetch(() => ({
      status: 200,
      body: {
        ...envelope(rows, 1, 100, 5),
        meta: { ...envelope(rows, 1, 100, 5).meta, hasNextPage: false, totalPages: 1 },
      },
    }));
    expect(await connector(short.fetch).pull(BIN)).toEqual({
      kind: 'quarantined',
      issues: [{ row: null, field: 'meta.total', code: 'total_mismatch' }],
    });
    // More rows than total.
    const long = stubFetch(() => ({ status: 200, body: envelope(rows, 1, 100, 2) }));
    expect(await connector(long.fetch).pull(BIN)).toMatchObject({
      kind: 'quarantined',
      issues: [{ code: 'total_mismatch' }],
    });
    // Total changes between pages: the registry changed while it was read.
    const many = Array.from({ length: 150 }, (_, i) => row(i));
    const moving = stubFetch((url) => {
      const page = Number(url.searchParams.get('page'));
      return { status: 200, body: envelope(many, page, 100, page === 1 ? 150 : 151) };
    });
    expect(await connector(moving.fetch).pull(BIN)).toMatchObject({
      kind: 'quarantined',
      issues: [{ code: 'total_mismatch' }],
    });
  });

  it('checks success, envelope and the BIN of every row', async () => {
    const failed = stubFetch(() => ({ status: 200, body: { success: false, data: [], meta: {} } }));
    expect(await connector(failed.fetch).pull(BIN)).toEqual({ kind: 'unavailable', reason: 'no_response' });
    const malformed = stubFetch(() => ({ status: 200, body: { success: true, data: {}, meta: {} } }));
    expect(await connector(malformed.fetch).pull(BIN)).toEqual({
      kind: 'quarantined',
      issues: [{ row: null, field: 'data', code: 'envelope_invalid' }],
    });
    const foreign = paged([row(0), row(1, { bin_iin: OTHER_BIN })]);
    expect(await connector(foreign.fetch).pull(BIN)).toMatchObject({
      kind: 'quarantined',
      issues: [{ row: 1, field: 'bin_iin', code: 'scope_mismatch' }],
    });
    // An invalid BIN never reaches the registry.
    const none = paged([]);
    expect(await connector(none.fetch).pull('000000000011')).toMatchObject({ kind: 'quarantined' });
    expect(none.urls).toHaveLength(0);
  });

  it('retries 429 and 5xx with a pause (Retry-After honoured), then gives up as unavailable', async () => {
    const sleeps: number[] = [];
    const sleep = async (ms: number) => {
      sleeps.push(ms);
    };
    const rows = [row(0)];
    const flaky = stubFetch((url, call) =>
      call === 1
        ? { status: 429, headers: { 'retry-after': '7' } }
        : call === 2
          ? { status: 503 }
          : { status: 200, body: envelope(rows, Number(url.searchParams.get('page')), 100) },
    );
    expect((await connector(flaky.fetch, { sleep }).pull(BIN)).kind).toBe('received');
    expect(flaky.urls).toHaveLength(3);
    expect(sleeps).toEqual([7_000, 4_000]);

    const limited = stubFetch(() => ({ status: 429 }));
    expect(await connector(limited.fetch, { sleep }).pull(BIN)).toEqual({
      kind: 'unavailable',
      reason: 'rate_limited',
    });
    expect(limited.urls).toHaveLength(4);
    const down = stubFetch(() => ({ status: 502 }));
    expect(await connector(down.fetch, { sleep }).pull(BIN)).toEqual({
      kind: 'unavailable',
      reason: 'transport_error',
    });
    // Other 4xx is not retried.
    const rejected = stubFetch(() => ({ status: 404 }));
    expect(await connector(rejected.fetch, { sleep }).pull(BIN)).toEqual({
      kind: 'unavailable',
      reason: 'transport_error',
    });
    expect(rejected.urls).toHaveLength(1);
  });

  it('a request timeout is retried and then reported as unavailable without the URL', async () => {
    const hanging = stubFetch(() => 'hang');
    const result = await connector(hanging.fetch, { requestTimeoutMs: 20 }).pull(BIN);
    expect(result).toEqual({ kind: 'unavailable', reason: 'transport_error' });
    expect(hanging.urls).toHaveLength(4);
    expect(JSON.stringify(result)).not.toContain('registry.synthetic.local');
  });

  it('paces sequential requests (no more than ~1.4 per second by default)', async () => {
    const sleeps: number[] = [];
    const rows = Array.from({ length: 150 }, (_, i) => row(i));
    const { fetch } = paged(rows);
    const paced = new EOndirisRegistryFrontConnector({
      baseUrl: 'https://registry.synthetic.local/awp-api/registry-front',
      fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect((await paced.pull(BIN)).kind).toBe('received');
    expect(sleeps).toHaveLength(1);
    expect(sleeps[0]).toBeGreaterThan(600);
    expect(sleeps[0]).toBeLessThanOrEqual(700);
  });

  it('MAN-25: hidden (excluded) entries are Not active; "-" is empty; the hidden reason is not kept', async () => {
    const { fetch } = paged([
      row(0, { hidden_at: '2026-11-01T00:00:00Z', hidden_reason: 'Synthetic exclusion reason' }),
      row(1, { is_active: false }),
      row(2, { website: '-', kpved_code: '-', kpved_name: '-' }),
    ]);
    const result = await connector(fetch).pull(BIN);
    if (result.kind !== 'received') throw new Error('expected capture');
    expect(result.capture.records.map((r) => r.facts.active)).toEqual([false, false, true]);
    expect(result.capture.records[2]!.facts).toMatchObject({ website: null, kpvedCode: null, kpvedName: null });
    expect(JSON.stringify(result.capture)).not.toContain('Synthetic exclusion reason');
  });

  it('owner decision 06.12.2026: several products under one registration number are separate records', async () => {
    // registry-front for an example company: 91 rows, 18 registration numbers (groups of 1–9).
    const sizes = [1, 1, 3, 4, 4, 4, 4, 5, 5, 5, 6, 6, 6, 6, 7, 7, 8, 9];
    const rows = sizes.flatMap((size, group) =>
      Array.from({ length: size }, (_, item) =>
        row(group * 10 + item, { registration_number: String(5000 + group), product_name: `Product ${group}-${item}` }),
      ),
    );
    const { fetch } = paged(rows);
    const result = await connector(fetch).pull(BIN);
    if (result.kind !== 'received') throw new Error('expected capture');
    expect(result.capture.records).toHaveLength(91);
    expect(new Set(result.capture.records.map((r) => r.facts.registrationNumber)).size).toBe(18);
    // Same registration + TN VED + name (whitespace collapsed, case kept) with other facts is a conflict: both rows
    // of that key are skipped, the rest of the BIN is accepted (owner decision 06.12.2026).
    const conflict = paged([
      row(0),
      row(1, { registration_number: '1000', product_name: ' Synthetic   product 0 ', dvc_percent: '1' }),
      row(2),
    ]);
    const conflicted = await connector(conflict.fetch).pull(BIN);
    expect(conflicted).toMatchObject({
      kind: 'received',
      capture: {
        records: [{ facts: { registrationNumber: '1002' } }],
        skipped: [
          { row: 0, field: 'registration_number', code: 'conflicting_registration' },
          { row: 1, field: 'registration_number', code: 'conflicting_registration' },
        ],
      },
    });
    // Only the conflicting key in the response: nothing usable, the BIN is quarantined.
    const onlyConflict = paged([
      row(0),
      row(1, { registration_number: '1000', product_name: 'Synthetic product 0', dvc_percent: '1' }),
    ]);
    expect(await connector(onlyConflict.fetch).pull(BIN)).toMatchObject({
      kind: 'quarantined',
      issues: [
        { row: 0, code: 'conflicting_registration' },
        { row: 1, code: 'conflicting_registration' },
      ],
    });
    const otherCase = paged([row(0), row(1, { registration_number: '1000', product_name: 'SYNTHETIC PRODUCT 0' })]);
    expect((await connector(otherCase.fetch).pull(BIN)).kind).toBe('received');
  });

  it('refuses the real registry host under the test runner unless fetch is stubbed', () => {
    expect(() => new EOndirisRegistryFrontConnector()).toThrow(/test runner/);
    expect(
      () => new EOndirisRegistryFrontConnector({ baseUrl: E_ONDIRIS_REGISTRY_FRONT_URL, fetch: vi.fn() }),
    ).not.toThrow();
  });
});

const store = (kinds: ('accepted' | 'changed' | 'replay' | 'throw')[]) => {
  let i = 0;
  return {
    ingest: vi.fn(async (capture: { bin: string }, ..._rest: unknown[]) => {
      const kind = kinds[i++] ?? 'accepted';
      if (kind === 'throw') throw new Error('storage');
      if (kind === 'replay') return { kind: 'replay', bin: capture.bin };
      return {
        kind: 'accepted',
        bin: capture.bin,
        inserted: 0,
        changed: kind === 'changed' ? [{ registrationNumber: '1', beforeId: null, afterId: 'x' }] : [],
      };
    }),
  };
};
const received = (bin: string): EOndirisCaptureResult => ({
  kind: 'received',
  capture: {
    provider: 'e-ondiris',
    bin,
    observedAt: new Date('2026-12-06T04:00:00.000Z'),
    provenance: 'provider',
    coverage: 'all_observed_bin_rows',
    scopeHash: 'a'.repeat(64),
    records: [],
  },
});

describe('e-Ondiris daily walk (EXT-02)', () => {
  it('walks every manufacturer BIN with its own capture; one failed BIN does not stop the others; counters only', async () => {
    const bins = ['000000000010', '000000000020', '000000000030', '000000000040', '000000000050'];
    const pull = vi.fn(async (bin: string): Promise<EOndirisCaptureResult> => {
      if (bin === bins[1]) throw new Error(`boom ${bin}`);
      if (bin === bins[2])
        return { kind: 'quarantined', issues: [{ row: 0, field: 'bin_iin', code: 'scope_mismatch' }] };
      return received(bin);
    });
    const feed = new EOndirisRegistryFeed({ pull } as EOndirisConnector, async () => bins);
    const s = store(['changed', 'throw']);
    const worker = new EOndirisWorker({} as never, feed, s as never, {} as never);
    const result = await worker.daily();
    expect(result).toEqual({
      state: 'processed',
      bins: 5,
      accepted: 2,
      changed: 1,
      rejected: 0,
      quarantined: 1,
      unavailable: 1,
      failed: 1,
      skippedRows: 0,
      clearedFields: 0,
      held: 0,
      quarantineReasons: { 'bin_iin/scope_mismatch': 1 },
    });
    expect(pull.mock.calls.map((call) => call[0])).toEqual(bins);
    expect(s.ingest.mock.calls.map((call) => (call[0] as { bin: string }).bin)).toEqual([bins[0], bins[3], bins[4]]);
    expect(JSON.stringify(result)).not.toMatch(/\d{12}/);
  });

  it('the daily pull asks the profile outbox only when the BIN changed (MAN-25)', async () => {
    const feed = new EOndirisRegistryFeed(
      { pull: async (bin: string) => received(bin) } as EOndirisConnector,
      async () => [BIN],
    );
    const s = store(['accepted']);
    await new EOndirisWorker({} as never, feed, s as never, {} as never).daily();
    const callback = (s.ingest.mock.calls[0] as unknown[])[2] as (client: unknown, result: unknown) => Promise<void>;
    const client = { query: vi.fn() };
    await callback(client, { kind: 'accepted', bin: BIN, changed: [], inserted: 0 });
    expect(client.query).not.toHaveBeenCalled();
    await callback(client, {
      kind: 'accepted',
      bin: BIN,
      changed: [{ registrationNumber: '1', beforeId: null, afterId: 'x' }],
      inserted: 1,
    });
    expect(client.query).toHaveBeenCalledOnce();
  });

  it('counts skipped rows, emptied fields and value shapes per run; one log line without BIN or values (MAN-25)', async () => {
    const mixed = [
      row(0),
      row(1, { registration_number: '№ 0001/23 (KZ secretvalue)' }),
      row(2, { registration_number: '-' }),
      row(3, { tnved_code_10: '0101-00' }),
      row(4, { registration_number: '1000', product_name: 'Synthetic product 0', dvc_percent: '1' }),
      row(5, { registration_number: 'ҚР 05/№7' }),
    ];
    const everyRowBad = [row(0, { registration_number: null }), row(1, { registration_number: 'X@Y' })];
    const pages = stubFetch((url) => {
      const bin = url.searchParams.get('bin_iin');
      const rows = bin === BIN ? mixed : everyRowBad.map((r) => ({ ...r, bin_iin: OTHER_BIN }));
      return { status: 200, body: envelope(rows, 1, 100) };
    });
    const feed = new EOndirisRegistryFeed(connector(pages.fetch), async () => [BIN, OTHER_BIN]);
    const s = store(['accepted']);
    const worker = new EOndirisWorker({} as never, feed, s as never, {} as never);
    const log = vi.spyOn((worker as unknown as { logger: { log: (m: string) => void } }).logger, 'log');
    log.mockImplementation(() => undefined);
    const result = await worker.daily();
    expect(result).toEqual({
      state: 'processed',
      bins: 2,
      accepted: 1,
      changed: 0,
      rejected: 0,
      quarantined: 1,
      unavailable: 0,
      failed: 0,
      // Rows 0 and 4 share a key with other facts; row 1 has a bad number, row 2 none. Rows 3 and 5 are kept.
      skippedRows: 4,
      skippedReasons: {
        'registration_number/conflicting_registration': 2,
        'registration_number/identifier_format:№ 9/9 (A A)': 1,
        'registration_number/identifier_missing': 1,
      },
      clearedFields: 1,
      clearedReasons: { 'tnved_code_10/identifier_format:9-9': 1 },
      held: 0,
      quarantineReasons: {
        'registration_number/identifier_missing': 1,
        'registration_number/identifier_format:A@A': 1,
      },
    });
    const ingested = (s.ingest.mock.calls[0] as unknown[])[0] as {
      records: { facts: { registrationNumber: string } }[];
    };
    expect(ingested.records.map((r) => r.facts.registrationNumber)).toEqual(['1003', 'ҚР 05/№7']);
    expect(log).toHaveBeenCalledOnce();
    const line = String(log.mock.calls[0]![0]);
    expect(line).toContain('skippedRows=4 clearedFields=1');
    expect(line).toContain('skippedReasons={"registration_number/conflicting_registration":2');
    for (const leaked of [BIN, OTHER_BIN, 'secretvalue', 'KZ', 'Synthetic', '0101-00'])
      expect(JSON.stringify(result) + line).not.toContain(leaked);
  });

  it('all BINs unavailable is an unavailable day, not a finding; an unreadable BIN list too', async () => {
    const feed = new EOndirisRegistryFeed(
      { pull: async () => ({ kind: 'unavailable', reason: 'transport_error' }) } as EOndirisConnector,
      async () => [BIN, OTHER_BIN],
    );
    expect(await new EOndirisWorker({} as never, feed, store([]) as never, {} as never).daily()).toMatchObject({
      state: 'unavailable',
      bins: 2,
      unavailable: 2,
    });
    const broken = new EOndirisRegistryFeed({ pull: vi.fn() } as EOndirisConnector, async () => {
      throw new Error('db down');
    });
    expect(await new EOndirisWorker({} as never, broken, store([]) as never, {} as never).daily()).toMatchObject({
      state: 'unavailable',
      bins: 0,
    });
  });

  it('reads manufacturer BINs from the database and drops an invalid check digit', async () => {
    const query = vi.fn(async () => ({ rows: [{ bin: BIN }, { bin: '000000000011' }, { bin: OTHER_BIN }] }));
    expect(await eOndirisManufacturerBins({ query } as never)).toEqual([BIN, OTHER_BIN]);
    expect(String((query.mock.calls[0] as unknown[])[0])).toMatch(/manufacturer_profile[\s\S]*o\.type='manufacturer'/);
  });

  it('disabled by default: E_ONDIRIS_ENABLED=false keeps DisabledEOndirisFeedConnector', async () => {
    const base = {
      NODE_ENV: 'production',
      PUBLIC_URL: 'https://imbc.example',
      DATABASE_URL: 'postgresql://unused',
      S3_ENDPOINT: 'http://storage:9000',
      S3_ACCESS_KEY: 'unused',
      S3_SECRET_KEY: 'unused',
      OIDC_ISSUER: 'https://imbc.example/kc/realms/imbc',
      OIDC_CLIENT_SECRET: 'unused',
      KEYCLOAK_ADMIN_CLIENT_SECRET: 'unused',
      SESSION_SECRET: 'test-only-session-secret-with-32-characters',
    };
    expect(loadEnv(base)).toMatchObject({ E_ONDIRIS_ENABLED: false, E_ONDIRIS_BASE_URL: E_ONDIRIS_REGISTRY_FRONT_URL });
    expect(loadEnv({ ...base, E_ONDIRIS_ENABLED: 'true', E_ONDIRIS_BASE_URL: '' }).E_ONDIRIS_BASE_URL).toBe(
      E_ONDIRIS_REGISTRY_FRONT_URL,
    );
    expect(() => loadEnv({ ...base, E_ONDIRIS_ENABLED: 'yes' })).toThrow(/E_ONDIRIS_ENABLED/);
    expect(() => loadEnv({ ...base, E_ONDIRIS_BASE_URL: 'ftp://x.local/' })).toThrow(/E_ONDIRIS_BASE_URL/);
    const worker = new EOndirisWorker({} as never, new DisabledEOndirisFeedConnector(), {} as never, {} as never);
    expect(await worker.daily()).toEqual({ state: 'disabled', accepted: 0, rejected: 0 });
  });

  it('the daily schedule job outlives the walk and is not retried the same day', () => {
    const daily = SCHEDULES.find((s) => s.queue === QUEUES.eOndirisDaily)!;
    expect(daily.cron).toBe('0 4 * * *');
    expect(daily.job).toBe(E_ONDIRIS_DAILY_QUEUE_OPTIONS);
    expect(E_ONDIRIS_DAILY_QUEUE_OPTIONS.expireInSeconds).toBeGreaterThanOrEqual(3600);
  });
});

describe('e-Ondiris read when the profile is created (MAN-25)', () => {
  const PROFILE = '0193a1b2-0000-7000-8000-000000000001';
  const pool = (bin: string | null) => ({
    query: vi.fn(async (text: string) =>
      /FROM manufacturer_profile/.test(text)
        ? { rows: bin === null ? [] : [{ bin, organization_id: 'org-1' }] }
        : { rows: [] },
    ),
  });

  it('enqueues one job with only the profile id in the caller transaction', async () => {
    const send = vi.fn(async () => 'job');
    const queueDb = { executeSql: vi.fn() };
    await new EOndirisReadScheduler({ send } as never).requestInTransaction(queueDb, PROFILE);
    expect(send).toHaveBeenCalledWith(
      QUEUES.eOndirisProfileRead,
      { profileId: PROFILE },
      { db: queueDb, singletonKey: PROFILE },
    );
  });

  it('reads the BIN from the database, ingests the capture and always asks the outbox for the new profile', async () => {
    const pull = vi.fn(async (bin: string) => received(bin));
    const s = store(['accepted']);
    const p = pool(BIN);
    const worker = new EOndirisWorker(
      p as never,
      new DisabledEOndirisFeedConnector(),
      s as never,
      {} as never,
      {
        pull,
      } as EOndirisConnector,
    );
    expect(await worker.readProfile({ profileId: PROFILE })).toEqual({ state: 'accepted' });
    expect(pull).toHaveBeenCalledWith(BIN);
    const [, actor, callback] = s.ingest.mock.calls[0]! as unknown[];
    expect(actor).toEqual({ userId: null, organizationId: 'org-1' });
    const client = { query: vi.fn() };
    await (callback as (c: unknown, r: unknown) => Promise<void>)(client, {
      kind: 'accepted',
      bin: BIN,
      changed: [],
      inserted: 0,
    });
    expect(client.query).toHaveBeenCalledOnce();
  });

  it('a replay of an unchanged BIN still requests the accepted copy for the new profile', async () => {
    const p = pool(BIN);
    const worker = new EOndirisWorker(
      p as never,
      new DisabledEOndirisFeedConnector(),
      store(['replay']) as never,
      {} as never,
      {
        pull: async (bin: string) => received(bin),
      } as EOndirisConnector,
    );
    expect(await worker.readProfile({ profileId: PROFILE })).toEqual({ state: 'replay' });
    expect(p.query.mock.calls.some((call) => /INSERT INTO e_ondiris_profile_refresh/.test(String(call[0])))).toBe(true);
  });

  it('disabled, unknown profile and quarantined reads complete without retry; a transport failure retries', async () => {
    const disabled = new EOndirisWorker(
      pool(BIN) as never,
      new DisabledEOndirisFeedConnector(),
      store([]) as never,
      {} as never,
    );
    expect(await disabled.readProfile({ profileId: PROFILE })).toEqual({ state: 'disabled' });
    const missing = new EOndirisWorker(
      pool(null) as never,
      new DisabledEOndirisFeedConnector(),
      store([]) as never,
      {} as never,
    );
    expect(await missing.readProfile({ profileId: PROFILE })).toEqual({ state: 'skipped' });
    expect(await missing.readProfile({ profileId: 'not-a-uuid' })).toEqual({ state: 'skipped' });
    const quarantined = new EOndirisWorker(
      pool(BIN) as never,
      new DisabledEOndirisFeedConnector(),
      store([]) as never,
      {} as never,
      {
        pull: async () => ({ kind: 'quarantined', issues: [] }),
      } as EOndirisConnector,
    );
    expect(await quarantined.readProfile({ profileId: PROFILE })).toEqual({ state: 'quarantined' });
    const down = new EOndirisWorker(
      pool(BIN) as never,
      new DisabledEOndirisFeedConnector(),
      store([]) as never,
      {} as never,
      {
        pull: async () => ({ kind: 'unavailable', reason: 'rate_limited' }),
      } as EOndirisConnector,
    );
    await expect(down.readProfile({ profileId: PROFILE })).rejects.toThrow(
      'e-Ondiris profile read unavailable (rate_limited)',
    );
  });
});
