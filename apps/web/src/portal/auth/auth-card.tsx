import type { ReactNode } from "react";
import { Link } from "react-router";
import { useTranslations } from "use-intl";

import { Icon } from "@/portal/ui/icon";

/**
 * Карточка экрана входа — обёртка `.auth-single` из `register`/`invite`/`reset` прототипа:
 * ссылка `back`, `section.imbc-card.auth-card` и заголовок `header`. Ссылка «назад» ведёт на /login
 * (в прототипе `#auth/login`).
 */
export function AuthCard({
  title,
  hint,
  wide,
  back,
  icon,
  children,
}: {
  title: string;
  hint?: string;
  wide?: boolean;
  back?: boolean;
  /** Значок успеха над заголовком — `div.auth-success-icon` из `reset` прототипа. */
  icon?: string;
  children?: ReactNode;
}) {
  const t = useTranslations("portal.auth");
  return (
    <div className={wide ? "auth-single auth-wide" : "auth-single"}>
      {back && (
        <Link className="auth-back" to="/login">
          <Icon name="arrow-left" />
          {t("back")}
        </Link>
      )}
      <section className="imbc-card auth-card">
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
