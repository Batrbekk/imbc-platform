import { roleHome, type Role } from "@imbc/contracts";
import { useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import { useTranslations } from "use-intl";

import type { Me, useLogout } from "@/lib/session";
import { Icon } from "@/portal/ui/icon";

/** Код роли на аватаре, когда имени нет (`RBAC.active.code` в js/rbac.js). */
const ROLE_CODE: Record<Role, string> = {
  operator: "OP",
  observer: "OBS",
  director: "GD",
  manufacturer: "MFR",
  expert: "SME",
  administrator: "ADM",
};

/** Инициалы человека — `UI.personInitials` из js/ui.js: первые буквы двух первых слов. */
function personInitials(name: string | null | undefined): string {
  return String(name ?? "")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? "")
    .join("")
    .toLocaleUpperCase();
}

/**
 * Вторая строка сводки — организация. Для SME и администратора это подпись IMBC, как в прототипе;
 * у остальных ролей названия организации в `Me` нет, строка не выводится.
 */
const CONTEXT: Partial<Record<Role, string>> = { expert: "smeAccount", administrator: "adminAccount" };

type Logout = ReturnType<typeof useLogout>;

/**
 * Кнопка выхода: в меню аккаунта — `shellOption('logout', …)`, в мобильном листе — кнопка
 * `.shell-mobile-setting` из index.html.
 */
export function LogoutOption({ me, logout, mobile }: { me: Me; logout: Logout; mobile: boolean }) {
  const t = useTranslations();
  return (
    <>
      {/* Имя кнопки называет действие и адрес из сводки аккаунта (WCAG 2.5.3). */}
      <button
        className={mobile ? "shell-mobile-setting" : "shell-menu-option"}
        type="button"
        data-shell-action="logout"
        aria-label={t("nav.signOutAs", { email: me.user.email })}
        disabled={logout.isPending}
        onClick={() => logout.mutate()}
      >
        <Icon name="sign-out" />
        <span data-shell-copy={mobile ? "logout" : undefined}>{t("portal.shell.logout")}</span>
      </button>
      {logout.isError && (
        <p className="shell-menu-error" role="alert">
          {t("auth.logoutError")}
        </p>
      )}
    </>
  );
}

/** Меню аккаунта — `#account-menu` из `renderShell` прототипа: сводка, «Мой профиль», «Обзор», «Выйти». */
export function AccountMenu({
  me,
  logout,
  open,
  onToggle,
  onClose,
}: {
  me: Me;
  logout: Logout;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
}) {
  const t = useTranslations();
  const navigate = useNavigate();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const { role, fullName, email } = me.user;
  const label = t(`portal.roles.${role}`);
  const context = CONTEXT[role];

  useEffect(() => {
    if (open) panel.current?.querySelector<HTMLElement>('[aria-pressed="true"], button')?.focus({ preventScroll: true });
  }, [open]);

  const go = (to: string) => {
    onClose();
    void navigate(to);
  };

  return (
    <div className="shell-account-control">
      <button
        aria-expanded={open}
        aria-controls="account-menu"
        id="shell-account-btn"
        type="button"
        className="shell-utility-button shell-avatar"
        aria-label={fullName ? `${t("portal.shell.account")} — ${fullName}` : t("portal.shell.account")}
        title={fullName ?? ""}
        ref={trigger}
        onClick={() => {
          onToggle();
          if (open) trigger.current?.focus({ preventScroll: true });
        }}
      >
        <span id="avatar-initials">{personInitials(fullName) || ROLE_CODE[role]}</span>
      </button>
      <div id="account-menu" className="shell-menu" hidden={!open} ref={panel}>
        <div className="shell-account-summary">
          <strong>{fullName ?? label}</strong>
          {context && <span>{t(`portal.shell.${context}`)}</span>}
          <span translate="no">{email}</span>
        </div>
        <button className="shell-menu-option" type="button" data-shell-action="profile" onClick={() => go("/account")}>
          <Icon name="user-circle" />
          <span>{t("portal.shell.myProfile")}</span>
        </button>
        <button className="shell-menu-option" type="button" data-shell-action="home" onClick={() => go(roleHome(role))}>
          <Icon name="squares-four" />
          <span>{t("portal.shell.overview")}</span>
        </button>
        {/* Меню не закрывается: пока идёт выход, кнопка недоступна, при сбое здесь же сообщение. */}
        <LogoutOption me={me} logout={logout} mobile={false} />
      </div>
    </div>
  );
}
