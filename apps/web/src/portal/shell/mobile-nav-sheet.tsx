import { type MouseEvent, type RefObject, useState } from "react";
import { Link, useLocation } from "react-router";
import { useTranslations } from "use-intl";

import type { Me, useLogout } from "@/lib/session";
import { Icon } from "@/portal/ui/icon";

import { LogoutOption } from "./account-menu";
import { CurrentLanguageCode, LanguageOptions } from "./language-menu";
import type { PortalNavItem } from "./portal-nav";
import { type PortalNavCounts, RoleNavItems } from "./role-nav";

/** Щелчок по подложке модального `<dialog>` (вне его рамки) закрывает его — как в js/app.js. */
function closeOnBackdrop(event: MouseEvent<HTMLDialogElement>) {
  const dialog = event.currentTarget;
  if (event.target !== dialog) return;
  const box = dialog.getBoundingClientRect();
  if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom)
    dialog.close();
}

/**
 * Мобильный лист меню (`#mobile-nav-sheet`) и нижний лист выбора языка (`#mobile-language-drawer`) —
 * нативные модальные `<dialog>`, как в прототипе: фокус, Escape и подложку даёт браузер.
 * Открывает лист кнопка в шапке (`PortalShell`), закрывают — крестик, Escape, подложка и переход.
 */
export function MobileNavSheet({
  sheet,
  drawer,
  items,
  counts,
  roleLabel,
  me,
  logout,
  onClose,
}: {
  sheet: RefObject<HTMLDialogElement | null>;
  drawer: RefObject<HTMLDialogElement | null>;
  items: PortalNavItem[];
  counts?: PortalNavCounts;
  roleLabel: string;
  me: Me;
  logout: ReturnType<typeof useLogout>;
  onClose: () => void;
}) {
  const t = useTranslations("portal.shell");
  const loc = useLocation(), help = useTranslations("portalHelp");
  const news = useTranslations("portalNews");
  const [drawerOpen, setDrawerOpen] = useState(false);

  const closeSheet = () => {
    if (drawer.current?.open) drawer.current.close();
    if (sheet.current?.open) sheet.current.close();
  };

  return (
    <>
      <dialog
        id="mobile-nav-sheet"
        className="mobile-nav-sheet"
        aria-labelledby="mobile-nav-title"
        ref={sheet}
        onClose={onClose}
        onClick={closeOnBackdrop}
      >
        <header className="mobile-nav-header">
          <div>
            <h2 id="mobile-nav-title" data-shell-copy="navigation">
              {t("navigation")}
            </h2>
            <span id="mobile-role-badge" className="shell-role-badge">
              {roleLabel}
            </span>
          </div>
          {/* autofocus прототипа: фокус на крестик ставит оболочка после showModal (React не выводит атрибут). */}
          <button type="button" id="mobile-nav-close" className="shell-utility-button" aria-label={t("close")} onClick={closeSheet}>
            <Icon name="x" />
          </button>
        </header>
        <nav id="mobile-role-nav" className="mobile-nav-items" aria-label={t("sections", { role: roleLabel })}>
          <RoleNavItems items={items} mobile counts={counts} onNavigate={closeSheet} />
        </nav>
        <div className="mobile-nav-settings">
          <button
            id="mobile-language-trigger"
            type="button"
            className="shell-mobile-setting"
            aria-haspopup="dialog"
            aria-controls="mobile-language-drawer"
            aria-expanded={drawerOpen}
            onClick={() => {
              drawer.current?.showModal();
              setDrawerOpen(true);
              drawer.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
            }}
          >
            <Icon name="globe" />
            <span data-shell-copy="language">{t("language")}</span>
            <span id="mobile-current-language" className="shell-mobile-setting-value">
              <CurrentLanguageCode />
            </span>
            <Icon name="caret-right" />
          </button>
          {(me.user.role === "observer" || me.user.role === "director") && <Link className="shell-mobile-setting" to="/news" onClick={closeSheet}><Icon name="newspaper"/><span>{news("title")}</span></Link>}
          <LogoutOption me={me} logout={logout} mobile />
          <Link id="mobile-help-btn" className="shell-mobile-setting" to="/help" state={{from:loc.pathname+loc.search}} onClick={closeSheet}><Icon name="question"/><span>{help("help")}</span></Link>
        </div>
      </dialog>
      <dialog
        id="mobile-language-drawer"
        className="shell-language-drawer"
        aria-labelledby="mobile-language-title"
        ref={drawer}
        onClose={() => setDrawerOpen(false)}
        onClick={closeOnBackdrop}
      >
        <header className="mobile-nav-header">
          <h2 id="mobile-language-title" data-shell-copy="language">
            {t("language")}
          </h2>
          <button
            type="button"
            id="mobile-language-close"
            className="shell-utility-button"
            aria-label={t("close")}
            onClick={() => drawer.current?.close()}
          >
            <Icon name="x" />
          </button>
        </header>
        <div id="mobile-language-options" className="shell-mobile-menu">
          <LanguageOptions
            onSelect={() => drawer.current?.close()}
          />
        </div>
      </dialog>
    </>
  );
}
