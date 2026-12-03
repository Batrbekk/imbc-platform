import { DEFAULT_LOCALE, safeReturnTo } from "@imbc/contracts";
import { useEffect } from "react";
import { useSearchParams } from "react-router";
import { useLocale, useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { SessionStatus } from "@/components/auth/session-status";
import { isLocale } from "@/i18n/locale";
import { passwordResetUrl } from "@/lib/api";
import { leaveApp } from "@/lib/leave-app";

/**
 * P2-04 (QA 02.12.2026), AUTH-01: the direct address `/reset-password` (`#auth/reset` of the design) leads into the same
 * recovery as «Забыли пароль?» on the sign-in screen — the BFF opens the IMBC recovery screen of the identity service.
 * The address does not stay in the history; `returnTo` is only a local path.
 */
export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const current = useLocale();
  const locale = isLocale(current) ? current : DEFAULT_LOCALE;
  const t = useTranslations("portal.auth");
  const url = passwordResetUrl(safeReturnTo(params.get("returnTo")), locale);
  useEffect(() => {
    leaveApp(url, { replace: true });
  }, [url]);
  return (
    <>
      <PageTitle title={t("reset")} />
      <SessionStatus />
    </>
  );
}
