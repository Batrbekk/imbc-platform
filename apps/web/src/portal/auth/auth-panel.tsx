import { useTranslations } from "use-intl";

import { BrandMark, BrandWordmark } from "@/portal/ui/brand";
import { Icon } from "@/portal/ui/icon";

import type { AuthView } from "./auth-frame";

/**
 * Подпись под логотипом — название организации из `common.logoAlt` без повторного «IMBC — » (NFR-15).
 * Русского и казахского официального названия в репозитории нет, поэтому во всех языках подпись английская,
 * как на логотипе заказчика; когда IMBC подтвердит названия, меняется только `logoAlt`.
 */
function brandCaption(logoAlt: string) {
  return logoAlt.replace(/^IMBC\s*[—–-]\s*/, "");
}

const POINTS = [
  ["seal-check", "loginPoint1"],
  ["factory", "loginPoint2"],
  ["chart-line-up", "loginPoint3"],
] as const;

const STEPS = [
  ["01", "step1Title", "step1Text"],
  ["02", "step2Title", "step2Text"],
  ["03", "step3Title", "step3Text"],
] as const;

/**
 * Левая панель экранов входа (видна от 1024 px): логотип с подписью, содержание экрана, «© 2026 IMBC».
 * Вход, код и шаги после входа — назначение платформы в трёх тезисах (раздел 2 спецификации); регистрация —
 * три шага подключения производителя (MAN-01, AUTH-01: ссылка на пароль действует 72 часа; REV — проверка IMBC).
 * Заголовок панели — h2: единственный h1 страницы стоит у формы, и форма идёт в DOM раньше панели.
 */
export function AuthPanel({ view }: { view: AuthView }) {
  const t = useTranslations("authPanel");
  const common = useTranslations("common");
  const logoAlt = common("logoAlt");
  return (
    <aside className="auth-panel" aria-labelledby="auth-panel-title">
      <div className="auth-panel-inner">
        <div className="auth-panel-brand">
          <span className="auth-panel-logo" role="img" aria-label={logoAlt}>
            <BrandMark className="auth-panel-mark" />
            <BrandWordmark className="auth-panel-wordmark" />
          </span>
          <p className="auth-panel-caption" aria-hidden="true">
            {brandCaption(logoAlt)}
          </p>
        </div>
        {view === "register" ? (
          <div className="auth-panel-body">
            <h2 id="auth-panel-title">{t("registerTitle")}</h2>
            <ol className="auth-panel-steps">
              {STEPS.map(([number, title, text]) => (
                <li key={number}>
                  <span className="auth-panel-step-number" aria-hidden="true">
                    {number}
                  </span>
                  <div>
                    <strong>{t(title)}</strong>
                    <span>{t(text)}</span>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        ) : (
          <div className="auth-panel-body">
            <h2 id="auth-panel-title">{t("loginTitle")}</h2>
            <ul className="auth-panel-points">
              {POINTS.map(([icon, key]) => (
                <li key={key}>
                  <Icon name={icon} />
                  <span>{t(key)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {/* Wave 2 дизайнера 04.12.2026 (Auth): домен IMBC рядом с «© 2026 IMBC» — текстом, без внешней ссылки: на страницах
            входа внешних адресов нет (scripts/identity-theme-styles.test.mjs). */}
        <p className="auth-panel-foot">
          <span>© 2026 IMBC</span>
          <span className="auth-panel-site">imbc.kz</span>
        </p>
      </div>
    </aside>
  );
}
