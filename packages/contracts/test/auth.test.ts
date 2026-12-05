import { describe, expect, it } from 'vitest';
import { destinationFor, roleHome, safeReturnTo } from '../src/auth.js';
import { ROLES, type Role } from '../src/enums.js';
import { can, type Action } from '../src/policy.js';

describe('authentication navigation', () => {
  it.each([
    '//outside.invalid',
    '/\\outside.invalid',
    '/%5coutside.invalid',
    '/\n/outside.invalid',
    'https://outside.invalid',
    'javascript:alert(1)',
    '/%0a/outside.invalid',
    undefined,
  ])('rejects an unsafe return path', (value) => expect(safeReturnTo(value, '/account')).toBe('/account'));
  it('keeps and normalizes local paths without trusting the fallback', () => {
    expect(safeReturnTo('/catalog/../profile?tab=main#section')).toBe('/profile?tab=main#section');
    expect(safeReturnTo('//outside.invalid', '//outside.invalid')).toBe('/');
  });
  it('стартовая страница по роли: дашборд у оператора, наблюдателя и директора (OPR-31)', () => {
    const expected: Record<Role, string> = {
      manufacturer: '/manufacturer/overview',
      expert: '/imbc/overview',
      administrator: '/admin/overview',
      director: '/dashboard',
      operator: '/dashboard',
      observer: '/dashboard',
    };
    for (const role of ROLES) expect(roleHome(role), role).toBe(expected[role]);
  });
  it('стартовая страница разрешена роли матрицей прав (GEN-08)', () => {
    const allowed = (role: Role, path: string): boolean => {
      switch (path) {
        case '/dashboard':
          return can(role, 'dashboard.read') !== null;
        case '/catalog':
          return can(role, 'catalog.search') !== null;
        case '/manufacturer/overview':
          return role==='manufacturer' && can(role,'profile.read')!==null;
        case '/profile':
          return can(role, 'profile.edit') !== null;
        case '/imbc/overview':
        case '/reviews':
          return can(role, 'review.take') !== null;
        case '/admin/overview':
        case '/admin/accounts':
          return can(role, 'accounts.manage') !== null;
        case '/account':
          return true; // своя учётная запись: действия в матрице нет, открыта каждой роли
        default:
          return false;
      }
    };
    for (const role of ROLES) expect(allowed(role, roleHome(role)), `${role} → ${roleHome(role)}`).toBe(true);
  });
});

/**
 * Страница после входа — одно правило для сервера и интерфейса (OPR-31, GEN-08): сохранённый
 * локальный адрес, если роль вправе открыть страницу, иначе стартовая страница роли.
 */
describe('страница после входа: destinationFor', () => {
  it('открывает опубликованный прогноз по точному пути для трёх ролей IMBC', () => {
    const target = '/imbc/%66orecast/?q=valves';
    for (const role of ROLES) {
      const staff = role === 'expert' || role === 'administrator' || role === 'director';
      expect(destinationFor(role, target), role).toBe(staff ? target : roleHome(role));
    }
    expect(destinationFor('administrator', '/imbc/forecast-admin')).toBe(roleHome('administrator'));
  });
  const guarded: [string, Action][] = [
    ['/catalog', 'catalog.search'],
    ['/dashboard', 'dashboard.read'],
    ['/profile', 'profile.edit'],
    ['/reviews', 'review.take'],
    ['/admin/accounts', 'accounts.manage'],
    ['/admin/overview','accounts.manage'],['/admin/catalog','accounts.manage'],['/admin/system','pull_api.manage'],
    ['/admin/reviews', 'review.assign'],
    ['/references', 'reference.read'],
    ['/lps/companies', 'lps.read'],
    ['/imbc', 'imbc_records.read'],
  ];

  it.each(ROLES)('без сохранённого адреса %s попадает на стартовую страницу', (role) => {
    for (const saved of [undefined, null, '', '/', '/?x=1', '/#top'])
      expect(destinationFor(role, saved), String(saved)).toBe(roleHome(role));
  });

  it.each(ROLES)('страница по праву матрицы: %s на /catalog, /dashboard, /profile, /reviews, /admin/accounts, /references', (role) => {
    for (const [path, action] of guarded) {
      const allowed = can(role, action) !== null && !(path === '/lps/companies' && role === 'operator');
      for (const saved of [path, `${path}?q=steel&page=2#results`, `${path}/`, `${path}//`, `${path}/123?tab=docs`])
        expect(destinationFor(role, saved), saved).toBe(adminShared(role, path, saved) ?? (allowed ? saved : roleHome(role)));
    }
  });

  // Delta v1.4: the administrator's catalogue and overview live in the own cabinet; the query is preserved.
  const adminShared = (role: string, path: string, saved: string) => {
    if (role !== 'administrator') return undefined;
    if (path === '/dashboard') return '/admin/overview';
    if (path !== '/catalog' || saved.startsWith('/catalog/123')) return undefined;
    return '/admin/catalog' + saved.slice('/catalog'.length).replace(/^\/+/, '');
  };

  it('administrator: shared catalogue and overview addresses open the own cabinet (delta v1.4)', () => {
    expect(destinationFor('administrator', '/catalog?q=steel#results')).toBe('/admin/catalog?q=steel#results');
    expect(destinationFor('administrator', '/dashboard')).toBe('/admin/overview');
    expect(destinationFor('administrator', '/companies/x')).toBe('/companies/x');
  });

  it('preserves the private export link through sign-in for the operator role only', () => {
    for (const target of ['/catalog/subscriptions', '/catalog/%73ubscriptions/files/00000000-0000-4000-8000-000000000001']) {
      for (const role of ROLES) expect(destinationFor(role,target)).toBe(role === 'operator' ? target : roleHome(role));
    }
    expect(destinationFor('observer','/catalog/subscriptions-help')).toBe('/catalog/subscriptions-help');
  });

  it('IMBC Class C pages admit expert/director and refuse every other role across router aliases', () => {
    for (const role of ROLES) {
      for (const saved of ['/imbc/profiles/00000000-0000-4000-8000-000000000001/due-diligence', '/imbc/', '/%69mbc/profiles/x?tab=history#report'])
        expect(destinationFor(role, saved)).toBe(role === 'expert' || role === 'director' ? saved : roleHome(role));
    }
    expect(destinationFor('manufacturer', '/imbc-more')).toBe('/imbc-more');
  });

  it.each(ROLES)('keeps %s review assignments and administrative assignment pages in their precise role scope', (role) => {
    for (const saved of ['/reviews/assignments/00000000-0000-4000-8000-000000000001', '/%72eviews/assignments/x?section=contacts#decision'])
      expect(destinationFor(role, saved)).toBe(role === 'expert' ? saved : roleHome(role));
    for (const saved of ['/admin/reviews', '/admin/reviews/?status=submitted', '/admin/%72eviews/x#assign'])
      expect(destinationFor(role, saved)).toBe(role === 'administrator' ? saved : roleHome(role));
    expect(destinationFor(role, '/admin/reviews-more')).toBe('/admin/reviews-more');
  });

  it('opens the published technical requirements catalog only for manufacturers and IMBC staff', () => {
    const page = '/technical-requirements';
    for (const role of ROLES) {
      expect(destinationFor(role, page)).toBe(['manufacturer', 'expert', 'administrator', 'director'].includes(role) ?
        page : roleHome(role));
      for (const writer of ['/imbc/forecast/publication', '/imbc/forecast/standards', '/imbc/forecast/standards/product?replace=str'])
        expect(destinationFor(role, writer)).toBe(role === 'expert' ? writer : roleHome(role));
      expect(destinationFor(role, '/admin/technical-requirements')).toBe(roleHome(role));
      // P1-10: the administrator imports the forecast in «Контент»; STR/KTRE stay with the SME above.
      for (const forecast of ['/admin/content/forecast', '/admin/content/forecast/00000000-0000-4000-8000-000000000003'])
        expect(destinationFor(role, forecast)).toBe(role === 'administrator' ? forecast : roleHome(role));
    }
  });

  it('opens only the audit surfaces allowed by each role (AUD-03)', () => {
    for (const role of ROLES) {
      const allowed = [
        ['/admin/audit?focus=current', role === 'director' || role === 'administrator'],
        ['/admin/audit/snapshots/old', role === 'director'],
        ['/lps/%61udit?focus=current', role === 'director' || role === 'administrator' || role === 'expert'],
      ] as const;
      for (const [saved, access] of allowed) expect(destinationFor(role, saved)).toBe(access ? saved : roleHome(role));
      for (const bookmark of ['/admin/audit/snapshots','/admin/%61udit/snapshots/?old=1#history'])
        expect(destinationFor(role, bookmark)).toBe(['director','administrator'].includes(role) ? '/admin/audit' : roleHome(role));
    }
  });

  it('keeps own overview, preview and development within the manufacturer session', () => {
    for (const role of ROLES) for (const target of ['/manufacturer/overview', '/manufacturer/preview', '/manufacturer/development']) {
      expect(destinationFor(role,target),role).toBe(role==='manufacturer' ? target : roleHome(role));
    }
  });

  it('/profile только у производителя: у остальных ролей — стартовая страница', () => {
    for (const role of ROLES)
      expect(destinationFor(role, '/profile?tab=main'), role).toBe(
        role === 'manufacturer' ? '/profile?tab=main' : roleHome(role),
      );
  });

  it('/reviews — только SME, остальные на стартовую', () => {
    for (const role of ROLES)
      for (const saved of ['/reviews', '/reviews?status=submitted', '/reviews/', '/reviews/x'])
        expect(destinationFor(role, saved), `${role} ${saved}`).toBe(role === 'expert' ? saved : roleHome(role));
    expect(destinationFor('director', '/reviews')).toBe('/dashboard');
    expect(destinationFor('administrator', '/reviews')).toBe('/admin/overview');
    // Путь сравнивается декодированным, как у роутера.
    expect(destinationFor('operator', '/%72eviews')).toBe('/dashboard');
  });

  it('opens the accepted migration invitation report only for an administrator (ADM-04)', () => {
    const page = '/admin/migration-invitations';
    for (const role of ROLES)
      expect(destinationFor(role, page)).toBe(role === 'administrator' ? page : roleHome(role));
  });

  it('/admin/accounts — только администратор', () => {
    for (const role of ROLES)
      for (const saved of ['/admin/accounts', '/admin/accounts/', '/admin/accounts/x?y'])
        expect(destinationFor(role, saved), `${role} ${saved}`).toBe(role === 'administrator' ? saved : roleHome(role));
    expect(destinationFor('expert', '/admin/accounts')).toBe('/imbc/overview');
    expect(destinationFor('manufacturer', '/admin/accounts')).toBe('/manufacturer/overview');
    // Путь сравнивается декодированным, как у роутера.
    expect(destinationFor('operator', '/admin/%61ccounts')).toBe('/dashboard');
    // Свою учётную запись администратор по-прежнему открывает.
    expect(destinationFor('administrator', '/account')).toBe('/account');
  });

  it('/references — директор и администратор (reference.read), остальные на стартовую (ADM-08, GEN-08)', () => {
    for (const role of ROLES)
      for (const saved of ['/references', '/references/', '/references?list=tn_ved&q=0101&page=2', '/references/x'])
        expect(destinationFor(role, saved), `${role} ${saved}`).toBe(
          role === 'administrator' || role === 'director' ? saved : roleHome(role),
        );
    expect(destinationFor('operator', '/references')).toBe('/dashboard');
    expect(destinationFor('observer', '/references')).toBe('/dashboard');
    expect(destinationFor('expert', '/references')).toBe('/imbc/overview');
    expect(destinationFor('manufacturer', '/references')).toBe('/manufacturer/overview');
    // Путь сравнивается декодированным, как у роутера.
    expect(destinationFor('operator', '/%72eferences')).toBe('/dashboard');
    expect(destinationFor('administrator', '/%72eferences')).toBe('/%72eferences');
  });

  it('/companies/<id>: открыт ролям с catalog.search, производитель уходит на стартовую (GEN-08)', () => {
    for (const role of ROLES) {
      const allowed = can(role, 'catalog.search') !== null;
      for (const saved of ['/companies/x?y', '/companies', '/companies/'])
        expect(destinationFor(role, saved), `${role} ${saved}`).toBe(allowed ? saved : roleHome(role));
    }
    expect(destinationFor('manufacturer', '/companies/x?y')).toBe('/manufacturer/overview');
    // Delta v1.4: the administrator opens the company profile from the own catalogue.
    expect(destinationFor('administrator', '/companies/x?y')).toBe('/companies/x?y');
    // Путь сравнивается декодированным, как у роутера.
    expect(destinationFor('manufacturer', '/%63ompanies/x')).toBe('/manufacturer/overview');
  });

  it('LPS route intent separates open observer projects from the privileged subroutes', () => {
    for (const role of ROLES) {
      const allowed = ['expert', 'administrator', 'director'].includes(role);
      for (const saved of ['/lps', '/lps/', '/lps?programme=LC&programme=LPS#results', '/lps/companies/x', '/%6cps/companies/?page=2'])
        expect(destinationFor(role, saved), `${role} ${saved}`).toBe(allowed || (role==='observer' && /^\/lps(?:\/?$|\?)/.test(saved)) ? saved : roleHome(role));
    }
    expect(destinationFor('manufacturer', '/lps-more')).toBe('/lps-more');
    expect(destinationFor('observer', '/lps%2Fcompanies')).toBe('/lps%2Fcompanies');
  });

  it('routes bookmarked pages closed to the current role back to the role home', () => {
    for (const [role, path] of [
      ['operator', '/lps/companies'], ['operator', '/lps'],
      ['expert', '/news'], ['expert', '/lps/operator'], ['expert', '/admin/nda'],
      ['director', '/admin/nda'], ['director', '/admin/content/news'], ['director', '/admin/forecast'],
      ['administrator', '/news'], ['administrator', '/companies/sample/operator-notes'],
    ] as const) expect(destinationFor(role, path + '?from=bookmark')).toBe(roleHome(role));
    expect(destinationFor('operator', '/lps/operator?q=steel')).toBe('/lps/operator?q=steel');
    expect(destinationFor('director', '/news')).toBe('/news');
  });

  it('страница сравнивается по сегментам: вложенный путь — та же страница, похожее имя — нет', () => {
    // Роль с правом сохраняет вложенный адрес каталога.
    expect(destinationFor('operator', '/catalog/123')).toBe('/catalog/123');
    expect(destinationFor('expert', '/catalog/123?tab=docs')).toBe('/catalog/123?tab=docs');
    // Роль без права уходит на стартовую страницу и с вложенного адреса.
    expect(destinationFor('manufacturer', '/catalog/123')).toBe('/manufacturer/overview');
    expect(destinationFor('observer', '/catalog/123')).toBe('/catalog/123');
    expect(destinationFor('expert', '/dashboard/x')).toBe('/imbc/overview');
    expect(destinationFor('operator', '/profile/edit')).toBe('/dashboard');
    // Другое имя страницы — не каталог и не дашборд: его разбирает маршрутизатор («не найдено»).
    expect(destinationFor('manufacturer', '/catalogue')).toBe('/catalogue');
    expect(destinationFor('expert', '/dashboards')).toBe('/dashboards');
    // Регистр не меняется: маршруты SPA чувствительны к регистру, /CATALOG — «не найдено».
    expect(destinationFor('manufacturer', '/CATALOG')).toBe('/CATALOG');
    expect(destinationFor('operator', '/account')).toBe('/account');
    expect(destinationFor('manufacturer', '/account')).toBe('/account');
  });

  it.each(ROLES)('страницы входа ведут %s на стартовую страницу', (role) => {
    for (const saved of [
      '/login',
      '/login/',
      '/login?error=session_expired',
      '/register',
      '/register/',
      '/auth/',
      '/auth/verify?returnTo=%2Fcatalog',
      '/auth/responsibility',
    ])
      expect(destinationFor(role, saved), saved).toBe(roleHome(role));
  });

  it.each([
    '//outside.invalid',
    '/\\outside.invalid',
    '/%5coutside.invalid',
    '/\n/outside.invalid',
    'https://outside.invalid',
    'javascript:alert(1)',
    '/%0a/outside.invalid',
    42,
    { pathname: '/catalog' },
  ])('внешний или небезопасный адрес %s ведёт на стартовую страницу', (saved) => {
    for (const role of ROLES) expect(destinationFor(role, saved), role).toBe(roleHome(role));
  });

  it('путь сравнивается декодированным, как его сопоставляет React Router; адрес возвращается как был', () => {
    expect(destinationFor('manufacturer', '/%63atalog')).toBe('/manufacturer/overview');
    expect(destinationFor('manufacturer', '/%63atalog/123')).toBe('/manufacturer/overview');
    expect(destinationFor('expert', '/%64ashboard')).toBe('/imbc/overview');
    expect(destinationFor('operator', '/%70rofile')).toBe('/dashboard');
    expect(destinationFor('operator', '/%6Cogin')).toBe('/dashboard');
    // Роль с правом получает исходный адрес без перекодирования.
    expect(destinationFor('operator', '/%63atalog?q=%D1%82')).toBe('/%63atalog?q=%D1%82');
  });

  it('декодирование однократное и посегментное: двойное кодирование и закодированный слеш — не каталог', () => {
    expect(destinationFor('manufacturer', '/%2563atalog')).toBe('/%2563atalog');
    expect(destinationFor('manufacturer', '/catalog%2F123')).toBe('/catalog%2F123');
    // Закодированный слеш не превращает локальный путь во внешний адрес.
    for (const role of ROLES) {
      const target = destinationFor(role, '/%2F%2Fevil.example');
      expect(target, role).toBe('/%2F%2Fevil.example');
      expect(new URL(target, 'https://imbc.invalid').origin, role).toBe('https://imbc.invalid');
    }
  });

  it('битая кодировка не роняет правило: путь сравнивается как есть', () => {
    expect(() => destinationFor('manufacturer', '/%E0%A4%A')).not.toThrow();
    expect(destinationFor('manufacturer', '/%E0%A4%A')).toBe('/%E0%A4%A');
    expect(destinationFor('manufacturer', '/catalog/%E0%A4%A')).toBe('/manufacturer/overview');
    expect(destinationFor('operator', '/catalog/%E0%A4%A')).toBe('/catalog/%E0%A4%A');
  });

  it('адрес нормализуется так же, как в safeReturnTo', () => {
    expect(destinationFor('manufacturer', '/catalog/../profile?tab=main#section')).toBe('/profile?tab=main#section');
    expect(destinationFor('manufacturer', '/account/../catalog')).toBe('/manufacturer/overview');
  });
});
