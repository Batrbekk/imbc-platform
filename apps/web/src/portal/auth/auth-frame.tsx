import { type ReactNode, useEffect } from "react";

import brandMark from "@/portal/assets/brand.svg";

import { AuthLanguage } from "./auth-language";

export type AuthView = "login" | "register" | "verify" | "responsibility" | "nda";

/**
 * Рамка экранов входа — разметка, которую `show` прототипа кладёт в `#auth-screen`.
 * Экраны входа стоят вне оболочки, поэтому `main#main-content` рисует сама рамка; `body[data-auth]`
 * (его ждёт auth.css) ставится на время показа и снимается при уходе — `show` и `hide`.
 * Дети не завязаны на язык: смена языка не пересоздаёт их, введённое значение сохраняется.
 */
export function AuthFrame({ view, children }: { view: AuthView; children: ReactNode }) {
  useEffect(() => {
    document.body.dataset.auth = view;
    return () => {
      delete document.body.dataset.auth;
    };
  }, [view]);

  return (
    <main id="main-content">
      <section id="auth-screen" data-i18n-ignore="">
        <div className="auth-bar">
          <div className="auth-bar-inner">
            <span className="shell-brand auth-brand">
              <img src={brandMark} width={28} height={28} alt="" />
              <span className="brand-wordmark">IMBC</span>
            </span>
            <AuthLanguage />
          </div>
        </div>
        <div className="auth-content" data-auth-view={view}>
          {children}
        </div>
      </section>
    </main>
  );
}
