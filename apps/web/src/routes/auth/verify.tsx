import { safeReturnTo } from "@imbc/contracts";
import { useSearchParams } from "react-router";
import { useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { AuthCard } from "@/portal/auth/auth-card";
import { useMe } from "@/lib/session";
import { AuthExit } from "@/portal/auth/auth-exit";

import { VerifyForm } from "./verify-form";

/**
 * Второй фактор: код из письма при входе с нового устройства (AUTH-03). «← Войти с другим адресом» — в шапке формы
 * над заголовком (редизайн 03.12.2026): это выход (`AuthExit`), а не ссылка на /login — сеанс уже начат.
 */
export function VerifyPage() {
  const [params] = useSearchParams();
  const t = useTranslations("verify");
  // Пояснение `auth.twoFactorHint` прототипа называет адрес, на который ушёл код; пока сеанс не прочитан, его нет.
  const session = useMe().data;
  const email = session?.otpDelivery === "development_code" ? null : session?.user.email;
  return (
    <AuthCard title={t("title")} hint={email ? t("hint", { email }) : undefined} lead={<AuthExit changeAccount />}>
      <PageTitle title={t("title")} />
      <VerifyForm returnTo={safeReturnTo(params.get("returnTo"))} />
    </AuthCard>
  );
}
