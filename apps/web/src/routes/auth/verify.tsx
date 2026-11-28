import { safeReturnTo } from "@imbc/contracts";
import { useSearchParams } from "react-router";
import { useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { AuthCard } from "@/portal/auth/auth-card";

import { VerifyForm } from "./verify-form";

/** Второй фактор: код из письма при входе с нового устройства (AUTH-03). */
export function VerifyPage() {
  const [params] = useSearchParams();
  const t = useTranslations("verify");
  return (
    <AuthCard title={t("title")} hint={t("hint")}>
      <PageTitle title={t("title")} />
      <VerifyForm returnTo={safeReturnTo(params.get("returnTo"))} />
    </AuthCard>
  );
}
