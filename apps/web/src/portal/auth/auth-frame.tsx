import { AuthPartners } from "../auth-partners";
import "../auth-partners.css";
import { type ReactNode, useEffect } from "react";
import { useTranslations } from "use-intl";

import { BrandMark, BrandWordmark } from "@/portal/ui/brand";

import { AuthLanguage } from "./auth-language";
import { AuthPanel } from "./auth-panel";
import { SUPPORT_EMAIL } from "./support";

export type AuthView = "login" | "register" | "verify" | "responsibility" | "nda";

/**
 * Рамка экранов входа (NFR-15, редизайн 03.12.2026): на ширине от 1024 px — две колонки, слева тёмная панель IMBC
 * (`AuthPanel`), справа форма на белом; уже 1024 px панель скрыта, сверху шапка 56 px с логотипом и языком.
 * В DOM рабочая зона идёт первой (форма читается раньше панели), колонки расставляет auth-layout.css.
 * Экраны входа стоят вне оболочки, поэтому `main#main-content` рисует сама рамка; `body[data-auth]`
 * (его ждёт auth.css) ставится на время показа и снимается при уходе — `show` и `hide` прототипа.
 * Внизу рабочей зоны — строка поддержки (`AuthSupport`).
 * Дети не завязаны на язык: смена языка не пересоздаёт их, введённое значение сохраняется.
 * Та же разметка — в теме Keycloak (infrastructure/keycloak/identity/src/login/frame.tsx; сверяет
 * apps/web/test/auth-frame-parity.test.ts).
 */
export function AuthFrame({ view, children }: { view: AuthView; children: ReactNode }) {
  const t = useTranslations("common");
  const partners = useTranslations("portal.auth");

  const logos = view === "login" ? <AuthPartners title={partners("partnersTitle")} previousLabel={partners("previousPartner")} nextLabel={partners("nextPartner")} membersLabel={partners("associationMembers")} associatesLabel={partners("associateMembers")} pauseLabel={partners("pausePartners")} playLabel={partners("playPartners")} /> : null;
  useEffect(() => {
    document.body.dataset.auth = view;
    return () => {
      delete document.body.dataset.auth;
    };
  }, [view]);

  return (
    <main id="main-content">
      <section id="auth-screen" data-i18n-ignore="">
        <div className="auth-work">
          <div className="auth-bar">
            <div className="auth-bar-inner">
              <span className="shell-brand auth-brand" role="img" aria-label={t("logoAlt")}>
                <BrandMark className="auth-brand-mark" />
                <BrandWordmark className="auth-brand-wordmark" />
              </span>
              <AuthLanguage />
            </div>
          </div>
          {logos}
          <div className="auth-content" data-auth-view={view}>
            {children}
          </div>
          <AuthSupport />
        </div>
        <AuthPanel view={view} />
      </section>
    </main>
  );
}

/**
 * Строка поддержки внизу рабочей зоны (бриф дизайнера 02.12.2026, «Низ правой зоны»): «Проблемы со входом?» и
 * ссылка mailto на адрес из `support.ts`. От 1024 px — тихая строка внизу правой колонки, уже — под формой
 * с целью нажатия от 44 px (auth-layout.css). Та же разметка — в теме Keycloak (src/login/frame.tsx).
 */
function AuthSupport() {
  const t = useTranslations("portal.auth");
  return (
    <p className="auth-support">
      <span>{t("support")}</span>{" "}
      <a className="auth-support-link" href={`mailto:${SUPPORT_EMAIL}`}>
        {SUPPORT_EMAIL}
      </a>
    </p>
  );
}
