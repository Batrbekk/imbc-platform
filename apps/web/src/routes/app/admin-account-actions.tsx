import type {
  AdminAccount,
  AdminAccountResult,
  OrganizationType,
} from "@imbc/contracts";
import { useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { Button as PortalButton } from "@/portal/ui/button";
import { Panel } from "@/portal/ui/panel";
import { RowMenu, type RowMenuItem } from "@/portal/ui/row-menu";
import { api } from "@/lib/api";

import { useAdminAction, useAnnounce, useProblemMessage } from "./admin-actions";
import { ChangeEmailDialog, ChangeRoleDialog } from "./admin-dialogs";

/**
 * Какие действия предлагаются аккаунту (интерфейс только прячет — права проверяет сервер, GEN-08).
 * Повтор приглашения — только `invited`: у `inactive` пароль восстанавливают через «Забыли пароль»
 * на странице входа. Себя не блокируют и себе роль не меняют; роль меняется только у сотрудника IMBC,
 * почта-логин — только у производителя (ADM-05).
 */
function accountActions(account: AdminAccount, organizationType: OrganizationType, isSelf: boolean) {
  return {
    resend: account.state === "invited",
    block: !isSelf && account.state !== "blocked",
    unblock: account.state === "blocked",
    changeRole: !isSelf && organizationType === "imbc",
    changeEmail: !isSelf && account.role === "manufacturer",
    // Решение владельца 30.11.2026 (AUTH-08): ссылка сброса пароля — только активной учётной записи.
    passwordReset: !isSelf && account.state === "active",
  };
}

/**
 * Меню действий строки аккаунта (ADM-02, ADM-05, AUTH-06). Повтор приглашения и разблокировка идут
 * сразу; блокировка — после подтверждения, смена роли и почты — в диалоге с последствием. Диалоги
 * возвращают фокус на кнопку меню. Пока запрос в пути, кнопка показывает Spinner, а пункты недоступны.
 */
export function AccountActions({
  account,
  organizationType,
  isSelf,
}: {
  account: AdminAccount;
  organizationType: OrganizationType;
  isSelf: boolean;
}) {
  const t = useTranslations("adminAccounts");
  const problem = useProblemMessage();
  const announce = useAnnounce();
  const trigger = useRef<HTMLSpanElement>(null);
  const [dialog, setDialog] = useState<"block" | "unblock" | "role" | "email" | null>(null);
  const offered = accountActions(account, organizationType, isSelf);
  const path = `/v1/admin/accounts/${account.id}`;

  const resend = useAdminAction({
    request: () => api<unknown>(`${path}/invitation`, { method: "POST" }),
    done: () => t("invitationResent"),
  });
  const unblock = useAdminAction({
    request: () => api<AdminAccountResult>(`${path}/unblock`, { method: "POST" }),
    // Неактивный до блокировки аккаунт остаётся inactive: путь назад — сброс пароля (AUTH-07). Не входивший
    // возвращается в invited: ссылка из прежнего приглашения могла устареть — приглашение шлют снова.
    done: (result) =>
      result.account.state === "inactive"
        ? t("unblockedInactive", { email: account.email })
        : result.account.state === "invited"
          ? t("unblockedInvited", { email: account.email })
          : t("unblocked", { email: account.email }),
  });
  const passwordReset = useAdminAction({
    request: () => api<AdminAccountResult>(`${path}/password-reset`, { method: "POST" }),
    // Ссылку получает только пользователь: администратору — лишь итог (ссылки в ответе нет).
    done: () => t("passwordResetSent"),
  });
  const block = useAdminAction({
    request: () => api<AdminAccountResult>(`${path}/block`, { method: "POST" }),
    done: () => t("blocked", { email: account.email }),
  });
  const immediate = (action: typeof resend | typeof unblock | typeof passwordReset) =>
    action.run(undefined, {
      onError: (error) => announce({ tone: "error", text: problem(error) }),
    });

  if (!Object.values(offered).some(Boolean)) return null;
  const pending = resend.isPending || unblock.isPending || block.isPending || passwordReset.isPending;
  const close = (open: boolean) => {
    if (!open) setDialog(null);
  };
  // Диалоги смены роли и почты возвращают фокус на кнопку «⋯» строки.
  const menuButton = {
    get current() {
      return trigger.current?.querySelector<HTMLElement>("button[data-row-menu]") ?? null;
    },
  };

  // Меню строки и подтверждение — портальные (`ui.menu`, шторка `alert` прототипа `admin-confirmation`).
  // ADM-02, ADM-05: порядок прототипа `user-menu` — приглашение, почта входа, сброс пароля, блокировка последней.
  // «Сменить роль» (AUTH-06) в прототипе нет — пункт оставлен после почты.
  const items: RowMenuItem[] = [
    ...(offered.resend ? [{ id: "admin-user-resend", label: t("resendInvitation"), icon: "envelope-simple", onSelect: () => immediate(resend) }] : []),
    ...(offered.changeEmail ? [{ id: "admin-user-email", label: t("editLoginEmail"), icon: "pencil-simple", onSelect: () => setDialog("email") }] : []),
    ...(offered.changeRole ? [{ id: "admin-user-role", label: t("editUser"), icon: "pencil-simple", onSelect: () => setDialog("role") }] : []),
    ...(offered.passwordReset
      ? [{ id: "admin-user-reset", label: t("sendPasswordReset"), icon: "key", onSelect: () => immediate(passwordReset) }]
      : []),
    ...(offered.unblock ? [{ id: "admin-user-unblock", label: t("unblock"), icon: "shield-check", onSelect: () => { unblock.reset(); setDialog("unblock"); } }] : []),
    ...(offered.block
      ? [{ id: "admin-user-block", label: t("block"), icon: "shield-check", danger: true, onSelect: () => { block.reset(); setDialog("block"); } }]
      : []),
  ];
  // Прототип `confirm()`: заголовок — само действие, имя пользователя жирным, под ним последствие.
  const confirmAction = dialog === "block" && offered.block ? block : dialog === "unblock" && offered.unblock ? unblock : null;
  return (
    <>
      <span ref={trigger} className="contents" aria-busy={pending || undefined}>
        <RowMenu name={account.email} fa="admin-user-menu" fv={account.id} items={pending ? [] : items} />
      </span>

      {confirmAction && (
        <Panel
          open
          alert
          icon="shield-check"
          kind="admin-confirmation"
          title={t(dialog === "block" ? "block" : "unblock")}
          onClose={() => {
            if (!confirmAction.isPending) setDialog(null);
          }}
          footer={
            <>
              <PortalButton label={t("cancel")} disabled={confirmAction.isPending} onClick={() => setDialog(null)} />
              <PortalButton
                danger
                label={t(dialog === "block" ? "block" : "unblock")}
                disabled={confirmAction.isPending}
                onClick={() => confirmAction.run(undefined, { onSuccess: () => setDialog(null) })}
              />
            </>
          }
        >
          <div className="space-y-2">
            <strong className="wrap-anywhere">{account.fullName || account.email}</strong>
            <p className="section-subtitle">{t(dialog === "block" ? "blockBody" : "unblockBody")}</p>
            {/* ADM-02, AUTH-07: последствие блокировки из брифа (сеансы, доверие к устройствам) — прототип его не называет. */}
            {dialog === "block" && <p className="section-subtitle">{t("blockConfirmText")}</p>}
            {confirmAction.isError && (
              <p className="admin-error" role="alert">
                {problem(confirmAction.error)}
              </p>
            )}
          </div>
        </Panel>
      )}
      {offered.changeRole && (
        <ChangeRoleDialog account={account} open={dialog === "role"} onOpenChange={close} finalFocus={menuButton} />
      )}
      {offered.changeEmail && (
        <ChangeEmailDialog account={account} open={dialog === "email"} onOpenChange={close} finalFocus={menuButton} />
      )}
    </>
  );
}
