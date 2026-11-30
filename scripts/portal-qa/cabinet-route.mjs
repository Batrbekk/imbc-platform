import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { matchesMatrixGet } from './public-cases/cabinet-matrix.mjs';
import { qaLoginPolicy } from './qa-target.mjs';
import { assertRoleMenu } from './cabinet-navigation.mjs';

const cleanType = (e) => (e?.code === 'ERR_ASSERTION' ? 'assertion' : e?.name || 'error');
const timeoutError = () => Object.assign(new Error('Cabinet route deadline exceeded'), { name: 'TimeoutError' });
const problemSelector =
  '[data-slot=alert][class*="text-destructive"], .error-retry[role=alert], [role=alert].text-destructive';
// GEN-08, NFR-11: each legacy screen must render a node gated on its own query result.
const resultNodes = {
  'v1/reviews/queue': 'reviews',
  'v1/reviews/assignment-queue': 'reviews',
  'v1/lps/entries': 'lps-entries',
  'v1/lps/dashboard': 'lps-dashboard',
  'v1/lps/companies': 'lps-companies',
  'v1/site-survey-requests': 'survey-count',
  'v1/audit': 'audit',
  'v1/lps/audit': 'audit',
  'v1/admin/nda/versions': 'nda-versions',
  'v1/imbc/nda/versions': 'nda-versions',
  'v1/operator/imbc-requests': 'requests-operator-imbc',
  'v1/operator/manufacturer-requests': 'requests-operator-manufacturer',
  'v1/manufacturer/operator-requests': 'requests-manufacturer-manufacturer',
  'v1/imbc/imbc-requests': 'requests-staff-imbc',
  'v1/imbc/operator-requests': 'requests-staff-manufacturer',
  'v1/imbc/request-reconciliation': 'requests-reconciliation',
  'v1/admin/accounts': 'admin-accounts',
  'v1/imbc/forecast/versions': 'admin-forecast-versions',
  'v1/admin/migration-invitations': 'admin-migration-invitations',
  'v1/help':'role-help', 'v1/admin/help':'admin-help',
  'v1/news': 'news-feed',
  'v1/admin/news': 'admin-news',
  'v1/imbc/forecast': 'forecast-staff',
  'v1/forecast': 'forecast-manufacturer',
  'v1/staff/technical-requirements': 'technical-requirements-staff',
  'v1/technical-requirements': 'technical-requirements-manufacturer',
  'v1/imbc/technical-requirements/products': 'admin-technical-requirements',
};

// Compare the response to the visible page. Unknown routes have no default "ready" condition.
async function screenMarkers(api, pathname, data, selector) {
  const key = api.slice('/api/'.length);
  if(key==='v1/admin/portal/overview'){
    const d=await data.json();assert.equal(pathname,'/admin/overview');
    for(const key of ['activeUsers','organizations','events24h'])assert(Number.isSafeInteger(d.metrics[key])&&d.metrics[key]>=0);
    return {selectors:['[data-overview-lead] .admin-kpis[data-account-count="'+d.metrics.activeUsers+'"][data-organization-count="'+d.metrics.organizations+'"][data-events-count="'+d.metrics.events24h+'"]','[data-admin-integrations]']};
  }
  if(key==='v1/admin/portal/manufacturers'){const d=await data.json();assert.equal(pathname,'/admin/catalog');assert(Array.isArray(d.items)&&Number.isInteger(d.total)&&d.total>=d.items.length);return {selectors:['[data-screen="ADM-03"][data-register-total="'+d.total+'"]']};}
  if(key==='v1/admin/portal/operators'){const d=await data.json();assert.equal(pathname,'/admin/system');assert(Array.isArray(d.items)&&d.items.every(o=>o.type==='operator'));return {selectors:['[data-screen="ADM-05"] [data-cabinet-result="admin-operator-list"][data-total="'+d.items.length+'"]']};}
  if(key==='v1/sme/overview'){
    assert.equal(pathname,'/imbc/overview');
    const d=await data.json(),area='[data-screen="SME-01"]',selectors=[area+' [data-overview-lead]'];
    const labels={free:'/reviews?tab=free',mine:'/reviews?tab=mine',pendingDiligence:'/imbc/due-diligence/tasks?status=pending',unanswered:'/imbc/requests?direction=incoming&status=open'};
    for(const [field,to] of Object.entries(labels)){assert(Number.isInteger(d[field])&&d[field]>=0);selectors.push(area+' [data-sme-selection="'+to+'"][data-count="'+d[field]+'"]');}
    assert(Array.isArray(d.upcoming)&&Array.isArray(d.recent));return {selectors};
  }
  if(key==='v1/sme/tasks'||key==='v1/admin/sme-tasks'){
    const admin=key.includes('/admin/');assert.equal(pathname,admin?'/admin/reviews':'/reviews');
    const d=await data.json(),area='[data-screen="'+(admin?'ADM':'SME')+'-TASKS"]',selectors=[area+' .task-tabs',area+' .task-filters'];
    assert(Array.isArray(d.items)&&Number.isInteger(d.total)&&d.total>=d.items.length);
    if(d.items.length){for(const row of d.items){assert(/^[a-f0-9-]{36}$/i.test(row.id));selectors.push(area+' [data-task-id="'+row.id+'"]');}}
    else selectors.push(area+' .empty-state');return {selectors};
  }
  if(key==='v1/portal-diligence/journal'){
    assert.equal(pathname,'/imbc/due-diligence');const d=await data.json();assert(Array.isArray(d.items)&&Number.isSafeInteger(d.total)&&d.total>=d.items.length);
    const journalCounts={};for(const k of ['reports','lowRisk','otherRisk','pendingRequests']){assert(Number.isSafeInteger(d.summary[k])&&d.summary[k]>=0);journalCounts[k]=d.summary[k]}
    return {selectors:['[data-screen="SME-04"][data-journal-total="'+d.total+'"]'],journalCounts};
  }
  if(key==='v1/portal-diligence/tasks'){assert.equal(pathname,'/imbc/due-diligence/tasks');const d=await data.json();assert(Number.isInteger(d.total)&&d.total>=0);return {selectors:['[data-screen="SME-DD-TASKS"][data-queue-total="'+d.total+'"]']};}
  if (key==='v1/profiles/own/portal/preview') {
    assert.equal(pathname,'/manufacturer/preview');
    const dto=await data.json();
    const uuid=/^[0-9a-f]{8}-[0-9a-f-]{27}$/i;
    assert(uuid.test(dto.profileId) && uuid.test(dto.accountId) && uuid.test(dto.organizationId));
    assert.equal(typeof dto.published,'boolean'); assert(typeof dto.organizationName==='string' && dto.organizationName.length>0);
    const kinds=['main_information','personnel','products','production','certificates','documents','contacts'];
    assert(dto.sections && Object.keys(dto.sections).every(kind=>kinds.includes(kind)));
    const area='[data-screen="MFR-PREVIEW"][data-preview-profile="'+dto.profileId+'"][data-published="'+dto.published+'"]';
    return {selectors:[area+' [data-manufacturer-preview] a[href="/profile"]',...kinds.map(kind=>area+' #preview-'+kind+' h2')]};
  }
  if(key==='v1/profiles/own/portal'){
    const dto=await data.json();
    assert(['draft','under_review','needs_revision','verified','pending_changes'].includes(dto.lifecycle));
    assert.equal(typeof dto.currentNdaAccepted,'boolean');
    assert.equal(dto.expanded,['verified','pending_changes'].includes(dto.lifecycle));
    if(pathname==='/manufacturer/development')return {selectors:dto.expanded?['[data-screen="MFR-DEVELOPMENT"] .mfr-dev-tier','[data-screen="MFR-DEVELOPMENT"] #mfr-freshness']:['[data-cabinet-result="manufacturer-limited"] a[href="/manufacturer/overview"]']};
    assert.equal(pathname,'/manufacturer/overview');
    const area='[data-screen="MFR-01"][data-lifecycle="'+dto.lifecycle+'"]';
    return {selectors:[area+' [data-manufacturer-status] [role="progressbar"]',area+(dto.expanded?' [data-manufacturer-waiting]':' [data-fa="manufacturer-section"]')]};
  }
  if (key === 'v1/audit/director/events') {
    const dto = await data.json();
    assert(Number.isSafeInteger(dto.total) && dto.total >= 0 && dto.summary?.entries === dto.total && Array.isArray(dto.items));
    if (selector?.includes('ADM-06')) {
      const area='[data-screen="ADM-06"] [data-cabinet-result="admin-audit"]';
      const selectors=[area];
      if(dto.items.length){assert.match(dto.items[0].id,/^[a-f0-9-]{36}$/i);selectors.push(area+' [data-fa="admin-audit-detail"][data-fv="'+dto.items[0].id+'"]');}
      return {selectors};
    }
    const area='[data-screen="GD-audit"]', selectors=[area+' [data-audit-kpi="entries"] .kpi-value'];
    const id=dto.items[0]?.id;
    if (dto.items.length) { assert(typeof id==='string' && /^[0-9a-f-]{36}$/i.test(id)); selectors.push(area+' [data-fa="director-audit-detail"][data-fv="'+id+'"]'); }
    else selectors.push(area+' [data-cabinet-result="director-audit"] .empty-state');
    return {selectors, count:dto.total};
  }
  if (key === 'v1/notifications/feed') {
    const dto=await data.json();
    assert(Array.isArray(dto.items) && Number.isInteger(dto.total) && Number.isInteger(dto.unread) && dto.unread<=dto.total);
    const area='[data-cabinet-result="personal-notices"]', selectors=[area];
    for(const item of dto.items){assert(/^[a-f0-9-]{36}$/i.test(item.id));selectors.push(area+' [data-notification-id="'+item.id+'"]');}
    return {selectors};
  }
  if(key==='v1/notifications/settings') {
    const dto=await data.json();assert(Array.isArray(dto.items)&&dto.items.length>0);
    const portalSelectors=dto.items.map(p=>{assert.match(p.category,/^[a-zA-Z_]+$/);return '[data-panel-kind="notification-settings"] [data-notification-event="'+p.category+'"]';});
    return {selectors:['[data-cabinet-result="personal-notices"]'],portalSelectors};
  }
  if(key.startsWith('v1/profiles/own/sections/')) {
    const kind=key.slice('v1/profiles/own/sections/'.length);assert(['main_information','contacts','personnel','products','production','certificates','documents'].includes(kind));
    const dto=await data.json();assert(dto.kind===kind&&dto.data&&Number.isSafeInteger(dto.editVersion));
    return {selectors:['#manufacturer-profile-active[data-profile-section="'+kind+'"] #mfr-profile-section-form']};
  }
  if(key==='v1/imbc/forecast/editions'||key==='v1/admin/nda/documents') {
    const d=await data.json();assert(Array.isArray(d.items)&&Number.isSafeInteger(d.total)&&d.total>=d.items.length);
    return {selectors:['[data-publication="'+(key==='v1/admin/nda/documents'?'nda':'forecast')+'"] .pub-section']};
  }
  if(key==='v1/admin/portal/settings') {
    const d=await data.json();assert(Number.isInteger(d.idleMinutes)&&d.idleMinutes>=5&&d.idleMinutes<=30&&Number.isInteger(d.version));return {selectors:['#admin-settings-form #admin-idle']};
  }
  if (key === 'v1/help' || key === 'v1/admin/help') {
    const dto = await data.json();
    assert(Array.isArray(dto.items) && (dto.supportEmail === null || typeof dto.supportEmail === 'string'));
    const selectors = ['[data-cabinet-result="'+resultNodes[key]+'"]'];
    if (key === 'v1/help') {
      if (dto.items.length) {
        const first = dto.items[0]; assert(typeof first.id === 'string' && /^[0-9a-f-]{36}$/i.test(first.id) && typeof first.title === 'string');
        selectors.push('#help-question-'+first.id);
      } else selectors.push('.help-faq-card .empty-state');
    } else {
      assert(Number.isSafeInteger(dto.contactVersion) && dto.contactVersion >= 0);
      selectors.push(dto.items.length ? '.editorial-title' : '.empty-state');
    }
    return {selectors};
  }
  if (Object.hasOwn(resultNodes, key)) return { selectors: ['[data-cabinet-result="' + resultNodes[key] + '"]'] };
  if (key==='auth/me' && pathname==='/account') {const dto=await data.json();assert(typeof dto.user?.email==='string' && typeof dto.user.role==='string');return {selectors:['[data-cabinet-result="personal-account"][data-account-role="'+dto.user.role+'"]']}}
  if (key === 'v1/profiles/own' && pathname === '/profile')
    return { selectors: ['dl dd'] };
  if (key === 'v1/dashboard') {
    const dto = await data.json();
    assert(Number.isSafeInteger(dto?.total) && dto.total >= 0);
    return { selectors: ['[data-cabinet-result="dashboard-total"]'], count: dto.total };
  }
  if (key === 'v1/inquiries') {
    const dto = await data.json();
    const role = pathname.startsWith('/manufacturer/')
      ? 'manufacturer'
      : pathname.startsWith('/imbc/')
        ? 'expert'
        : 'operator';
    const area = '[data-inbox-role="' + role + '"]';
    assert(
      Number.isSafeInteger(dto.total) && dto.total >= 0 && Array.isArray(dto.items) && dto.items.length <= dto.total,
    );
    const count = dto.kpis?.all;
    assert(Number.isSafeInteger(count) && count >= 0);
    const first = dto.items[0]?.id;
    if (dto.items.length) assert(typeof first === 'string' && /^[a-f0-9-]{36}$/i.test(first));
    return {
      selectors: [
        area + ' [data-fa="request-kpi"][data-fv="all"] strong',
        area +
          (first
            ? ' [data-fa="request-detail"][data-fv="' + first + '"]'
            : ' .requests-table-card .empty-state [data-fa="reset-filters"]'),
      ],
      count,
    };
  }
  if (key === 'v1/catalog/subscriptions/workspace' || key === 'v1/catalog/subscriptions/history') {
    const dto = await data.json(),
      area = '[data-screen="OP-06"] [data-cabinet-result="catalog-subscriptions"]';
    assert(
      Number.isSafeInteger(dto.total) && dto.total >= 0 && Array.isArray(dto.items) && dto.items.length <= dto.total,
    );
    const id = dto.items[0]?.id;
    if (id) assert.match(id, /^[a-f0-9-]{36}$/i);
    return { selectors: [area, id ? area + ' [data-fv="' + id + '"]' : area + ' .empty-state'] };
  }
  const dictionary = /^v1\/dictionaries\/(certificate_type|region)\/entries$/.exec(key);
  if (dictionary) {
    const dto = await data.json();
    assert.equal(dto?.dictionary?.code, dictionary[1]);
    assert(Array.isArray(dto.items));
    if (!dto.items.length) return { selectors: ['[role=tabpanel] [data-slot="empty"]'] };
    // Match without interpolating an arbitrary dictionary code into a CSS selector.
    assert(typeof dto.items[0].code === 'string');
    return { selectors: ['[role=tabpanel] [data-entry]'], entryCode: dto.items[0].code };
  }
  assert(
    ['v1/dashboard/overview', 'v1/lps/operator/projects', 'v1/lps/observer/projects', 'v1/lps/director/projects', 'v1/catalog/search'].includes(key),
    'Unknown cabinet data contract',
  );
  const dto = await data.json();
  assert(Number.isSafeInteger(dto?.total) && dto.total >= 0);
  if (api === '/api/v1/dashboard/overview')
    return { selectors: ['[data-screen="OP-01"] #kpi-manufacturers'], count: dto.total };
  assert(Array.isArray(dto.items) && dto.items.length <= dto.total);
  // Cabinet navigation opens the unfiltered first page.
  assert.equal(dto.items.length === 0, dto.total === 0);
  const lps = /^v1\/lps\/(operator|observer|director)\/projects$/.test(key),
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

export async function checkCabinetRoute({ page, base, path, api, nav, staging, timeoutMs, directorSummary = false, selector, params = {}, also = [] }) {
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
    firstData = Promise.withResolvers(),
    executiveData = directorSummary ? Promise.withResolvers() : null,
    additional = new Map(also.filter(p=>p!=='/api/v1/dashboard/director-summary').map(p=>[p,Promise.withResolvers()]));
  const matches = (u) => matchesMatrixGet(u,api,params) && !(api==='/api/v1/sme/tasks' && u.searchParams.get('limit')==='1');
  const onFrame = (frame) => {
    if (frame === page.mainFrame()) committed = frame.url() === target.href;
  };
  const onRequest = (request) => {
    if (!committed || request.isNavigationRequest() || request.frame() !== page.mainFrame()) return;
    const u = new URL(request.url());
    if (u.origin !== base || !u.pathname.startsWith('/api/')) return;
    current.add(request);
    pending.set(request, Promise.withResolvers());
    if (matches(u) && request.method() === 'GET') record.dataRequested = true;
  };
  const onResp = (response) => {
    const request = response.request();
    if (!current.has(request)) return; // A late response from a previous document cannot pass this route.
    const u = new URL(response.url());
    if (response.status() >= 400)
      record.failedApi.push({ path: u.pathname.replace(/[a-f0-9-]{36}/gi, ':id'), status: response.status() });
    if (request.method()==='GET') for (const [endpoint, deferred] of additional) if(matchesMatrixGet(u,endpoint)) deferred.resolve(response);
    if (executiveData && u.pathname === '/api/v1/dashboard/director-summary' && request.method() === 'GET')
      executiveData.resolve(response);
    if (matches(u) && request.method() === 'GET' && record.dataStatus === null) {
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
    const markers = await within(screenMarkers(api, target.pathname, data, selector));
    if(selector) {
      if(api==='/api/v1/notifications/settings')markers.portalSelectors.push(selector);
      else markers.selectors.push(selector);
    }
    for(const [path, deferred] of additional){
      const resp=await within(deferred.promise);assert.equal(resp.status(),200);assert.equal(await within(resp.finished()),null);
      if(path==='/api/v1/dashboard/overview'){const d=await within(resp.json());assert(Number.isSafeInteger(d.total)&&d.total>=0);markers.summaryTotal=d.total;}
      if(path==='/api/v1/admin/portal/manufacturers?state=archived'){const d=await within(resp.json());assert(Array.isArray(d.items)&&Number.isSafeInteger(d.total)&&d.total>=d.items.length);markers.archivedTotal=d.total;}
      record.assertions.push('secondary-api');
    }
    if (executiveData) {
      phase = 'director-summary-response';
      const response = await within(executiveData.promise);
      assert.equal(response.status(), 200);
      assert.equal(await within(response.finished()), null);
      const dto = await within(response.json());
      assert(Number.isSafeInteger(dto?.verification?.total) && dto.verification.total >= 0);
      markers.directorTotal = dto.verification.total;
      record.assertions.push('director-summary-api');
    }
    phase = 'render';
    // A polling page need not become globally idle. Wait for actual content or an explicit rendered error.
    await page.waitForFunction(
      ([{ selectors, count, entryCode, directorTotal, journalCounts, portalSelectors, summaryTotal, archivedTotal }, problem]) => {
        const main = document.querySelector('#main-content');
        const visible = (el) => !!el?.getClientRects().length;
        if (Array.from(main?.querySelectorAll(problem) ?? []).some(visible)) return true;
        if (
          !visible(main?.querySelector('h1')) ||
          !selectors.every((s) => Array.from(main.querySelectorAll(s)).some(visible))
        )
          return false;
        if(portalSelectors && !portalSelectors.every(s=>Array.from(document.querySelectorAll('#final-overlay '+s)).some(visible)))return false;
        if(archivedTotal!==undefined){const el=main.querySelector('[data-admin-archived]');if(archivedTotal?(!visible(el)||el.dataset.total!==String(archivedTotal)):visible(el))return false;}
        if(summaryTotal!==undefined){const el=main.querySelector('#kpi-manufacturers[data-cabinet-result=dashboard-total]');if(!visible(el)||Number(el.textContent.replace(/[,\s]/g,''))!==summaryTotal)return false;}
        if (
          entryCode !== undefined &&
          !Array.from(main.querySelectorAll('[role=tabpanel] [data-entry]')).some(
            (el) => visible(el) && el.getAttribute('data-entry') === entryCode,
          )
        )
          return false;
        if (directorTotal !== undefined) {
          const metric = main.querySelector('[data-cabinet-result="director-verification-total"]');
          if (!visible(metric)) return false;
          const value = metric.textContent.trim();
          if (!/^[0-9][0-9,\s]*$/.test(value) || Number(value.replace(/[,\s]/g, '')) !== directorTotal) return false;
        }
        if (journalCounts) for(const [key,num] of Object.entries(journalCounts)){
          const cell=main.querySelector('[data-journal-stat="'+key+'"]');if(!visible(cell))return false;
          const text=cell.textContent.trim();if(!/^[0-9][0-9,\s]*$/.test(text)||Number(text.replace(/[,\s]/g,''))!==num)return false;
        }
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
    const at = new URL(page.url());
    assert.equal(at.pathname, target.pathname);
    for (const [name, value] of target.searchParams) assert(at.searchParams.getAll(name).includes(value));
    phase = 'navigation-menu';
    await assertRoleMenu(page, nav, target.pathname, { timeout: remaining() });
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
