import { useEffect, useState, type ReactNode } from "react";
import type { KcContext } from "./KcContext";
import { AuthFrame } from "./frame";
import { ClientErrors, type Ui, validateForm } from "./parts";
import { LoginPage, OtpPage, ResetPasswordPage, UpdatePasswordPage } from "./pages-forms";
import {
  ErrorPage,
  IdpLinkConfirmPage,
  IdpLinkEmailPage,
  InfoPage,
  LogoutConfirmPage,
  PageExpiredPage,
  SelectAuthenticatorPage,
  TermsPage,
  UnavailablePage,
  VerifyEmailPage,
} from "./pages-notices";
import { ProfilePage } from "./pages-profile";
import { copy, getLocale } from "./translations";

/**
 * Страницы сервиса идентификации в виде утверждённого дизайна портала (экраны входа js/auth.js прототипа).
 * Пароль вводится и проверяется только здесь (AUTH-01): формы отправляются на подписанные адреса сервиса.
 */
export default function KcPage({ kcContext: kc }: { kcContext: KcContext }) {
  const locale = getLocale(kc.locale?.currentLanguageTag);
  const t = copy[locale];
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Ввод в поле с ошибкой проверки снимает её у этого поля; остальные остаются до следующей отправки.
  useEffect(() => {
    const clear = (event: Event) => {
      const id = event.target instanceof Element ? event.target.id : "";
      if (id) setErrors((current) => (id in current ? Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)) : current));
    };
    document.addEventListener("input", clear);
    return () => document.removeEventListener("input", clear);
  }, []);
  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = t.platform;
    const secure = location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `NEXT_LOCALE=${locale}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
    // Возврат назад из кэша страниц: кнопки снова доступны.
    const reset = () => setSubmitting(false);
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, [locale, t.platform]);

  const freshLoginUrl = `/api/auth/login?locale=${locale}`;
  const ui: Ui = {
    t,
    locale,
    submitting,
    onSubmit: (event) => {
      // Кнопка с formNoValidate («Отмена» действия приложения) уходит без проверки, как и прежде.
      const submitter = (event.nativeEvent as SubmitEvent).submitter;
      const found = submitter?.hasAttribute("formnovalidate") ? {} : validateForm(event.currentTarget, t);
      setErrors(found);
      const first = Object.keys(found)[0];
      if (first) {
        event.preventDefault();
        document.getElementById(first)?.focus();
        return;
      }
      setSubmitting(true);
    },
    freshLoginUrl,
    backUrl: kc.pageId === "login-reset-password.ftl" ? freshLoginUrl : kc.url.loginUrl || freshLoginUrl,
  };
  return (
    <AuthFrame view={viewOf(kc.pageId)} kc={kc} t={t} locale={locale}>
      <ClientErrors value={errors}>{page(kc, ui)}</ClientErrors>
    </AuthFrame>
  );
}

/** Значение body[data-auth] и data-auth-view: имя экрана прототипа, где он совпадает, иначе — страница сервиса. */
function viewOf(pageId: KcContext["pageId"]) {
  if (pageId === "login.ftl" || pageId === "login-username.ftl" || pageId === "login-password.ftl") return "login";
  if (pageId === "login-reset-password.ftl") return "reset";
  if (pageId === "login-update-password.ftl") return "invite";
  return pageId.replace(/\.ftl$/, "");
}

function page(kc: KcContext, ui: Ui): ReactNode {
  switch (kc.pageId) {
    case "login.ftl":
    case "login-username.ftl":
    case "login-password.ftl":
      return <LoginPage kc={kc} ui={ui} />;
    case "login-reset-password.ftl":
      return <ResetPasswordPage kc={kc} ui={ui} />;
    case "login-update-password.ftl":
      return <UpdatePasswordPage kc={kc} ui={ui} />;
    case "login-verify-email.ftl":
      return <VerifyEmailPage kc={kc} ui={ui} />;
    case "info.ftl":
      return <InfoPage kc={kc} ui={ui} />;
    case "error.ftl":
      return <ErrorPage kc={kc} ui={ui} />;
    case "login-page-expired.ftl":
      return <PageExpiredPage kc={kc} ui={ui} />;
    case "logout-confirm.ftl":
      return <LogoutConfirmPage kc={kc} ui={ui} />;
    case "login-update-profile.ftl":
    case "idp-review-user-profile.ftl":
    case "update-email.ftl":
      return <ProfilePage kc={kc} ui={ui} />;
    case "login-otp.ftl":
      return <OtpPage kc={kc} ui={ui} />;
    case "select-authenticator.ftl":
      return <SelectAuthenticatorPage kc={kc} ui={ui} />;
    case "login-idp-link-confirm.ftl":
      return <IdpLinkConfirmPage kc={kc} ui={ui} />;
    case "login-idp-link-email.ftl":
      return <IdpLinkEmailPage kc={kc} ui={ui} />;
    case "terms.ftl":
      return <TermsPage kc={kc} ui={ui} />;
    default:
      // Unconfigured identity methods never expose a vendor/default page.
      return <UnavailablePage kc={kc} ui={ui} />;
  }
}
