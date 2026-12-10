import { AuthPartners } from "../portal/auth-partners";
import "../portal/auth-partners.css";
import { AuthStats } from "./auth-stats";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BrandMark, BrandWordmark } from "./brand";
import type { KcContext } from "./KcContext";
import { Icon } from "./parts";
import { keepLoginUsername } from "./locale-username";
import { SUPPORT_EMAIL } from "./support";
import { languageOrder, languages, type Copy, type Locale } from "./translations";

/**
 * Рамка страниц сервиса идентификации (NFR-15, редизайн 03.12.2026) — та же разметка, что AuthFrame приложения
 * (apps/web/src/portal/auth/auth-frame.tsx; сверяет apps/web/test/auth-frame-parity.test.ts): от 1024 px слева
 * тёмная панель IMBC, справа форма; уже — шапка 56 px с логотипом и языком (src/portal/auth-layout.css).
 * Внизу рабочей зоны — строка поддержки (`AuthSupport`). `body[data-auth]` (его ждёт auth.css) ставится на время показа.
 */
export function AuthFrame(props: { view: string; kc: KcContext; t: Copy; locale: Locale; children: ReactNode }) {
  const { view, kc, t, locale, children } = props;
  const logos = view === "login" ? <AuthPartners title={t.partnersTitle} previousLabel={t.previousPartner} nextLabel={t.nextPartner} membersLabel={t.associationMembers} associatesLabel={t.associateMembers} pauseLabel={t.pausePartners} playLabel={t.playPartners} /> : null;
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
              <span className="shell-brand auth-brand" role="img" aria-label={t.logoAlt}>
                <BrandMark className="auth-brand-mark" />
                <BrandWordmark className="auth-brand-wordmark" />
              </span>
              <AuthLanguage kc={kc} t={t} locale={locale} />
            </div>
          </div>
          {logos}
          <div className="auth-content" data-auth-view={view}>
            {children}
          </div>
          <AuthSupport t={t} />
        </div>
        <AuthPanel t={t} />
      </section>
    </main>
  );
}

/**
 * Строка поддержки внизу рабочей зоны — AuthSupport приложения: «Проблемы со входом?» и ссылка mailto на адрес
 * из `support.ts` (побайтная копия apps/web/src/portal/auth/support.ts).
 */
export function AuthSupport({ t }: { t: Copy }) {
  return (
    <p className="auth-support">
      <span>{t.support}</span>{" "}
      <a className="auth-support-link" href={`mailto:${SUPPORT_EMAIL}`}>
        {SUPPORT_EMAIL}
      </a>
    </p>
  );
}

/** Подпись под логотипом — название организации из logoAlt без «IMBC — » (как brandCaption приложения). */
function brandCaption(logoAlt: string) {
  return logoAlt.replace(/^IMBC\s*[—–-]\s*/, "");
}

/**
 * Левая панель (видна от 1024 px) — AuthPanel приложения в варианте входа: логотип с подписью, статичные показатели IMBC, «© 2026 IMBC». Заголовок — h2: единственный h1 страницы стоит у формы.
 */
export function AuthPanel({ t }: { t: Copy }) {
  const logoAlt = t.logoAlt;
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
        <div className="auth-panel-body auth-panel-numbers">
          <h2 id="auth-panel-title">{t.panelTitle}</h2>
          <AuthStats labels={{ companies: t.companies, operators: t.operators, projects: t.projects }} />
        </div>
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

/**
 * Меню языка — `languageControl` прототипа и обработчики `bindScreen`/`closeLanguages`. Язык страницы меняет сервис
 * идентификации: у каждого языка свой адрес (kc.locale.supported[].url), поэтому вариант — ссылка
 * `a.shell-menu-option` с той же разметкой, а текущий язык отмечен `aria-current="page"` (у ссылки aria-pressed
 * недопустим). Без второго языка меню не показывается.
 */
export function AuthLanguage({ kc, t, locale }: { kc: KcContext; t: Copy; locale: Locale }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const urls = new Map((kc.locale?.supported ?? []).map((language) => [language.languageTag, language.url]));
  const options = languageOrder.filter((id) => urls.has(id));

  // Открытие переводит фокус на текущий язык.
  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus();
  }, [open]);

  // Escape внутри экрана закрывает меню с возвратом фокуса; щелчок вне `.auth-language` — без фокуса.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !(event.target instanceof Element) || !event.target.closest("#auth-screen")) return;
      setOpen(false);
      trigger.current?.focus();
    };
    const onClick = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(".auth-language")) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("click", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("click", onClick);
    };
  }, [open]);

  if (options.length < 2) return null;
  return (
    <div className="auth-language">
      <button
        ref={trigger}
        className="shell-language-trigger"
        data-auth-language-toggle=""
        aria-expanded={open}
        aria-controls="auth-languages"
        aria-label={t.lang}
        onClick={() => setOpen((current) => !current)}
      >
        <Icon name="globe" />
        <span>{languages[locale].code}</span>
        <Icon name="caret-down" />
      </button>
      <div id="auth-languages" className="shell-menu" hidden={!open} ref={menu}>
        {options.map((id) => (
          <a
            key={id}
            className="shell-menu-option"
            href={urls.get(id)}
            lang={id}
            data-auth-lang={id}
            aria-current={id === locale ? "page" : undefined}
            onClick={(event) => {
              // Текущий язык: только закрыть меню, как в прототипе; другой — переход на адрес сервиса.
              if (id !== locale) { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) keepLoginUsername(event.currentTarget.href); return; }
              event.preventDefault();
              setOpen(false);
              trigger.current?.focus();
            }}
          >
            <span>{languages[id].label}</span>
            {id === locale && <Icon name="check" />}
          </a>
        ))}
      </div>
    </div>
  );
}
