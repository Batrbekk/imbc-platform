import type { Role } from './enums.js';
import { isStaffForecastReader } from './forecast-read.js';
import { can, type Action } from './policy.js';
import { isTechnicalRequirementsStaffRole } from './technical-requirements-manufacturer.js';

const LOCAL_ORIGIN = 'https://imbc.invalid';

/** Only normalized paths on this application may be used after authentication. */
export function safeReturnTo(value: unknown, fallback = '/'): string {
  const local = (candidate: unknown): string | null => {
    if (
      typeof candidate !== 'string' ||
      !candidate.startsWith('/') ||
      candidate.startsWith('//') ||
      /[\\\u0000-\u0020\u007f]/.test(candidate) ||
      /%5c|%0[0-9a-f]|%1[0-9a-f]|%7f/i.test(candidate)
    )
      return null;
    try {
      const url = new URL(candidate, LOCAL_ORIGIN);
      return url.origin === LOCAL_ORIGIN ? `${url.pathname}${url.search}${url.hash}` : null;
    } catch {
      return null;
    }
  };
  return local(value) ?? local(fallback) ?? '/';
}

/**
 * Стартовая страница роли после входа. У оператора, наблюдателя и директора IMBC — дашборд
 * (OPR-31). У SME — обзор задач и производителей, у администратора — организации и аккаунты (решение для
 * демо; спецификация стартовые SME и администратора не задаёт).
 * Роль вправе открыть свою стартовую страницу по матрице прав: `/dashboard` — `dashboard.read`,
 * `/imbc/overview` и `/reviews` — `review.take`, `/admin/accounts` — `accounts.manage`.
 * Таблица по всем ролям: новая роль без стартовой страницы не компилируется.
 */
const ROLE_HOME: Record<Role, string> = {
  manufacturer: '/manufacturer/overview',
  expert: '/imbc/overview',
  administrator: '/admin/overview',
  director: '/dashboard',
  operator: '/dashboard',
  observer: '/dashboard',
};

export function roleHome(role: Role): string {
  return ROLE_HOME[role];
}

/** Страницы с правом в матрице: роль без права уходит на свою стартовую страницу (GEN-08). */
const GUARDED_PAGES = new Map<string, Action>([
  ['/catalog', 'catalog.search'],
  ['/companies', 'catalog.search'],
  ['/dashboard', 'dashboard.read'],
  ['/profile', 'profile.edit'],
  ['/manufacturer/overview','profile.read'],
  ['/manufacturer/development','profile.read'],
  ['/manufacturer/preview','profile.read'],
  ['/reviews', 'review.take'],
  ['/imbc/overview','review.take'],
  ['/help','help.read'],
  ['/admin/content/help','help.manage'],
  ['/admin/overview','accounts.manage'],['/admin/catalog','accounts.manage'],['/admin/system','pull_api.manage'],
  ['/admin/accounts', 'accounts.manage'],
  ['/admin/migration-invitations', 'migration.invite'],
  ['/admin/reviews', 'review.assign'],
  ['/admin/audit', 'audit.read'],
  ['/references', 'reference.read'],
  ['/lps', 'lps.read'],
  ['/imbc', 'imbc_records.read'],
]);

/**
 * Путь так, как его сопоставляет React Router: каждый сегмент декодируется один раз, закодированный
 * слеш (`%2F`) остаётся закодированным, при битой кодировке путь сравнивается как есть. Иначе
 * `/%63atalog` открыл бы каталог в SPA, а шлюз роли не узнал бы его. Только для сравнения:
 * возвращается всегда исходный адрес.
 */
function routerPath(pathname: string): string {
  try {
    return pathname
      .split('/')
      .map((segment) => decodeURIComponent(segment).replace(/\//g, '%2F'))
      .join('/');
  } catch {
    return pathname;
  }
}

/**
 * Страница после входа — одно правило для сервера (BFF) и интерфейса (OPR-31, GEN-08):
 * сохранённый локальный адрес с query и fragment, если роль вправе открыть страницу, иначе
 * стартовая страница роли. Внешний адрес, `/` и страницы входа ведут на стартовую.
 *
 * Страница сравнивается по сегментам и без завершающих `/`: `/catalog`, `/catalog/` и `/catalog/123`
 * — каталог, `/catalogue` — нет. React Router принимает `/catalog/` как `/catalog`, поэтому и шлюз
 * роли видит в нём каталог. Регистр не приводится: маршруты SPA чувствительны к регистру, и
 * `/CATALOG` — страница «не найдено», а не каталог.
 */
export function destinationFor(role: Role, saved: unknown): string {
  const home = roleHome(role);
  const target = safeReturnTo(saved, home);
  const raw = routerPath(target.split(/[?#]/)[0] ?? '/');
  const pathname = raw.replace(/\/+$/, '') || '/';
  if (pathname === '/' || pathname === '/login' || pathname === '/register' || raw.startsWith('/auth/'))
    return home;
  if (/^\/manufacturer\/(?:overview|preview|development|forecast)(?:\/|$)/.test(pathname) && role !== 'manufacturer') return home;
  if (pathname.startsWith('/imbc/forecast/publication/') || pathname === '/imbc/forecast/publication' || pathname === '/imbc/forecast/standards' || pathname.startsWith('/imbc/forecast/standards/'))
    return role === 'expert' && can(role, 'forecast.publish', 'f_forecast') ? target : home;
  if (pathname === '/imbc/forecast' || pathname.startsWith('/imbc/forecast/'))
    return isStaffForecastReader(role) && can(role, 'forecast.read', 'f_forecast') ? target : home;
  if ((pathname === '/technical-requirements' || pathname.startsWith('/technical-requirements/')) &&
    ((role !== 'manufacturer' && !isTechnicalRequirementsStaffRole(role)) || !can(role, 'forecast.read', 'f_forecast'))) return home;
  if (/^\/admin\/(?:forecast|technical-requirements)(?:\/|$)/.test(pathname)) return home;
  if ((pathname === '/catalog/subscriptions' || pathname.startsWith('/catalog/subscriptions/'))
    && (role !== 'operator' || !can(role, 'subscriptions.manage', 'd_operator'))) return home;
  const requestClassPages=[['/operator/requests/manufacturer','operator_request.read','d_operator'],['/operator/requests','imbc_request.read','d_operator'],['/manufacturer/requests','operator_request.read','b_manufacturer']]as const;
  for(const [page,action,dataClass]of requestClassPages)if((pathname===page||pathname.startsWith(page+'/'))&&!can(role,action,dataClass))return home;
  // The historical bookmark now opens the caller's own audit journal (AUD-03). No snapshot API is consulted.
  if (pathname === '/admin/audit/snapshots') return can(role, 'audit.read', 'e_administration') ? '/admin/audit' : home;
  if (pathname.startsWith('/admin/audit/snapshots/') && role !== 'director') return home;
  if (pathname === '/news' && !can(role, 'news.read')) return home;
  if (pathname === '/admin/content/news' && !can(role, 'news.manage')) return home;
  // P1-10 (решение владельца 05.12.2026): «Контент» → «Прогноз спроса» Администратора, импорт и история версий.
  if ((pathname === '/admin/content/forecast' || pathname.startsWith('/admin/content/forecast/')) &&
    (role !== 'administrator' || !can(role, 'forecast.manage', 'f_forecast'))) return home;
  if (pathname === '/admin/nda' && role !== 'administrator') return home;
  if (pathname === '/lps/operator') return role === 'operator' && can(role, 'lps.read', 'g_lps') ? target : home;
  if (role === 'operator' && (pathname === '/lps' || /^\/lps\/companies(?:\/|$)/.test(pathname))) return home;
  if (/^\/companies\/[^/]+\/operator-notes$/.test(pathname) && !can(role, 'operator_notes.read', 'd_operator')) return home;
  // P1-05 (owner's decision 05.12.2026, instead of 30.11.2026): operator notes and visits are for the operator's own
  // organisation only, so no role opens the IMBC page of operator records.
  if (/^\/companies\/[^/]+\/operator-activity$/.test(pathname)) return home;
  // P1-02 (owner's decision 05.12.2026): the IMBC General Director has no requests register and no correspondence.
  if ((pathname === '/imbc/requests' || pathname.startsWith('/imbc/requests/')) && role === 'director') return home;
  // GEN-13: the observer's open projects are a separate route, never a grant to staff or operator subroutes.
  if (role === 'observer' && pathname === '/lps') return can(role, 'lps.read_open_projects', 'g_lps') ? target : home;
  if ((pathname === '/lps/audit' || pathname.startsWith('/lps/audit/')) && (role === 'operator' || !can(role, 'lps.read', 'g_lps'))) return home;
  // Delta v1.4 (owner decision 30.11.2026): the administrator reads the shared catalogue and overview inside the
  // own cabinet, under «Каталог» and «Обзор»; the shared addresses lead there with the same query.
  if (role === 'administrator' && pathname === '/catalog' && can(role, 'catalog.search'))
    return '/admin/catalog' + target.slice(target.split(/[?#]/)[0]!.length);
  if (role === 'administrator' && (pathname === '/dashboard' || pathname.startsWith('/dashboard/'))) return home;
  for (const [page, action] of GUARDED_PAGES) {
    if ((pathname === page || pathname.startsWith(`${page}/`)) && !can(role, action)) return home;
  }
  return target;
}
