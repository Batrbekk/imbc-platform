import { Link, useLocation } from "react-router";
import { useTranslations } from "use-intl";

import { Icon } from "@/portal/ui/icon";

import { isNavActive, type PortalNavBadge, type PortalNavItem } from "./portal-nav";

/** Значения счётчиков в пунктах меню; приходят вместе с модулями задач и запросов. */
export type PortalNavCounts = Partial<Record<PortalNavBadge, number>>;

/**
 * Счётчик пункта — разметка `navItems` прототипа. При нуле прототип прячет счётчик запросов классом
 * `hidden`; здесь при нуле или без значения его нет в разметке.
 */
function NavBadge({ badge, count, mobile }: { badge: PortalNavBadge; count: number | undefined; mobile: boolean }) {
  if (typeof count !== "number" || count <= 0) return null;
  if (badge === "tasks")
    return (
      <span data-sme-task-count="" className="shell-request-badge" aria-hidden="true">
        {count}
      </span>
    );
  return mobile ? (
    <span data-counter="request-unread-count" className="shell-request-badge" aria-hidden="true">
      {count}
    </span>
  ) : (
    <span id="request-unread-count" className="shell-request-badge" aria-hidden="true">
      {count}
    </span>
  );
}

/**
 * Пункты меню роли — `navItems(mobile)` прототипа: те же классы, `data-view`, значок и подпись.
 * Вместо `<button>` — ссылка роутера: пункт ведёт на адрес страницы. Подсветка — как
 * `syncActiveNavigation`: класс `active` и `aria-current="page"` у одного пункта.
 */
export function RoleNavItems({
  items,
  mobile,
  counts,
  onNavigate,
}: {
  items: PortalNavItem[];
  mobile: boolean;
  counts?: PortalNavCounts;
  onNavigate?: () => void;
}) {
  const t = useTranslations();
  const { pathname } = useLocation();
  return items.map((item) => {
    const active = isNavActive(item, pathname);
    const base = mobile ? "mobile-nav-item" : "top-nav-tab nav-item";
    return (
      <Link
        key={item.id}
        to={item.to}
        data-view={item.id}
        className={active ? `${base} active` : base}
        aria-current={active ? "page" : undefined}
        onClick={onNavigate}
      >
        <Icon name={item.icon} />
        <span>{t(item.labelKey)}</span>
        {item.badge && <NavBadge badge={item.badge} count={counts?.[item.badge]} mobile={mobile} />}
      </Link>
    );
  });
}
