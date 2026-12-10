import type { ReactNode } from "react";
import { Link } from "react-router";
import { useTranslations } from "use-intl";

import { Icon } from "@/portal/ui/icon";

/**
 * Карточка экрана входа — обёртка `.auth-single` из `register`/`invite`/`reset` прототипа:
 * `section.imbc-card.auth-card` и заголовок `header`. Ссылка «← Вернуться ко входу» стоит в шапке формы над
 * заголовком (редизайн 03.12.2026; в прототипе — над карточкой) и ведёт на /login (в прототипе `#auth/login`).
 * Рамку и тень карточки снимает auth-layout.css: форма лежит на белом.
 */
export function AuthCard({
  title,
  hint,
  wide,
  back,
  lead,
  icon,
  children,
}: {
  title: string;
  hint?: ReactNode;
  wide?: boolean;
  back?: boolean;
  /** Своё действие в шапке формы вместо ссылки «назад» (шаг кода: выход и вход другим адресом, `AuthExit`). */
  lead?: ReactNode;
  /** Значок успеха над заголовком — `div.auth-success-icon` из `reset` прототипа. */
  icon?: string;
  children?: ReactNode;
}) {
  const t = useTranslations("portal.auth");
  return (
    <div className={wide ? "auth-single auth-wide" : "auth-single"}>
      <section className="imbc-card auth-card">
        {back && (
          <Link className="auth-back" to="/login">
            <Icon name="arrow-left" />
            {t("back")}
          </Link>
        )}
        {lead}
        {icon && (
          <div className="auth-success-icon">
            <Icon name={icon} />
          </div>
        )}
        <header className="auth-heading">
          <h1>{title}</h1>
          {hint && <p>{hint}</p>}
        </header>
        {children}
      </section>
    </div>
  );
}
