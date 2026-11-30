// Actual approved MFR-02 renderer vs. the built route. All requests are intercepted; no sessions or real organisations.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
const [out, dist] = process.argv.slice(2),
  ref = path.resolve('design-reference/imbc-portal');
if (!out || !dist || !path.isAbsolute(out) || !path.isAbsolute(dist) || (await fs.readdir(out)).length)
  throw Error('An empty absolute output directory and a built web directory are required');
const original = 'http://127.0.0.1:46294',
  candidate = 'http://127.0.0.1:46295',
  id = (n) => '20000000-0000-4000-8000-' + String(n).padStart(12, '0');
const css = [
  ...(await fs.readFile(path.join(ref, 'index.html'), 'utf8')).matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g),
]
  .map((m) => m[0])
  .join('\n');
const code = [
  'js/rbac.js',
  'js/i18n.js',
  'js/ui.js',
  'js/mobile.js',
  'js/mobile-cards.js',
  'js/portal-store.js',
  'js/manufacturer-profile-data.js',
  'js/manufacturer-profile.js',
];
const extensions = {
  js: 'text/javascript',
  html: 'text/html',
  css: 'text/css',
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
  svg: 'image/svg+xml',
  png: 'image/png',
  ico: 'image/x-icon',
};
const name = 'Synthetic Works',
  email = 'manufacturer@example.local',
  bin = '241200000061';
const kinds = ['main_information', 'contacts', 'personnel', 'certificates', 'documents', 'products', 'production'],
  profileId = id(10),
  date = '2026-11-26T10:00:00.000Z';
const metas = kinds.map((kind, i) => ({
  kind,
  available: true,
  profileStatus: 'draft',
  revisionId: id(20 + i),
  revisionState: 'working',
  revisionOrigin: 'manufacturer',
  editVersion: 1,
  savedAt: null,
  readOnly: false,
  hasWorkingChanges: false,
  completeness: { percent: 0, missing: [] },
}));
const sections = {
  profileId,
  profileStatus: 'draft',
  hasPendingChanges: false,
  readOnly: false,
  completenessPct: 0,
  sections: metas,
};
const main = {
  ...metas[0],
  data: {
    bin,
    loginEmail: email,
    logo: null,
    editable: { description: null, logoFileId: null, website: null, companyPhone: null, contactEmail: null, sites: [] },
    selectedRegions: [],
    legalInformation: {
      legalName: name,
      alternativeName: null,
      legalForm: null,
      directorFullName: null,
      stateRegisteredOn: null,
      legalAddress: null,
      founders: [],
      oked: [],
    },
    source: { state: 'not_requested', readAt: null, provenance: null },
    registry: { registered: null, firstInclusionOn: null },
  },
};
const measurements = [],
  errors = [];
const browser = await chromium.launch({
  headless: true,
  ...(process.env.PORTAL_CHROME ? { executablePath: process.env.PORTAL_CHROME } : {}),
});
try {
  for (const width of [1280, 375])
    for (const locale of ['ru', 'kk', 'en'])
      for (const [section, slug] of [
        ['general', 'main-information'],
        ['contacts', 'contacts'],
        ['staff', 'personnel'],
        ['certificates', 'certificates'],
        ['documents', 'documents'],
        ['products', 'products'],
        ['production', 'production'],
      ]) {
        const context = await browser.newContext({
          viewport: { width, height: 900 },
          deviceScaleFactor: 1,
          serviceWorkers: 'block',
        });
        await context.addCookies([{ name: 'NEXT_LOCALE', value: locale, url: candidate }]);
        await context.addInitScript(
          ({ original, locale }) => {
            if (location.origin === original) {
              localStorage.setItem('imbc-portal-language', locale);
              window.AppShell = {
                get activeUI() {
                  return window.UI;
                },
              };
              window.IMBC_DATA = {
                reference: { COMMODITY_TYPES: [], COMMODITY_GROUPS: [], ALL_REGIONS: [] },
                subscriptionAuditSeeds: [],
                operations: {},
                users: [],
                companies: [],
                products: [],
                regions: [],
                manufacturers: [],
                localizationStatuses: [],
                options: {},
              };
            }
          },
          { original, locale },
        );
        await context.route('**/*', async (r) => {
          const u = new URL(r.request().url()),
            p = decodeURIComponent(u.pathname).slice(1);
          if (r.request().method() !== 'GET' || p.includes('..')) return r.abort();
          if (u.origin === candidate) {
            if (u.pathname.startsWith('/api/')) {
              const roleName = { ru: 'Технический', kk: 'Техникалық', en: 'Technical' }[locale];
              const choices = { items: [], total: 0, page: 1, pageSize: 100 };
              const iso = ['ISO 9001','ISO 14001','ISO 45001'].map((code, i) => ({
                id: id(80+i), code, names: {ru:code, kk:code, en:code}, customNameAllowed:false
              }));
              const documents = [{id:id(85),code:'qa_registration',names:{ru:'Свидетельство о регистрации',kk:'Тіркеу туралы куәлік',en:'Registration certificate'},customNameAllowed:false},
                {id:id(86),code:'qa_charter',names:{ru:'Устав',kk:'Жарғы',en:'Charter'},customNameAllowed:false}];
              const values = {
                '/api/auth/me': {
                  user: {
                    id: id(1),
                    email,
                    fullName: null,
                    role: 'manufacturer',
                    organizationId: id(2),
                    organizationType: 'manufacturer',
                    locale,
                  },
                  gates: { mfa: true, responsibility: true },
                  homePath: '/profile',
                  otpDelivery: 'email',
                },
                '/api/v1/profiles/own': {
                  profileId,
                  organizationName: name,
                  bin,
                  status: 'draft',
                  hasPendingChanges: false,
                  updateStatus: null,
                  tier: null,
                  completenessPct: 0,
                  registeredAt: date,
                  verifiedAt: null,
                },
                '/api/v1/profiles/own/portal': {
                  accountId: id(1),
                  organizationId: id(2),
                  profileId,
                  organizationName: name,
                  bin,
                  lifecycle: 'draft',
                  published: false,
                  expanded: false,
                  currentNdaAccepted: true,
                  tier: null,
                  surveyed: false,
                  agarProgramme: null,
                  lastConfirmedAt: null,
                  updatedAt: date,
                  submittedAt: null,
                  verifiedAt: null,
                  asOfDate: '2026-11-26',
                  certificates: [],
                  remarks: [],
                  history: [],
                },
                '/api/v1/profiles/own/sections': sections,
                '/api/v1/profiles/own/sections/main_information': main,
                '/api/v1/profiles/own/sections/contacts': {
                  ...metas[1],
                  data: {
                    contacts: [
                      {
                        fullName: 'A. Nur',
                        position: 'Engineer',
                        roleId: id(79),
                        email: 'engineer@example.local',
                        phone: '+77000000000',
                        isFocalPoint: true,
                      },
                    ],
                  },
                },
                '/api/v1/profiles/own/sections/personnel': {
                  ...metas[2],
                  data: {
                    editable: {
                      managersCount: 2,
                      engineersCount: 4,
                      productionWorkersCount: 8,
                      nonresidentCount: 1,
                      citizenCount: 13,
                      organisationChartIds: [],
                      cvFileIds: [],
                    },
                    totalHeadcount: 14,
                    citizenSharePct: 93,
                    organisationCharts: [],
                    cvs: [],
                  },
                },
                '/api/v1/profiles/own/sections/certificates': {...metas[3], data:{editable:{certificates:[]},certificates:[],requiredTypes:iso,requirementSource:'current'}},
                '/api/v1/profiles/own/sections/documents': {...metas[4], data:{editable:{documents:[]},documents:[],requiredTypes:documents,requirementSource:'current'}},
                '/api/v1/profiles/own/sections/products': {...metas[5],data:{editable:{products:[],unifiedRegisterExtractId:null},lines:[],extract:null,selectedReferences:{commodityTypes:[],tnVed:[],kpved:[],units:[]},relatedChoices:{sites:[],productCertificates:[]}}},
                '/api/v1/profiles/own/sections/production': {...metas[6],data:{editable:{areaSqm:null,workshopCount:null,utilisationPercent:null,processEntryIds:[],photoIds:[],equipment:[]},photos:[],equipmentPhotos:[],selectedReferences:{processes:[],equipmentTypes:[]},productChoices:[]}},
                '/api/v1/profiles/own/sections/certificates/choices': {requiredTypes:iso},
                '/api/v1/profiles/own/sections/documents/choices': {requiredTypes:documents},
                '/api/v1/profiles/own/sections/products/choices': {sites:[],productCertificates:[]},
                '/api/v1/profiles/own/sections/production/choices': [],
                ...Object.fromEntries(['process','equipment_type','unit','commodity_type','tn_ved','kpved','certificate_type','document_type'].map(kind=>['/api/v1/dictionaries/'+kind+'/choices',choices])),
                '/api/v1/dictionaries/contact_role/choices': {...choices,items:[{id:id(79),code:'technical',name:roleName,parentCode:null}],total:1},
                '/api/v1/profiles/own/submission': {
                  profileId,
                  profileStatus: 'draft',
                  activeAssignmentId: null,
                  hasUnsubmittedChanges: false,
                },
                '/api/v1/dictionaries/region/choices': { items: [], total: 0, page: 1, pageSize: 100 },
                '/api/v1/notifications': { items: [], total: 0, unread: 0 },
                '/api/v1/inquiries/badge': { count: 0 },
              };
              return r.fulfill({ status: values[u.pathname] ? 200 : 404, json: values[u.pathname] ?? {} });
            }
            const asset = p.startsWith('assets/') ? p : 'index.html';
            return r.fulfill({
              contentType: extensions[asset.split('.').at(-1)] ?? 'application/octet-stream',
              body: await fs.readFile(path.join(dist, asset)),
            });
          }
          if (u.origin !== original) return r.abort();
          if (p === 'index.html')
            return r.fulfill({
              contentType: 'text/html',
              body:
                '<!doctype html><html lang="' +
                locale +
                '"><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">' +
                css +
                '</head><body><main id="main-content" class="shell-content flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-8 py-6"><div id="operator-dashboards"></div><section id="view-final"></section></main><div id="final-overlay"></div><div id="final-popover"></div><section hidden id="notifications-popover"></section><div id="final-toast"></div>' +
                code.map((s) => '<script src="/' + s + '"></script>').join('') +
                '</body></html>',
            });
          if (!code.includes(p) && !/^(?:styles|assets)\/[\w./@+-]+\.(?:css|woff2?|ttf|svg)$/.test(p)) return r.abort();
          return r.fulfill({
            contentType: extensions[p.split('.').at(-1)],
            body: await fs.readFile(path.join(ref, p)),
          });
        });
        const proto = await context.newPage(),
          portal = await context.newPage();
        for (const [p, n] of [
          [proto, 'reference'],
          [portal, 'candidate'],
        ])
          p.on('pageerror', (e) => {
            errors.push(n + ': ' + e.message);
            console.error(n + ': ' + e.stack);
          });
        await proto.goto(original + '/index.html');
        await proto.evaluate(
          ({ name, email, bin, section }) => {
            RBAC.activate('manufacturer');
            const ui = createFinalUI('manufacturer'),
              company = {
                id: 'fixture',
                registeredAccount: true,
                name,
                english: '',
                email,
                bin,
                phone: '',
                legalForm: '',
                leader: '',
                legalAddress: '',
                oked: [],
              };
            const draft = ManufacturerProfileData.seed(company);
            draft.contacts = [
              {
                id: 'c1',
                name: 'A. Nur',
                role: 'Engineer',
                category: 'technical',
                email: 'engineer@example.local',
                phone: '+77000000000',
                isPrimary: true,
              },
            ];
            draft.staff = { ...draft.staff, management: 2, engineering: 4, production: 8, nonResidents: 1 };
            const ctx = {
              ui,
              t: (k, v) => I18N.t('manufacturer.' + k, v),
              mobile: matchMedia('(max-width: 768px)'),
              editable: true,
              company,
              draft,
              store: { draft, fieldNotes: [] },
              lifecycle: 'draft',
              section,
              pendingSections: new Set(),
              files: { url: async () => null },
            };
            document.getElementById('view-final').innerHTML = ManufacturerProfile.create(ctx).render();
            I18N.observe(document.body);
            I18N.localize(document.body);
          },
          { name, email, bin, section },
        );
        await portal.goto(candidate + '/profile/' + slug);
        await portal.locator('#manufacturer-profile-active .mfr-card').first().waitFor();
        for (const [pg, variant] of [
          [proto, 'reference'],
          [portal, 'candidate'],
        ]) {
          const view = pg.locator('[data-screen="MFR-02"]');
          await pg.evaluate(() => document.fonts.ready);
          const info = await view.evaluate((v) => {
            const rect = (n) => {
              const x = n.getBoundingClientRect();
              return {
                width: Math.round(x.width),
                height: Math.round(x.height),
                left: Math.round(x.left - v.getBoundingClientRect().left),
                top: Math.round(x.top - v.getBoundingClientRect().top),
              };
            };
            const h = v.querySelector('.page-title'),
              nav = v.querySelector('.mfr-profile-sidebar,#manufacturer-section-tabs'),
              art = v.querySelector('#manufacturer-profile-active');
            return {
              title: h.textContent,
              header: rect(h),
              nav: rect(nav),
              active: rect(art),
              sectionCount: nav.querySelectorAll('.mfr-nav-item').length,
              cards: [...art.querySelectorAll('.profile-card-header :is(h2,h3,h4)')].map((n) => n.textContent),
              overflow: document.documentElement.scrollWidth > innerWidth + 1,
              writable: art.querySelectorAll(
                'input:not([type=file]):not([disabled]):not([readonly]),textarea:not([readonly]):not([disabled])',
              ).length,
            };
          });
          if (info.overflow || info.sectionCount !== 7 || !info.cards.length || (width === 375 && info.writable))
            throw Error(variant + ' layout invalid: ' + JSON.stringify(info));
          const prototypeLabels =
            variant === 'reference'
              ? await pg.evaluate(() =>
                  Object.fromEntries(
                    [
                      'sectionNavigation',
                      'progress',
                      'previewDraft',
                      'previewLive',
                      'mobileReadOnly',
                      'brand',
                      'field.description',
                      'field.logo',
                      'legalInfo',
                      'connection',
                      'title',
                      'saveDraft',
                      'submit',
                      'resubmit',
                      'editProfile',
                      'complete',
                      'incomplete',
                    ].map((k) => [k, I18N.t('manufacturer.profile.' + k)]),
                  ),
                )
              : undefined;
          measurements.push({ variant, width, locale, section, ...info, prototypeLabels });
          await pg.screenshot({ path: path.join(out, variant + '-' + slug + '-' + locale + '-' + width + '.png') });
          // Both pictures start at the same cabinet content. The reference renderer has no application shell.
          if (locale === 'ru') await view.screenshot({path:path.join(out,'workspace-'+variant+'-'+slug+'-'+width+'.png')});
        }
        await context.close();
      }
  if (errors.length) throw Error(errors.join('; '));
  const pairKey = ({section, locale, width}) => JSON.stringify([section, locale, width]);
  const references = new Map(measurements.filter(row => row.variant === 'reference').map(row => [pairKey(row), row]));
  const candidates = measurements.filter(row => row.variant === 'candidate');
  assert.equal(references.size, 42);
  assert.equal(candidates.length, 42);
  for (const row of candidates) {
    const reference = references.get(pairKey(row));
    assert.ok(reference, 'missing approved reference scene: '+pairKey(row));
    // The synthetic required document types are equal on both sides. Real tenant types remain data-driven.
    assert.deepEqual(row.cards, reference.cards, 'card order or title differs: '+pairKey(row));
  }
  await fs.writeFile(path.join(out, 'geometry.json'), JSON.stringify(measurements, null, 2));
} finally {
  await browser.close();
}
