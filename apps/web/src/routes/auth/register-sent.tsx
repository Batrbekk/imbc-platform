import type { UseMutationResult } from "@tanstack/react-query";
import { Link } from "react-router";
import { useTranslations } from "use-intl";

import { ApiError } from "@/lib/api";
import { AuthCard } from "@/portal/auth/auth-card";
import { AuthError } from "@/portal/auth/auth-parts";

/**
 * Состояние «письмо отправлено» (MAN-01, AUTH-01) — карточка по `reset` прототипа: значок успеха, заголовок, пояснение
 * и кнопка в конце. Повторная отправка с отсчётом — вторичная кнопка; мутацию и отсчёт ведёт форма.
 */
export function RegisterSent({
  email,
  resend,
  seconds,
  secondsLabel,
}: {
  email: string;
  resend: UseMutationResult<unknown, Error, void>;
  seconds: number;
  secondsLabel: string;
}) {
  const t = useTranslations("register");
  const common = useTranslations("common");
  return (
    <AuthCard title={t("successTitle")} icon="envelope-simple-open">
      <p role="status">{t("success", { email })}</p>
      <p>{t("deliveryHint")}</p>
      {resend.isSuccess && <p role="status">{t("resendAccepted")}</p>}
      {resend.isError && (
        <AuthError id="auth-resend-error">
          {resend.error instanceof ApiError && resend.error.status === 429 ? t("rateLimited") : t("requestError")}
        </AuthError>
      )}
      <button
        type="button"
        className="button button--secondary auth-submit"
        disabled={resend.isPending || seconds > 0}
        aria-busy={resend.isPending ? "true" : undefined}
        onClick={() => resend.mutate()}
      >
        <span>{seconds > 0 ? secondsLabel : t("resend")}</span>
      </button>
      <Link className="button button--primary auth-submit" to="/login">
        {common("signIn")}
      </Link>
    </AuthCard>
  );
}
