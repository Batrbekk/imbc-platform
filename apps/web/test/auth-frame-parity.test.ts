import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { LANGUAGE_ORDER, LANGUAGES } from "@/portal/shell/languages";

import { copy, languageOrder, languages } from "../../../infrastructure/keycloak/identity/src/login/translations";
import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";

// Экраны входа SPA (AuthFrame, apps/web/src/portal/auth) и страницы сервиса идентификации (тема Keycloak,
// infrastructure/keycloak/identity) рисуют одну рамку `show` прототипа. Тема — отдельный пакет со своим
// контекстом сборки Docker: компоненты SPA она не импортирует, а повторяет. Сверка — по исходникам обеих
// рамок и по словарям: тема держит свои строки в src/login/translations.ts.
const repository = (path: string) => readFileSync(resolve(import.meta.dirname, "../../..", path), "utf8");
const appFrame = repository("apps/web/src/portal/auth/auth-frame.tsx");
const appLanguage = repository("apps/web/src/portal/auth/auth-language.tsx");
const themeFrame = repository("infrastructure/keycloak/identity/src/login/frame.tsx");
const appPanel = repository("apps/web/src/portal/auth/auth-panel.tsx");
const appBrand = repository("apps/web/src/portal/ui/brand.tsx");
const themeBrand = repository("infrastructure/keycloak/identity/src/login/brand.tsx");
const appSupport = repository("apps/web/src/portal/auth/support.ts");
const themeSupport = repository("infrastructure/keycloak/identity/src/login/support.ts");

/**
 * Разметка рамки `<main>…</main>` без выражений: компоненты — только имя (`<AuthLanguage />`), значения
 * атрибутов-выражений — `{…}`, комментарии JSX убраны, пробелы между тегами сжаты.
 */
function frameMarkup(source: string) {
  const start = source.indexOf("<main");
  const end = source.indexOf("</main>", start);
  expect(start, "нет <main> в рамке").toBeGreaterThan(-1);
  expect(end, "нет </main> в рамке").toBeGreaterThan(start);
  return source
    .slice(start, end + "</main>".length)
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/<([A-Z]\w*)\b[^>]*\/>/g, "<$1 />")
    .replace(/=\{[^{}]*\}/g, "={…}")
    .replace(/\s+/g, " ")
    .replace(/>\s+</g, "><")
    .replace(/>\s+\{/g, ">{")
    .replace(/\}\s+</g, "}<")
    .trim();
}

/** Разметка `<aside>…</aside>` левой панели в варианте входа: у приложения ветка регистрации вырезана. */
function panelMarkup(source: string) {
  const start = source.indexOf("<aside");
  const end = source.indexOf("</aside>", start);
  expect(start, "нет <aside> в панели").toBeGreaterThan(-1);
  let markup = source.slice(start, end + "</aside>".length);
  // Приложение: `{view === "register" ? (<div …регистрация…</div>) : (<div …вход…</div>)}` → ветка входа.
  const open = markup.indexOf('{view === "register" ? (');
  if (open > -1) {
    const otherwise = markup.indexOf(") : (", open);
    const close = markup.lastIndexOf(")}", markup.indexOf('<p className="auth-panel-foot"'));
    expect(otherwise, "нет ветки входа").toBeGreaterThan(open);
    markup = markup.slice(0, open) + markup.slice(otherwise + ") : (".length, close) + markup.slice(close + 2);
  }
  return markup
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/<([A-Z]\w*)\b[^>]*\/>/g, "<$1 />")
    .replace(/=\{[^{}]*\}/g, "={…}")
    // Тексты: `{t("loginTitle")}` приложения и `{t.panelTitle}` темы — одно и то же место; сверка строк — ниже.
    .replace(/\{(?:t\([^)]*\)|t\.\w+|t\[\w+\]|brandCaption\(logoAlt\))\}/g, "{text}")
    .replace(/\s+/g, " ")
    .replace(/>\s+</g, "><")
    .replace(/>\s+\{/g, ">{")
    .replace(/\}\s+</g, "}<")
    .trim();
}

/** Разметка `<p className="auth-support">…</p>` строки поддержки; текст `{t("support")}` / `{t.support}` — `{text}`. */
function supportMarkup(source: string) {
  const start = source.indexOf('<p className="auth-support">');
  const end = source.indexOf("</p>", start);
  expect(start, "нет p.auth-support").toBeGreaterThan(-1);
  return source
    .slice(start, end + "</p>".length)
    .replace(/\{(?:t\([^)]*\)|t\.\w+)\}/g, "{text}")
    .replace(/\s+/g, " ")
    .replace(/>\s+</g, "><")
    .replace(/>\s+\{/g, ">{")
    .replace(/\}\s+</g, "}<")
    .trim();
}

/** Код компонента логотипа без комментариев и строк import (пути к файлам знака у пакетов свои). */
function brandCode(source: string) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^import .*$/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Текст функции `AuthLanguage` (до следующей функции верхнего уровня). */
function languageControl(source: string) {
  const start = source.search(/(?:export )?function AuthLanguage\b/);
  expect(start, "нет функции AuthLanguage").toBeGreaterThan(-1);
  const rest = source.slice(start + 1);
  const next = rest.search(/\n(?:export )?function /);
  return next === -1 ? rest : rest.slice(0, next);
}

/** Классы, id, aria-controls, data-атрибуты и значки меню языка — контракт со стилями и обработчиками прототипа. */
function languageContract(source: string) {
  const code = languageControl(source);
  const sorted = (values: Iterable<string>) => [...new Set(values)].sort();
  return {
    classes: sorted([...code.matchAll(/className="([^"]+)"/g)].flatMap((m) => m[1]!.split(/\s+/))),
    ids: sorted([...code.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]!)),
    controls: sorted([...code.matchAll(/aria-controls="([^"]+)"/g)].map((m) => m[1]!)),
    data: sorted([...code.matchAll(/\b(data-[\w-]+)=/g)].map((m) => m[1]!)),
    icons: sorted([...code.matchAll(/<Icon name="([^"]+)"/g)].map((m) => m[1]!)),
    hiddenMenu: /className="shell-menu"\s+hidden=\{/.test(code) || /hidden=\{[^}]*\}[^>]*className="shell-menu"/.test(code),
  };
}

// Строки экранов темы, совпадающих с экранами прототипа, — из словаря `auth` прототипа (portal.auth.*).
// Тексты требований к паролю у темы свои (минимум 12 символов), их здесь нет.
const SHARED_KEYS = [
  "login",
  "loginHint",
  "email",
  "password",
  "confirm",
  "show",
  "hide",
  "signIn",
  "forgot",
  "forManufacturers",
  "registerLink",
  "lang",
  "back",
  "reset",
  "resetHint",
  "resetSend",
  "mismatch",
  // Проверка форм темы до отправки (wave 2 дизайнера): те же тексты, что под полями SPA.
  "required",
  "emailError",
  "strength",
  "weak",
  "medium",
  "strong",
  "support",
] as const;

describe("рамка экранов входа", () => {
  it("тексты authLayout остаются в словарях до уборки: наборы ключей совпадают на kk, ru и en", () => {
    const keys = (m: { authLayout: Record<string, string> }) => Object.keys(m.authLayout).sort();
    expect(keys(kk)).toEqual(keys(ru));
    expect(keys(en)).toEqual(keys(ru));
  });

  it("рамка темы Keycloak — та же разметка, что AuthFrame приложения (main#main-content > section#auth-screen …)", () => {
    const app = frameMarkup(appFrame);
    expect(app).toContain('<main id="main-content"><section id="auth-screen" data-i18n-ignore=""><div className="auth-work">');
    expect(app).toContain(
      '<span className="shell-brand auth-brand" role="img" aria-label={…}><BrandMark /><BrandWordmark /></span>',
    );
    expect(app).toContain(
      '<div className="auth-content" data-auth-view={…}>{children}</div><AuthSupport /></div><AuthPanel /></section>',
    );
    expect(frameMarkup(themeFrame)).toBe(app);
    // Логотип NFR-15 — один и тот же компонент (файлы знака в теме — копии, их сверяет
    // scripts/identity-theme-styles.test.mjs); заглушка прототипа assets/brand.svg больше не подключается.
    for (const source of [appFrame, themeFrame]) {
      expect(source).toMatch(/<BrandMark className="auth-brand-mark" \/>/);
      expect(source).toMatch(/<BrandWordmark className="auth-brand-wordmark" \/>/);
      expect(source).not.toMatch(/brand\.svg/);
    }
    expect(appFrame).toMatch(/import \{ BrandMark, BrandWordmark \} from "@\/portal\/ui\/brand";/);
    expect(themeFrame).toMatch(/import \{ BrandMark, BrandWordmark \} from "\.\/brand";/);
  });

  it("левая панель темы — вариант входа AuthPanel приложения; компонент логотипа один и тот же (NFR-15)", () => {
    const app = panelMarkup(appPanel);
    expect(app).toContain('<aside className="auth-panel" aria-labelledby="auth-panel-title"><div className="auth-panel-inner"><div className="auth-panel-brand">');
    expect(app).toContain('<span className="auth-panel-logo" role="img" aria-label={…}><BrandMark /><BrandWordmark /></span>');
    expect(app).toContain('<p className="auth-panel-caption" aria-hidden="true">{text}</p>');
    expect(app).toContain('<h2 id="auth-panel-title">{text}</h2><ul className="auth-panel-points">');
    // Wave 2 дизайнера 04.12.2026: сайт imbc.kz рядом с «© 2026 IMBC».
    expect(app).toContain(
      '<p className="auth-panel-foot"><span>© 2026 IMBC</span><span className="auth-panel-site">imbc.kz</span></p></div></aside>',
    );
    expect(panelMarkup(themeFrame)).toBe(app);
    // Значки тезисов и подпись под логотипом — те же.
    const icons = (source: string) => [...source.matchAll(/\["([\w-]+)", "(?:loginPoint|panelPoint)\d"\]/g)].map((m) => m[1]);
    expect(icons(themeFrame)).toEqual(icons(appPanel));
    expect(icons(appPanel)).toEqual(["seal-check", "factory", "chart-line-up"]);
    const caption = (source: string) => /function brandCaption[\s\S]*?\n\}/.exec(source)?.[0].replace(/\s+/g, " ");
    expect(caption(themeFrame)).toBe(caption(appPanel));
    expect(brandCode(themeBrand)).toBe(brandCode(appBrand));
    expect(appBrand).toMatch(/from "@\/assets\/brand\/imbc-mark\.svg\?raw";/);
    expect(themeBrand).toMatch(/from "\.\.\/brand\/imbc-mark\.svg\?raw";/);
  });

  it("строка поддержки внизу рабочей зоны — та же разметка и один адрес у SPA и темы (support.ts — копия)", () => {
    const app = supportMarkup(appFrame);
    expect(app).toBe(
      '<p className="auth-support"><span>{text}</span>{" "}<a className="auth-support-link" href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a></p>',
    );
    expect(supportMarkup(themeFrame)).toBe(app);
    expect(appFrame).toMatch(/import \{ SUPPORT_EMAIL \} from "\.\/support";/);
    expect(themeFrame).toMatch(/import \{ SUPPORT_EMAIL \} from "\.\/support";/);
    // Адрес задаётся в одном файле: тема (свой контекст сборки Docker) держит его побайтную копию.
    expect(themeSupport).toBe(appSupport);
    expect(appSupport).toMatch(/^export const SUPPORT_EMAIL = "[^"@\s]+@[^"@\s]+";$/m);
  });

  it("обе рамки ставят body[data-auth] на время показа и снимают при уходе (show/hide прототипа)", () => {
    for (const source of [appFrame, themeFrame]) {
      expect(source).toMatch(/document\.body\.dataset\.auth = view;/);
      expect(source).toMatch(/delete document\.body\.dataset\.auth;/);
    }
  });

  it("меню языка темы — разметка languageControl прототипа, как в приложении", () => {
    const app = languageContract(appLanguage);
    expect(app.classes).toEqual(["auth-language", "shell-language-trigger", "shell-menu", "shell-menu-option"]);
    expect(app.ids).toEqual(["auth-languages"]);
    expect(app.icons).toEqual(["caret-down", "check", "globe"]);
    expect(languageContract(themeFrame)).toEqual(app);
    // Отступление темы: язык меняет сервер (kc.locale.supported[].url), поэтому вариант — ссылка a.shell-menu-option,
    // текущий отмечен aria-current="page" (aria-pressed у ссылки недопустим).
    expect(languageControl(themeFrame)).toMatch(/<a\s[^>]*className="shell-menu-option"/);
    expect(languageControl(themeFrame)).toMatch(/aria-current=/);
  });

  it("рамка темы и рамка SPA показывают одни и те же тексты на kk, ru и en (LANG-01)", () => {
    expect(languageOrder).toEqual(LANGUAGE_ORDER);
    expect(languages).toEqual(LANGUAGES);
    for (const [locale, messages] of [
      ["kk", kk],
      ["ru", ru],
      ["en", en],
    ] as const) {
      const theme = copy[locale];
      const auth = messages.portal.auth as Record<string, unknown>;
      expect(theme.platform, locale).toBe(messages.common.appName);
      // Логотип и панель входа (NFR-15): название — common.logoAlt, тексты — authPanel.* приложения.
      expect(theme.logoAlt, locale).toBe(messages.common.logoAlt);
      expect([theme.panelTitle, theme.panelPoint1, theme.panelPoint2, theme.panelPoint3], locale).toEqual([
        messages.authPanel.loginTitle,
        messages.authPanel.loginPoint1,
        messages.authPanel.loginPoint2,
        messages.authPanel.loginPoint3,
      ]);
      expect(Object.fromEntries(SHARED_KEYS.map((key) => [key, theme[key]])), locale).toEqual(
        Object.fromEntries(SHARED_KEYS.map((key) => [key, auth[key]])),
      );
    }
  });

  it("строки темы: одинаковый набор ключей на kk, ru и en, пустых нет", () => {
    const keys = (locale: keyof typeof copy) => Object.keys(copy[locale]).sort();
    expect(keys("kk")).toEqual(keys("ru"));
    expect(keys("en")).toEqual(keys("ru"));
    for (const locale of ["kk", "ru", "en"] as const) {
      for (const [key, value] of Object.entries(copy[locale])) expect(value.trim(), `${locale}.${key}`).not.toBe("");
    }
  });
});
