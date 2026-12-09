// GEN-08 / NFR-11. A read plan, not a receipt. No sign-in, discovery through arbitrary links or business writes here.
// Keep exact endpoint/method/query/visible result coupled. A bare shell HTTP 200 never covers a row.
import assert from 'node:assert/strict';

const result = (name) => '[data-cabinet-result="' + name + '"]';
const screen = (name) => '[data-screen="' + name + '"]';
const item = (path, api, selector, params, also) => ({
  path,
  api: '/api/' + api,
  selector,
  ...(params ? { params } : {}),
  ...(also ? { also } : {}),
});
const v = (p, a, s, q, also) => item(p, 'v1/' + a, s, q, also);
const account = (r) => item('/account', 'auth/me', result('personal-account') + '[data-account-role="' + r + '"]');
const help = v('/help', 'help', result('role-help'));
const notifications = v('/notifications', 'notifications/feed', result('personal-notices'), { limit: '100', offset: '0' });
const settings = v('/notifications?settings=1', 'notifications/settings', '[data-panel-kind=notification-settings] [data-notification-event] [role=switch]');
const news = v('/news', 'news', result('news-feed'));
const catalog = v('/catalog', 'catalog/search', screen('OP-02') + ' #catalogue-page-size');
const dashboard = (r) =>
  v(
    '/dashboard',
    'dashboard/overview',
    '#kpi-manufacturers',
    undefined,
    r === 'director' ? ['/api/v1/dashboard/director-summary'] : undefined,
  );
const lps = (r) => v(r === 'operator' ? '/lps/operator' : '/lps', 'lps/' + r + '/projects', '#op04-data-container');
const inquiry = (p, r) => v(p, 'inquiries', '[data-inbox-role="' + r + '"] [data-fa="request-kpi"][data-fv="all"]');
const inbox = (r) =>
  r === 'operator' ? '/operator/requests' : r === 'manufacturer' ? '/manufacturer/requests' : '/imbc/requests';
const forecast = (r) =>
  v(
    r === 'manufacturer' ? '/manufacturer/forecast' : '/imbc/forecast',
    r === 'manufacturer' ? 'forecast' : 'imbc/forecast',
    result(r === 'manufacturer' ? 'forecast-manufacturer' : 'forecast-staff'),
    { layout: 'workspace' },
  );
const standards = (r) =>
  v(
    '/technical-requirements',
    r === 'manufacturer' ? 'technical-requirements' : 'staff/technical-requirements',
    result('technical-requirements-' + (r === 'manufacturer' ? 'manufacturer' : 'staff')),
  );
const lpsEntry = v('/lps', 'lps/entries', result('lps-entries'));
// IMBC-23/24: the AGAR/CDP participant register of the SME and the IMBC General Director.
const agarRoster = v('/imbc/agar-cdp', 'imbc/agar-participants', screen('AGAR-REG') + '[data-roster-total]');
const lpsDash = (p) => v(p, 'lps/dashboard', result('lps-dashboard'));
const lpsCo = v('/lps/companies', 'lps/companies', result('lps-companies'));
const reviews = (p, a) => v(p, a, result('reviews'));
const ref = (p, type) =>
  v(p, 'dictionaries/' + type + '/entries', '[role=tabpanel] :is([data-entry],[data-slot=empty])');
const sqlOrg = v('/admin/accounts?tab=organizations', 'admin/accounts', result('admin-accounts'));
const exportsList = v('/catalog/subscriptions', 'catalog/subscriptions/workspace', result('catalog-subscriptions'));
const exportsHistory = v(
  '/catalog/subscriptions?tab=history',
  'catalog/subscriptions/history',
  result('catalog-subscriptions'),
);
const archiveRequests = (p, api, component) => v(p, api, result(component));
const section = (kind) =>
  item(
    '/profile/' + kind.replaceAll('_', '-'),
    'v1/profiles/own/sections/' + kind,
    '#manufacturer-profile-active[data-profile-section="' + kind + '"] #mfr-profile-section-form',
  );
const ownSections = [
  'main_information',
  'contacts',
  'personnel',
  'products',
  'production',
  'certificates',
  'documents',
];
const mfrDevelopment = v(
  '/manufacturer/development',
  'profiles/own/portal',
  screen('MFR-DEVELOPMENT') + ' .mfr-dev-tier',
);
const smeQueue = v('/reviews', 'sme/tasks', screen('SME-TASKS') + ' .task-filters');
const adminQueue = v('/admin/reviews', 'admin/sme-tasks', screen('ADM-TASKS') + ' .task-filters');
const dictionary = v(
  '/references',
  'dictionaries/certificate_type/entries',
  '[role=tabpanel] :is([data-entry],[data-slot=empty])',
);
const reconcile = archiveRequests(
  '/imbc/requests/reconciliation',
  'imbc/request-reconciliation',
  'requests-reconciliation',
);
const roleMenus = {
  operator: () => [
    dashboard('operator'),
    catalog,
    lps('operator'),
    inquiry(inbox('operator'), 'operator'),
    exportsList,
    news,
  ],
  observer: () => [dashboard('observer'), catalog, lps('observer')],
  director: () => [
    dashboard('director'),
    catalog,
    lps('director'),
    agarRoster,
    v('/admin/audit', 'audit/director/events', screen('GD-audit') + ' [data-audit-kpi="entries"]'),
  ],
  manufacturer: (expanded) => [
    v('/manufacturer/overview', 'profiles/own/portal', screen('MFR-01') + ' [data-manufacturer-status]'),
    item(
      '/profile',
      'v1/profiles/own/sections/main_information',
      '#manufacturer-profile-active[data-profile-section=main_information] #mfr-profile-section-form',
    ),
    ...(expanded ? [mfrDevelopment, forecast('manufacturer'), standards('manufacturer')] : []),
    inquiry(inbox('manufacturer'), 'manufacturer'),
  ],
  expert: () => [
    v('/imbc/overview', 'sme/overview', screen('SME-01') + ' [data-overview-lead]'),
    smeQueue,
    catalog,
    v('/imbc/due-diligence', 'portal-diligence/journal', screen('SME-04') + '[data-journal-total]'),
    lpsEntry,
    agarRoster,
    forecast('expert'),
    inquiry(inbox('expert'), 'expert'),
  ],
  administrator: () => [
    v('/admin/overview', 'admin/portal/overview', '[data-overview-lead] .admin-kpis', undefined, ['/api/v1/dashboard/overview']),
    v('/admin/accounts', 'admin/accounts', result('admin-accounts')),
    v('/admin/catalog', 'catalog/search', screen('OP-02') + ' #catalogue-page-size', undefined, ['/api/v1/admin/portal/manufacturers?state=archived']),
    // IMBC remark 03.12.2026: the localization projects are the administrator's own menu item, no longer a catalogue tab.
    // P1-10 (owner decision 05.12.2026): «Content» opens on the administrator's Demand Forecast import, as in the prototype.
    v('/admin/content/forecast', 'admin/forecast/editions', '[data-publication=forecast] .pub-section'),
    v('/admin/system', 'admin/portal/operators', result('admin-operator-list')),
    v('/admin/audit', 'audit/director/events', screen('ADM-06') + ' ' + result('admin-audit')),
  ],
};
const extra = {
  operator: [
    inquiry('/operator/requests/manufacturer', 'operator'),
    exportsHistory,
    archiveRequests('/operator/requests?archive=1', 'operator/imbc-requests', 'requests-operator-imbc'),
    archiveRequests(
      '/operator/requests/manufacturer?archive=1',
      'operator/manufacturer-requests',
      'requests-operator-manufacturer',
    ),
  ],
  observer: [news],
  director: [
    news,
    lpsDash('/lps?archive=1&view=dashboard'),
    lpsCo,
    dictionary,
    v('/lps/audit', 'lps/audit', result('audit')),
    forecast('director'),
    v('/imbc/nda', 'imbc/nda/versions', result('nda-versions')),
    archiveRequests('/imbc/requests', 'imbc/imbc-requests', 'requests-staff-imbc'),
    archiveRequests('/imbc/requests/operator', 'imbc/operator-requests', 'requests-staff-manufacturer'),
    reconcile,
    standards('director'),
  ],
  manufacturer: [
    v('/manufacturer/preview', 'profiles/own/portal/preview', screen('MFR-PREVIEW') + ' [data-manufacturer-preview]'),
    ...ownSections.map(section),
    inquiry('/manufacturer/requests/inbox', 'manufacturer'),
    archiveRequests(
      '/manufacturer/requests?archive=1',
      'manufacturer/operator-requests',
      'requests-manufacturer-manufacturer',
    ),
  ],
  expert: [
    reviews('/reviews?archive=1', 'reviews/queue'),
    v('/imbc/due-diligence/tasks', 'portal-diligence/tasks', screen('SME-DD-TASKS') + '[data-queue-total]'),
    lpsDash('/lps?view=dashboard'),
    lpsCo,
    inquiry('/imbc/requests/inbox', 'expert'),
    inquiry('/imbc/requests/operator', 'expert'),
    archiveRequests('/imbc/requests?archive=1', 'imbc/imbc-requests', 'requests-staff-imbc'),
    reconcile,
    v('/imbc/site-survey-requests', 'site-survey-requests', result('survey-count')),
    standards('expert'),
    v('/imbc/forecast/standards', 'imbc/technical-requirements/products', result('admin-technical-requirements')),
    v('/imbc/forecast/publication', 'imbc/forecast/editions', '[data-publication=forecast] .pub-section'),
    v('/imbc/forecast?tab=standards', 'staff/technical-requirements', '[data-screen=SME-06] [data-cabinet-result=technical-requirements-staff]'),
  ],
  administrator: [
    {...lps('administrator'),path:'/admin/catalog/localization'},
    sqlOrg,
    adminQueue,
    reviews('/admin/reviews?archive=1', 'reviews/assignment-queue'),
    v('/admin/migration-invitations', 'admin/migration-invitations', result('admin-migration-invitations')),
    v('/lps?archive=1', 'lps/entries', result('lps-entries')),
    v('/admin/content/news', 'admin/news', result('admin-news')),
    v('/admin/content/help', 'admin/help', result('admin-help')),
    v('/admin/nda', 'admin/nda/documents', '[data-publication=nda] .pub-section'),
    ref('/admin/system?tab=references', 'certificate_type'),
    v('/admin/system?tab=settings', 'admin/portal/settings', '#admin-settings-form #admin-idle'),
    dictionary,
    ref('/references?list=region', 'region'),
    standards('administrator'),
    forecast('administrator'),
  ],
};
export const publicRoles = Object.freeze(Object.keys(roleMenus));
export function publicCabinetPlan(role, expanded) {
  assert(Object.hasOwn(roleMenus, role), 'unknown role');
  if (role === 'manufacturer')
    assert.equal(typeof expanded, 'boolean', 'derive manufacturer menu from verified /api/auth/me');
  const asKind = (rows, kind) =>
    rows.map((r) => ({
      ...r,
      ...(r.params ? { params: { ...r.params } } : {}),
      ...(r.also ? { also: [...r.also] } : {}),
      kind,
    }));
  const rows = [
    ...asKind(roleMenus[role](expanded), 'menu'),
    ...asKind([account(role), help, notifications, settings], 'utility'),
    ...asKind(extra[role], 'secondary'),
  ];
  assert.equal(new Set(rows.map((r) => r.path)).size, rows.length);
  return rows;
}

// Secondary endpoints may include a required query, for example the administrator's archived registry.
export function matchesMatrixGet(url, endpoint, params = {}) {
  const expected = new URL(endpoint, url.origin);
  return expected.origin === url.origin && expected.pathname === url.pathname &&
    [...expected.searchParams, ...Object.entries(params)].every(([key, value]) => url.searchParams.get(key) === value);
}
