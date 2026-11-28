import { useTranslations } from "use-intl";

import { useLogout } from "@/lib/session";
import { Icon } from "@/portal/ui/icon";

/**
 * Выход или вход другим адресом на шагах входа (код, ответственность, NDA), где сеанс уже начат.
 * Ссылка `auth-back` на /login тут не годится: сеанс остался бы жив, и вход вернул бы на тот же шаг.
 * Поэтому действие — кнопка с тем же классом, что и у ссылки «назад» прототипа; логика выхода — `useLogout`.
 * Страница «Аккаунт» оболочки по-прежнему использует `SessionExit`.
 */
export function AuthExit({ changeAccount = false }: { changeAccount?: boolean }) {
  const t = useTranslations("auth");
  const logout = useLogout();
  return (
    <>
      {logout.isError && (
        <p className="auth-error" role="alert">
          {t("logoutError")}
        </p>
      )}
      <button type="button" className="auth-back" onClick={() => logout.mutate()} disabled={logout.isPending}>
        <Icon name="arrow-left" />
        {t(changeAccount ? "changeAccount" : "signOut")}
      </button>
    </>
  );
}
