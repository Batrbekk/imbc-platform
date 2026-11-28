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
  "strength",
  "weak",
  "medium",
  "strong",
] as const;

describe("рамка экранов входа", () => {
  it("тексты authLayout остаются в словарях до уборки: наборы ключей совпадают на kk, ru и en", () => {
    const keys = (m: { authLayout: Record<string, string> }) => Object.keys(m.authLayout).sort();
    expect(keys(kk)).toEqual(keys(ru));
    expect(keys(en)).toEqual(keys(ru));
  });

  it("рамка темы Keycloak — та же разметка, что AuthFrame приложения (main#main-content > section#auth-screen …)", () => {
    const app = frameMarkup(appFrame);
    expect(app).toContain('<main id="main-content"><section id="auth-screen" data-i18n-ignore="">');
    expect(app).toContain('<span className="shell-brand auth-brand"><img src={…} width={…} height={…} alt="" />');
    expect(app).toContain('<span className="brand-wordmark">IMBC</span>');
    expect(app).toContain('<div className="auth-content" data-auth-view={…}>{children}</div>');
    expect(frameMarkup(themeFrame)).toBe(app);
    // Знак — один и тот же файл (копия в теме сверяет scripts/identity-theme-styles.test.mjs).
    expect(appFrame).toMatch(/import brandMark from "@\/portal\/assets\/brand\.svg";/);
    expect(themeFrame).toMatch(/import brandMark from "\.\.\/portal\/assets\/brand\.svg";/);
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
