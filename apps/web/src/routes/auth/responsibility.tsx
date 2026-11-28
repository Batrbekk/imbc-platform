import { safeReturnTo } from "@imbc/contracts";
import { useSearchParams } from "react-router";
import { useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { AuthCard } from "@/portal/auth/auth-card";

import { AcceptButton } from "./accept-button";

/** Диалог ответственности при первом входе (AUTH-10). Без согласия остальные маршруты закрыты. */
export function ResponsibilityPage() {
  const [params] = useSearchParams();
  const t = useTranslations("responsibility");
  return (
    <AuthCard title={t("title")}>
      <PageTitle title={t("title")} />
      {/* Текст согласия — абзац карточки, как пояснение `resetSent` в `reset` прототипа. */}
      <p>{t("text")}</p>
      <AcceptButton returnTo={safeReturnTo(params.get("returnTo"))} />
    </AuthCard>
  );
}
