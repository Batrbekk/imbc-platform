import { useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";

import { RegisterForm } from "./register-form";

/** Самостоятельная регистрация производителя (MAN-02, AUTH-01). Карточку и заголовок h1 рисует форма. */
export function RegisterPage() {
  const t = useTranslations("register");
  return (
    <>
      <PageTitle title={t("title")} />
      <RegisterForm />
    </>
  );
}
