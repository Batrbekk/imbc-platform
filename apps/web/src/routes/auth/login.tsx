import { DEFAULT_LOCALE } from "@imbc/contracts";
import { useEffect, useMemo } from "react";
import { useSearchParams } from "react-router";
import { useLocale, useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { SessionStatus } from "@/components/auth/session-status";
import { isLocale } from "@/i18n/locale";
import { loginUrl, passwordResetUrl } from "@/lib/api";
import { leaveApp } from "@/lib/leave-app";
import { resolveLoginState } from "@/lib/login-state";
import { AuthCard } from "@/portal/auth/auth-card";
import { AuthLink } from "@/portal/auth/auth-parts";
import { Icon } from "@/portal/ui/icon";

/** Вход идёт через BFF: /api/auth/login → Keycloak → /api/auth/callback (ADR-04). */
export function LoginPage() {
  const [params] = useSearchParams();
  const t = useTranslations("login");
  const portal = useTranslations("portal.auth");
  const current = useLocale();
  const locale = isLocale(current) ? current : DEFAULT_LOCALE;
  const state = useMemo(() => resolveLoginState(params, locale), [params, locale]);
  const redirectUrl = state.kind === "redirect" ? state.url : undefined;

  // Без ошибки и без выхода страница сразу уходит в BFF; адрес /login не остаётся в истории.
  useEffect(() => {
    if (redirectUrl) leaveApp(redirectUrl, { replace: true });
  }, [redirectUrl]);

  if (state.kind === "redirect") {
    return (
      <>
        <PageTitle title={t("title")} />
        <SessionStatus />
      </>
    );
  }

  const signedOut = state.kind === "signedOut";
  const known = state.kind === "error" ? state.error : undefined;
  // Карточка `login` прототипа без формы и ролей: пароль вводится на странице сервиса идентификации (AUTH-01).
  // Заголовок и подсказка — `login`/`loginHint` прототипа, как на странице входа сервиса идентификации; у «Вы вышли» свои.
  // Подсказка «после пароля может потребоваться код» (`login.securityHint`) не выводится: в дизайне для неё нет класса.
  return (
    <AuthCard
      title={signedOut ? t("signedOutTitle") : portal("login")}
      hint={signedOut ? t("signedOutDescription") : portal("loginHint")}
    >
      <PageTitle title={t("title")} />
      {known && (
        <p className="auth-error" role="alert">
          {t(`errors.${known}`)}
        </p>
      )}
      <a className="button button--primary auth-submit" href={loginUrl(state.target, locale, "login")}>
        <span>{t(signedOut ? "signInAgain" : known === "no_account" ? "useAnotherEmail" : "button")}</span>
        <Icon name="arrow-right" />
      </a>
      <div className="auth-entry-links">
        <div>
          <span>{portal("forManufacturers")}</span>
          <AuthLink to="/register" label={portal("registerLink")} />
        </div>
        <AuthLink href={passwordResetUrl(state.target, locale)} label={portal("forgot")} />
      </div>
    </AuthCard>
  );
}
