import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { qaLoginPolicy } from './qa-target.mjs';

const cleanType = (e) => (e?.code === 'ERR_ASSERTION' ? 'assertion' : e?.name || 'error');
const timeoutError = () => Object.assign(new Error('Cabinet route deadline exceeded'), { name: 'TimeoutError' });
const problemSelector =
  '[data-slot=alert][class*="text-destructive"], .error-retry[role=alert], [role=alert].text-destructive';
const readySelector = {
  '/profile': 'dl dd',
  '/account': 'dl dd',
  // The same filter is present both for an empty inbox and once real items have rendered.
  '/manufacturer/requests': '[data-slot="select-trigger"]',
};

// Match the visible screen to this response. A correct HTTP status and a page title do not prove rendering.
async function screenMarkers(api, pathname, data) {
  if (!['/api/v1/dashboard/overview', '/api/v1/lps/operator/projects', '/api/v1/catalog/search'].includes(api))
    return { selectors: [readySelector[pathname] ?? 'h1'] };
  const dto = await data.json();
  assert(Number.isSafeInteger(dto?.total) && dto.total >= 0);
  if (api === '/api/v1/dashboard/overview')
    return { selectors: ['[data-screen="OP-01"] #kpi-manufacturers'], count: dto.total };
  assert(Array.isArray(dto.items) && dto.items.length <= dto.total);
  // Cabinet navigation opens the unfiltered first page.
  assert.equal(dto.items.length === 0, dto.total === 0);
  const lps = api === '/api/v1/lps/operator/projects',
    area = lps ? '#op04-data-container' : '[data-screen="OP-02"]';
  const summary = lps ? '#view-op04 #op04-kpi-strip' : area + ' #catalogue-page-size';
  const scope = lps ? 'op04' : 'catalogue';
  if (!dto.items.length)
    return { selectors: [summary, area + ' .empty-state [data-fa="reset-filters"][data-fv="' + scope + '"]'] };
  const id = lps ? dto.items[0]?.id : dto.items[0]?.profileId;
  assert(typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id));
  const item = lps
    ? area + ' :is([data-open-lps="' + id + '"],[data-card-key="lps:' + id + '"])'
    : area + ' a[href^="/companies/' + id + '"]';
  return { selectors: [summary, item] };
}

export async function checkCabinetRoute({ page, base, path, api, nav, staging, timeoutMs }) {
  const target = new URL(path, base);
  // One absolute deadline covers navigation, the real response body, and DOM readiness. No per-phase extension.
  const maximum = qaLoginPolicy(staging).navigationTimeout;
  if (timeoutMs !== undefined) assert(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= maximum);
  const started = performance.now(),
    deadline = started + (timeoutMs ?? maximum);
  function remaining() {
    const ms = Math.ceil(deadline - performance.now());
    if (ms <= 0) throw timeoutError();
    return ms;
  }
  async function within(promise) {
    let timer;
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(timeoutError()), remaining());
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  const record = {
    path,
    api,
    assertions: [],
    documentStatus: null,
    dataRequested: false,
    dataStatus: null,
    failedApi: [],
    pageErrors: 0,
    passed: false,
  };
  let committed = false,
    phase = 'navigation';
  const current = new WeakSet(),
    pending = new Map(),
    firstData = Promise.withResolvers();
  const onFrame = (frame) => {
    if (frame === page.mainFrame()) committed = frame.url() === target.href;
  };
  const onRequest = (request) => {
    if (!committed || request.isNavigationRequest() || request.frame() !== page.mainFrame()) return;
    const u = new URL(request.url());
    if (u.origin !== base || !u.pathname.startsWith('/api/')) return;
    current.add(request);
    pending.set(request, Promise.withResolvers());
    if (u.pathname === api && request.method() === 'GET') record.dataRequested = true;
  };
  const onResp = (response) => {
    const request = response.request();
    if (!current.has(request)) return; // A late response from a previous document cannot pass this route.
    const u = new URL(response.url());
    if (response.status() >= 400)
      record.failedApi.push({ path: u.pathname.replace(/[a-f0-9-]{36}/gi, ':id'), status: response.status() });
    if (u.pathname === api && request.method() === 'GET' && record.dataStatus === null) {
      record.dataStatus = response.status();
      firstData.resolve(response);
    }
  };
  const onEnd = (request) => {
    pending.get(request)?.resolve();
    pending.delete(request);
  };
  const onError = () => {
    if (committed) record.pageErrors++;
  };
  const events = [
    ['framenavigated', onFrame],
    ['request', onRequest],
    ['response', onResp],
    ['requestfinished', onEnd],
    ['requestfailed', onEnd],
    ['pageerror', onError],
  ];
  for (const [event, handler] of events) page.on(event, handler);
  try {
    // Register listeners first; always settle navigation before attempting another route.
    const document = await page.goto(target.href, { waitUntil: 'commit', timeout: remaining() });
    record.documentStatus = document?.status() ?? null;
    assert.equal(record.documentStatus, 200);
    assert(committed);
    phase = 'api-response';
    const data = await within(firstData.promise);
    phase = 'api-status';
    assert.equal(record.dataStatus, 200);
    phase = 'api-body';
    assert.equal(await within(data.finished()), null);
    record.assertions.push('api');
    phase = 'api-shape';
    const markers = await within(screenMarkers(api, target.pathname, data));
    phase = 'render';
    // A polling page need not become globally idle. Wait for actual content or an explicit rendered error.
    await page.waitForFunction(
      ([{ selectors, count }, problem]) => {
        const main = document.querySelector('#main-content');
        const visible = (el) => !!el?.getClientRects().length;
        if (Array.from(main?.querySelectorAll(problem) ?? []).some(visible)) return true;
        if (
          !visible(main?.querySelector('h1')) ||
          !selectors.every((s) => Array.from(main.querySelectorAll(s)).some(visible))
        )
          return false;
        if (count === undefined) return true;
        const label = main.querySelector(selectors[0]).textContent.trim();
        return /^[0-9][0-9,\s]*$/.test(label) && Number(label.replace(/[,\s]/g, '')) === count;
      },
      [markers, problemSelector],
      { timeout: remaining() },
    );
    const main = page.locator('#main-content');
    assert.equal(await main.locator(problemSelector).count(), 0);
    assert((await main.innerText({ timeout: remaining() })).trim().length > 0);
    assert.equal(new URL(page.url()).pathname, target.pathname);
    if (nav.includes(target.pathname)) {
      const active = page.locator('.top-nav-tab[aria-current="page"]');
      assert.equal(await active.count(), 1);
      assert.equal(await active.getAttribute('href', { timeout: remaining() }), target.pathname);
    }
    // Include the requests the screen has already started, without waiting on the next polling cycle.
    phase = 'render-requests';
    await within(Promise.all([...pending.values()].map((v) => v.promise)));
    assert.equal(await main.locator(problemSelector).count(), 0);
    assert.equal(record.pageErrors, 0);
    assert.deepEqual(record.failedApi, []);
    record.assertions.push('rendered');
    record.passed = true;
  } catch (e) {
    record.failure = cleanType(e);
    record.failurePhase = phase;
  } finally {
    for (const [event, handler] of events) page.off(event, handler);
    record.elapsedMs = Math.round(performance.now() - started);
  }
  return record;
}
