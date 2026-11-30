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
  const [dialog, setDialog] = useState<"block" | "role" | "email" | null>(null);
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
    done: () => t("passwordResetSent", { email: account.email }),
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
  const items: RowMenuItem[] = [
    ...(offered.resend ? [{ id: "admin-user-resend", label: t("resendInvitation"), icon: "envelope-simple", onSelect: () => immediate(resend) }] : []),
    ...(offered.unblock ? [{ id: "admin-user-unblock", label: t("unblock"), icon: "lock-open", onSelect: () => immediate(unblock) }] : []),
    ...(offered.changeRole ? [{ id: "admin-user-role", label: t("changeRole"), icon: "user-switch", onSelect: () => setDialog("role") }] : []),
    ...(offered.changeEmail ? [{ id: "admin-user-email", label: t("changeEmail"), icon: "at", onSelect: () => setDialog("email") }] : []),
    ...(offered.passwordReset
      ? [{ id: "admin-user-reset", label: t("sendPasswordReset"), icon: "key", onSelect: () => immediate(passwordReset) }]
      : []),
    ...(offered.block
      ? [{ id: "admin-user-block", label: t("block"), icon: "lock", danger: true, onSelect: () => { block.reset(); setDialog("block"); } }]
      : []),
  ];
  return (
    <>
      <span ref={trigger} className="contents" aria-busy={pending || undefined}>
        <RowMenu name={account.email} fa="admin-user-menu" fv={account.id} items={pending ? [] : items} />
      </span>

      {offered.block && dialog === "block" && (
        <Panel
          open
          alert
          icon="lock"
          title={t("blockConfirmTitle", { email: account.email })}
          onClose={() => {
            if (!block.isPending) setDialog(null);
          }}
          footer={
            <>
              <PortalButton label={t("cancel")} disabled={block.isPending} onClick={() => setDialog(null)} />
              <PortalButton
                danger
                label={t("block")}
                disabled={block.isPending}
                onClick={() => block.run(undefined, { onSuccess: () => setDialog(null) })}
              />
            </>
          }
        >
          <div className="space-y-2">
            <strong className="wrap-anywhere">{account.email}</strong>
            <p>{t("blockConfirmText")}</p>
            {block.isError && (
              <p className="admin-error" role="alert">
                {problem(block.error)}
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
