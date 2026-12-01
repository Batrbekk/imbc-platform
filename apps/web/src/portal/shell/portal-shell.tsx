import { roleHome } from "@imbc/contracts";
import { type FocusEvent, type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { useTranslations } from "use-intl";

import { useActivityKeepAlive } from "@/lib/activity";
import type { Me, useLogout } from "@/lib/session";
import brandMark from "@/portal/assets/brand.svg";
import { Icon } from "@/portal/ui/icon";
import { ToastStack } from "@/portal/ui/toast";

import { AccountPanel } from "@/features/portal-account/profile";
import { NoticeBell } from "@/features/portal-notices/view";
import { catalogDownloadContext } from "@imbc/contracts";
import { AccountMenu } from "./account-menu";
import { LanguageMenu } from "./language-menu";
import { MobileNavSheet } from "./mobile-nav-sheet";
import type { PortalNavItem } from "./portal-nav";
import { type PortalNavCounts, RoleNavItems } from "./role-nav";

type ShellMenu = "lang" | "account" | "notice";
const MENU_TRIGGER: Record<ShellMenu, string> = { lang: "lang-trigger-btn", account: "shell-account-btn", notice: "notification-bell-btn" };
/** Щелчок внутри этих блоков не закрывает меню (`closeMenus` в js/app.js). */
const MENU_AREAS = ".shell-language-control, .shell-account-control, .mobile-nav-settings, #notifications-anchor, #notifications-popover";
const COMPACT_QUERY = "(max-width: 768px)";

/** Открыто не больше одного меню шапки; Escape возвращает фокус на его кнопку, щелчок вне — закрывает. */
function useShellMenus() {
  const [open, setOpen] = useState<ShellMenu | null>(null);
  const close = useCallback(() => setOpen(null), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(null);
      document.getElementById(MENU_TRIGGER[open])?.focus();
    };
    const onClick = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(MENU_AREAS)) setOpen(null);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("click", onClick);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("click", onClick);
    };
  }, [open]);

  return { open, close, toggle: (menu: ShellMenu) => setOpen((current) => (current === menu ? null : menu)) };
}

/**
 * Шапка сворачивается до строки меню при прокрутке вниз и разворачивается при прокрутке вверх
 * (`setCompact` и `installHeaderBehavior` прототипа). На телефоне и пока фокус в верхней строке — нет.
 */
function useCompactHeader(header: RefObject<HTMLElement | null>, onNarrowChange: () => void) {
  const [compact, setCompactState] = useState(false);
  // Один MediaQueryList на оболочку, как `compactQuery` прототипа.
  const [query] = useState(() => window.matchMedia(COMPACT_QUERY));
  const focused = useRef(false);
  const setCompact = useCallback(
    (next: boolean) => setCompactState(next && !query.matches && !focused.current),
    [query],
  );

  useEffect(() => {
    let previous = window.scrollY;
    let distance = 0;
    let direction = 0;
    const onScroll = () => {
      const current = Math.max(0, window.scrollY);
      const delta = current - previous;
      previous = current;
      if (current === 0 || query.matches) {
        distance = direction = 0;
        setCompact(false);
        return;
      }
      if (!delta) return;
      const sign = Math.sign(delta);
      if (direction !== sign) distance = 0;
      direction = sign;
      distance += Math.abs(delta);
      if (distance >= 8) {
        setCompact(direction > 0);
        distance = 0;
      }
    };
    const onQuery = () => {
      onNarrowChange();
      setCompact(false);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    query.addEventListener("change", onQuery);
    const element = header.current;
    const observer = new ResizeObserver(() => {
      if (element)
        document.documentElement.style.setProperty("--shell-sticky-height", `${element.getBoundingClientRect().height}px`);
    });
    if (element) observer.observe(element);
    return () => {
      window.removeEventListener("scroll", onScroll);
      query.removeEventListener("change", onQuery);
      observer.disconnect();
      document.documentElement.style.removeProperty("--shell-sticky-height");
    };
  }, [header, onNarrowChange, query, setCompact]);

  const topbar = {
    onFocus: () => {
      focused.current = true;
      setCompact(false);
    },
    onBlur: (event: FocusEvent<HTMLDivElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget)) focused.current = false;
    },
  };
  return { compact, setCompact, topbar };
}

/**
 * Оболочка портала — разметка `index.html` прототипа от `#portal-header` до `#mobile-language-drawer`.
 * Классы `<body>` прототипа — на внешнем блоке: `<body>` общий с экранами входа.
 * Переключатель ролей — демо-функция; роль задаётся сеансом IMBC.
 */
export function PortalShell({
  me,
  logout,
  items,
  counts,
  children,
}: {
  me: Me;
  logout: ReturnType<typeof useLogout>;
  items: PortalNavItem[];
  /** Счётчики в пунктах меню; без значения счётчика нет (модули задач и запросов — в своих фазах). */
  counts?: PortalNavCounts;
  children: ReactNode;
}) {
  const t = useTranslations();
  const { pathname, search } = useLocation();
  const role = me.user.role;
  const roleLabel = t(`portal.roles.${role}`);
  const menus = useShellMenus();
  useActivityKeepAlive();
  const header = useRef<HTMLElement>(null);
  const sheet = useRef<HTMLDialogElement>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const [profileContext, setProfileContext]=useState<string|null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  const closeMobileNav = useCallback(() => {
    if (drawer.current?.open) drawer.current.close();
    if (sheet.current?.open) sheet.current.close();
  }, []);
  const { compact, setCompact, topbar } = useCompactHeader(header, closeMobileNav);

  // Переход на другую страницу закрывает меню и лист и разворачивает шапку, как `navigate` прототипа.
  const { close: closeMenus } = menus;
  useEffect(() => {
    closeMenus();
    closeMobileNav();
    setCompact(false);
  }, [pathname, closeMenus, closeMobileNav, setCompact]);

  const openMobileNav = () => {
    if (!sheet.current || sheet.current.open) return;
    menus.close();
    sheet.current.showModal();
    setSheetOpen(true);
    sheet.current.querySelector<HTMLElement>("#mobile-nav-close")?.focus();
  };

  return (
    <div className="app-shell min-h-screen flex flex-col bg-canvas text-foreground">
      <header
        id="portal-header"
        className="sticky top-0 z-40 bg-white border-b border-border shadow-xs"
        data-compact={String(compact)}
        ref={header}
      >
        <div className="shell-topbar" inert={compact} {...topbar}>
          <button
            id="mobile-nav-trigger"
            type="button"
            className="shell-mobile-trigger shell-utility-button"
            aria-haspopup="dialog"
            aria-controls="mobile-nav-sheet"
            aria-expanded={sheetOpen}
            aria-label={t("portal.shell.navigation")}
            onClick={openMobileNav}
          >
            <Icon name="list" />
          </button>
          <div className="shell-brand">
            <Link id="brand-home-btn" to={roleHome(role)} className="shell-brand-button" aria-label={t("portal.shell.home")}>
              <img className="shell-brand-mark" src={brandMark} width="28" height="28" alt="" />
              <span className="brand-wordmark">IMBC</span>
            </Link>
            <span className="shell-brand-separator" aria-hidden="true">
              /
            </span>
            <span id="current-role-badge" className="shell-role-badge">
              {roleLabel}
            </span>
          </div>
          <div className="shell-utilities">
            <NoticeBell key={catalogDownloadContext(me.user)} me={me} open={menus.open==="notice"} onToggle={()=>menus.toggle("notice")} onClose={menus.close}/>
            <LanguageMenu open={menus.open === "lang"} onToggle={() => menus.toggle("lang")} onClose={menus.close} />
            <Link id="shell-help-btn" className="shell-utility-button shell-desktop-settings" to="/help" state={{ from: pathname+search }} aria-label={t("portalHelp.help")} aria-current={pathname==="/help"?"page":undefined}><Icon name="question" /></Link>
            <span className="shell-utility-divider shell-desktop-settings" aria-hidden="true" />
            <AccountMenu
              me={me}
              logout={logout}
              open={menus.open === "account"}
              onOpenProfile={()=>setProfileContext(catalogDownloadContext(me.user))}
              onToggle={() => menus.toggle("account")}
              onClose={menus.close}
            />
          </div>
        </div>
        <div className="shell-role-nav">
          <nav id="desktop-role-nav" className="shell-nav-inner" aria-label={t("portal.shell.sections", { role: roleLabel })}>
            <RoleNavItems items={items} mobile={false} counts={counts} />
          </nav>
        </div>
      </header>

      <main id="main-content" className="shell-content flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-8 py-6" tabIndex={-1}>
        <section id="view-final" className="space-y-5">
          {children}
        </section>
      </main>

      <MobileNavSheet
        sheet={sheet}
        drawer={drawer}
        items={items}
        counts={counts}
        roleLabel={roleLabel}
        me={me}
        logout={logout}
        onClose={() => {
          setSheetOpen(false);
          menus.close();
        }}
      />
      {profileContext===catalogDownloadContext(me.user)&&<AccountPanel key={profileContext} me={me} close={()=>setProfileContext(null)}/>}
      <ToastStack />
    </div>
  );
}
