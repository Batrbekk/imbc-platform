import { Link, useLocation } from "react-router";
import { useTranslations } from "use-intl";

import { Icon } from "@/portal/ui/icon";

import { isNavActive, type PortalNavItem } from "./portal-nav";

/**
 * Пункты меню роли — `navItems(mobile)` прототипа: те же классы, `data-view`, значок и подпись.
 * Вместо `<button>` — ссылка роутера: пункт ведёт на адрес страницы. Подсветка — как
 * `syncActiveNavigation`: класс `active` и `aria-current="page"` у одного пункта.
 */
export function RoleNavItems({
  items,
  mobile,
  onNavigate,
}: {
  items: PortalNavItem[];
  mobile: boolean;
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
      </Link>
    );
  });
}
