import { setTimeout as delay } from 'node:timers/promises';
import { checkBin } from '@imbc/contracts';
import { validateEOndirisCapture, type EOndirisCaptureResult, type EOndirisConnector } from './capture.js';

/**
 * Публичный реестр e-Ondiris `GET /awp-api/registry-front?page=&limit=&bin_iin=` (решение владельца 06.12.2026,
 * EXT-02, MAN-25). Авторизации нет. Одна capture — ВСЕ страницы одного БИН, склеенные до разбора
 * (`all_observed_bin_rows`): частичная копия не принимается. Тело ответа, контакты, URL и исходные ошибки fetch
 * не выходят из модуля: наружу — только `EOndirisCaptureResult` с кодом причины. Без БД и без логгера.
 */
export const E_ONDIRIS_REGISTRY_FRONT_URL = 'https://e-ondiris.gov.kz/awp-api/registry-front';

/** Сервер ограничивает страницу 100 строками: на `limit=500` и `limit=1000` он отвечает `meta.limit=100`. */
export const E_ONDIRIS_PAGE_LIMIT = 100;

export interface EOndirisRegistryFrontTiming {
  /** Один HTTP-запрос, включая чтение тела. */
  requestTimeoutMs: number;
  /** Пауза между началами запросов: последовательный обход не чаще ~1,4 запроса в секунду. */
  minIntervalMs: number;
  /** Всего попыток одной страницы при 429, 5xx, таймауте и сетевом сбое. */
  maxAttempts: number;
  /** Первая пауза повтора; дальше удваивается. `Retry-After` сервера учитывается, но не больше maxRetryDelayMs. */
  retryDelayMs: number;
  maxRetryDelayMs: number;
}

export const E_ONDIRIS_DEFAULT_TIMING: EOndirisRegistryFrontTiming = {
  requestTimeoutMs: 20_000,
  minIntervalMs: 700,
  maxAttempts: 4,
  retryDelayMs: 2_000,
  maxRetryDelayMs: 60_000,
};

/** 250 страниц × 100 = 25 000 строк — та же граница, что у `parseEOndirisRows`. */
const MAX_PAGES = 250;
/** Страница из 100 строк — около 160 КБ; больше этого тело не читается. */
const MAX_BODY_BYTES = 8 * 1024 * 1024;

type PageFailure = Extract<EOndirisCaptureResult, { kind: 'unavailable' | 'quarantined' }>;
type Page = { rows: unknown[]; total: number; page: number; limit: number; totalPages: number; hasNextPage: boolean };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const envelope = (field: string): PageFailure => ({
  kind: 'quarantined',
  issues: [{ row: null, field, code: 'envelope_invalid' }],
});
const unavailable = (reason: 'rate_limited' | 'transport_error' | 'no_response'): PageFailure => ({
  kind: 'unavailable',
  reason,
});

/** Тело не длиннее MAX_BODY_BYTES; null — длиннее (поток прерывается). */
async function readLimited(res: Response): Promise<string | null> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    await res.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      chunks.length = 0;
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** `Retry-After` в секундах или HTTP-дате; иное — null. */
function retryAfterMs(res: Response, now: number): number | null {
  const value = res.headers.get('retry-after');
  if (value === null) return null;
  if (/^\d+$/.test(value.trim())) return Number(value.trim()) * 1000;
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

export class EOndirisRegistryFrontConnector implements EOndirisConnector {
  readonly #base: URL;
  readonly #fetch: typeof fetch;
  readonly #timing: EOndirisRegistryFrontTiming;
  readonly #now: () => Date;
  readonly #sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Начало последнего запроса: общий темп для суточного обхода и чтений при создании профиля в одном worker. */
  #lastRequestAt = Number.NEGATIVE_INFINITY;

  constructor(
    opts: {
      baseUrl?: string;
      fetch?: typeof fetch;
      timing?: Partial<EOndirisRegistryFrontTiming>;
      now?: () => Date;
      sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
    } = {},
  ) {
    this.#base = new URL(opts.baseUrl ?? E_ONDIRIS_REGISTRY_FRONT_URL);
    if (this.#base.protocol !== 'https:' && this.#base.protocol !== 'http:')
      throw new Error('e-Ondiris base URL must be http(s)');
    // Тесты не обращаются к настоящему реестру: только заглушка fetch.
    const host = this.#base.hostname.replace(/\.$/, '');
    if (process.env.VITEST && !opts.fetch && (host === 'e-ondiris.gov.kz' || host.endsWith('.e-ondiris.gov.kz')))
      throw new Error('e-Ondiris base URL is not allowed under the test runner: use a fetch stub');
    this.#fetch = opts.fetch ?? fetch;
    this.#timing = { ...E_ONDIRIS_DEFAULT_TIMING, ...opts.timing };
    this.#now = opts.now ?? (() => new Date());
    this.#sleep = opts.sleep ?? ((ms, signal) => delay(ms, undefined, { signal }));
  }

  /**
   * Все строки БИН — одна capture (MAN-25). `observedAt` — начало чтения БИН, до первой страницы.
   * Расхождение `meta.total` с числом строк, смена `total` или `limit` между страницами, неверный конверт —
   * quarantined; сбой транспорта после повторов — unavailable. Пустой `data` при `total=0` — законный ответ
   * «реестр не знает БИН»: capture без строк.
   */
  async pull(bin: string, signal?: AbortSignal): Promise<EOndirisCaptureResult> {
    if (typeof bin !== 'string' || !/^\d{12}$/.test(bin))
      return { kind: 'quarantined', issues: [{ row: null, field: 'bin_iin', code: 'identifier_format' }] };
    if (!checkBin(bin).valid)
      return { kind: 'quarantined', issues: [{ row: null, field: 'bin_iin', code: 'bin_check_digit' }] };
    const observedAt = this.#now().toISOString();
    const rows: unknown[] = [];
    let first: Page | null = null;
    for (let page = 1; ; page++) {
      if (page > MAX_PAGES)
        return { kind: 'quarantined', issues: [{ row: null, field: 'data', code: 'capture_too_large' }] };
      const result = await this.#page(bin, page, signal);
      if ('kind' in result) return result;
      if (result.page !== page) return envelope('meta.page');
      if (first === null) {
        first = result;
        if (result.total > MAX_PAGES * E_ONDIRIS_PAGE_LIMIT)
          return { kind: 'quarantined', issues: [{ row: null, field: 'data', code: 'capture_too_large' }] };
      } else if (result.total !== first.total || result.limit !== first.limit) {
        // Реестр изменился во время чтения: склейка страниц разных состояний не принимается.
        return { kind: 'quarantined', issues: [{ row: null, field: 'meta.total', code: 'total_mismatch' }] };
      }
      if (result.rows.length > result.limit) return envelope('data');
      rows.push(...result.rows);
      if (rows.length > first.total)
        return { kind: 'quarantined', issues: [{ row: null, field: 'meta.total', code: 'total_mismatch' }] };
      if (rows.length === first.total) break;
      // Строк меньше total, а страниц больше нет: неполная копия.
      if (result.rows.length === 0 || !result.hasNextPage || page >= result.totalPages)
        return { kind: 'quarantined', issues: [{ row: null, field: 'meta.total', code: 'total_mismatch' }] };
    }
    return validateEOndirisCapture(rows, {
      bin,
      observedAt,
      provenance: 'provider',
      coverage: 'all_observed_bin_rows',
    });
  }

  /** Одна страница с повторами на 429, 5xx, таймауте и сетевом сбое. */
  async #page(bin: string, page: number, signal?: AbortSignal): Promise<Page | PageFailure> {
    let last: 'rate_limited' | 'transport_error' = 'transport_error';
    let wait = 0;
    for (let attempt = 1; attempt <= this.#timing.maxAttempts; attempt++) {
      if (attempt > 1) {
        try {
          await this.#sleep(wait, signal);
        } catch {
          return unavailable('transport_error');
        }
      }
      if (signal?.aborted) return unavailable('transport_error');
      await this.#pace(signal);
      if (signal?.aborted) return unavailable('transport_error');
      const backoff = Math.min(this.#timing.retryDelayMs * 2 ** (attempt - 1), this.#timing.maxRetryDelayMs);
      let res: Response;
      let text: string | null;
      try {
        const url = new URL(this.#base);
        url.searchParams.set('page', String(page));
        url.searchParams.set('limit', String(E_ONDIRIS_PAGE_LIMIT));
        url.searchParams.set('bin_iin', bin);
        const timeout = AbortSignal.timeout(this.#timing.requestTimeoutMs);
        res = await this.#fetch(url, {
          method: 'GET',
          headers: { accept: 'application/json' },
          redirect: 'error',
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        if (res.status === 429 || res.status >= 500) {
          await res.body?.cancel().catch(() => undefined);
          last = res.status === 429 ? 'rate_limited' : 'transport_error';
          const hinted = retryAfterMs(res, Date.now());
          wait = Math.min(Math.max(hinted ?? 0, backoff), this.#timing.maxRetryDelayMs);
          continue;
        }
        text = await readLimited(res);
      } catch {
        // Таймаут или сеть; исходная ошибка не выходит (в ней может быть URL).
        if (signal?.aborted) return unavailable('transport_error');
        last = 'transport_error';
        wait = backoff;
        continue;
      }
      if (res.status < 200 || res.status >= 300) return unavailable('transport_error');
      if (text === null)
        return { kind: 'quarantined', issues: [{ row: null, field: 'data', code: 'capture_too_large' }] };
      return this.#parse(text);
    }
    return unavailable(last);
  }

  #parse(text: string): Page | PageFailure {
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return envelope('body');
    }
    if (!isObject(body)) return envelope('body');
    // success=false — отказ реестра, а не ответ «БИН не найден»: не находка, копия не меняется.
    if (body.success === false) return unavailable('no_response');
    if (body.success !== true) return envelope('success');
    if (!Array.isArray(body.data)) return envelope('data');
    const meta = body.meta;
    if (!isObject(meta)) return envelope('meta');
    const { total, page, limit, totalPages, hasNextPage } = meta;
    if (!count(total)) return envelope('meta.total');
    if (!count(page) || page < 1) return envelope('meta.page');
    if (!count(limit) || limit < 1) return envelope('meta.limit');
    if (!count(totalPages)) return envelope('meta.totalPages');
    if (typeof hasNextPage !== 'boolean') return envelope('meta.hasNextPage');
    return { rows: body.data, total, page, limit, totalPages, hasNextPage };
  }

  async #pace(signal?: AbortSignal): Promise<void> {
    const gap = this.#lastRequestAt + this.#timing.minIntervalMs - Date.now();
    if (gap > 0) await this.#sleep(gap, signal).catch(() => undefined);
    this.#lastRequestAt = Date.now();
  }
}
