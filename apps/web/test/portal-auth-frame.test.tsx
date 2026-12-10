// Рамка и общие части экранов входа по утверждённому дизайну (js/auth.js прототипа).
import { cleanup, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { AuthLayout } from "@/routes/auth/layout";
import { AuthCard } from "@/portal/auth/auth-card";
import { AuthField } from "@/portal/auth/auth-field";
import { AuthFrame } from "@/portal/auth/auth-frame";
import { SUPPORT_EMAIL } from "@/portal/auth/support";
import { AuthAgree, AuthDetails, AuthError, AuthLink, AuthRecord, AuthSubmit } from "@/portal/auth/auth-parts";

import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { renderRoute } from "./support/render";

const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const classes = (el: Element | null) => (el ? Array.from(el.classList).join(" ") : null);

function Typed() {
  const [value, setValue] = useState("");
  return <AuthField name="bin" label="БИН" star value={value} onChange={(e) => setValue(e.target.value)} />;
}

const frame = (view: "login" | "register", child = <p id="child">x</p>) => [
  { path: "/", element: <AuthFrame view={view}>{child}</AuthFrame> },
  { path: "/b", element: <AuthFrame view="register">{child}</AuthFrame> },
  { path: "/none", element: <p>без рамки</p> },
];

describe("AuthFrame", () => {
  it("main#main-content > section#auth-screen[data-i18n-ignore] > .auth-work (.auth-bar, .auth-content[data-auth-view]) и aside.auth-panel", () => {
    renderRoute("/", { locale: "ru", routes: frame("login") });
    const main = q("main#main-content");
    const section = main.querySelector(":scope > section#auth-screen")!;
    expect(section.getAttribute("data-i18n-ignore")).toBe("");
    // Рабочая зона — первой в DOM (форма читается раньше панели), колонки расставляет auth-layout.css.
    expect(Array.from(section.children).map((c) => c.tagName + "." + classes(c))).toEqual(["DIV.auth-work", "ASIDE.auth-panel"]);
    const work = section.querySelector(":scope > .auth-work")!;
    expect(Array.from(work.children).map((c) => classes(c))).toEqual(["auth-bar", "auth-partners", "auth-content", "auth-support"]);
    const logos = work.querySelectorAll(".auth-partners figure img:not([alt=\"\"])");
    expect(Array.from(logos, image => image.getAttribute("alt"))).toEqual([
      "Tengizchevroil (TCO)", "Karachaganak Petroleum Operating (KPO)", "North Caspian Operating Company (NCOC)",
      "Silleno", "KMG PetroChem", "Kalamkas-Khazar Operating",
    ]);
    const inner = work.querySelector(":scope > .auth-bar > .auth-bar-inner")!;
    const brand = inner.children[0]!;
    expect(brand.tagName).toBe("SPAN");
    expect(classes(brand)).toBe("shell-brand auth-brand");
    expect([brand.getAttribute("role"), brand.getAttribute("aria-label")]).toEqual(["img", ru.common.logoAlt]);
    expect(Array.from(brand.children).map((c) => c.tagName.toLowerCase() + "." + c.getAttribute("class"))).toEqual([
      "svg.auth-brand-mark",
      "svg.auth-brand-wordmark",
    ]);
    for (const svg of Array.from(brand.children)) {
      expect(svg.getAttribute("aria-hidden")).toBe("true");
      expect(svg.querySelector("path")!.getAttribute("fill")).toBe("currentColor");
    }
    expect(classes(inner.children[1]!)).toBe("auth-language");
    const content = work.querySelector(":scope > .auth-content")!;
    expect(content.getAttribute("data-auth-view")).toBe("login");
    expect(content.querySelector("#child")).toBeTruthy();
    expect(document.getElementById("portal-header")).toBeNull();
  });

  it("строка поддержки внизу рабочей зоны: текст на kk, ru и en, адрес — ссылка mailto из support.ts", () => {
    for (const [locale, messages] of [
      ["kk", kk],
      ["ru", ru],
      ["en", en],
    ] as const) {
      renderRoute("/", { locale, routes: frame("login") });
      const support = q(".auth-work > p.auth-support");
      expect(support.querySelector("span")!.textContent).toBe(messages.portal.auth.support);
      const link = support.querySelector<HTMLAnchorElement>("a.auth-support-link")!;
      expect([link.getAttribute("href"), link.textContent]).toEqual([`mailto:${SUPPORT_EMAIL}`, SUPPORT_EMAIL]);
      expect(support.textContent).toBe(`${messages.portal.auth.support} ${SUPPORT_EMAIL}`);
      cleanup();
    }
    expect(SUPPORT_EMAIL).toBe("support@imbc.kz");
  });

  it("body[data-auth] ставится, обновляется при смене экрана и снимается при размонтировании (show/hide)", async () => {
    const { router } = renderRoute("/", { locale: "ru", routes: frame("login") });
    expect(document.body.dataset.auth).toBe("login");
    await router.navigate("/b");
    await waitFor(() => expect(document.body.dataset.auth).toBe("register"));
    await router.navigate("/none");
    await waitFor(() => expect(document.body.dataset.auth).toBeUndefined());
  });
});

describe("AuthLanguage (languageControl, bindScreen, closeLanguages)", () => {
  it("разметка: кнопка, меню, три варианта, текущий отмечен", () => {
    renderRoute("/", { locale: "ru", routes: frame("login") });
    const trigger = q<HTMLButtonElement>(".auth-language > button.shell-language-trigger");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.getAttribute("aria-controls")).toBe("auth-languages");
    expect(trigger.getAttribute("aria-label")).toBe("Язык");
    expect(trigger.hasAttribute("data-auth-language-toggle")).toBe(true);
    expect(Array.from(trigger.children).map((c) => c.tagName + "." + c.className)).toEqual([
      "I.ph ph-globe",
      "SPAN.",
      "I.ph ph-caret-down",
    ]);
    expect(trigger.querySelector("span")!.textContent).toBe("РУС");
    const menu = q("#auth-languages");
    expect(classes(menu)).toBe("shell-menu");
    expect(menu.hidden).toBe(true);
    const options = Array.from(menu.querySelectorAll<HTMLButtonElement>(":scope > button.shell-menu-option"));
    expect(options.map((o) => [o.type, o.lang, o.dataset.authLang, o.getAttribute("aria-pressed"), o.textContent])).toEqual([
      ["button", "kk", "kk", "false", "Қазақша"],
      ["button", "ru", "ru", "true", "Русский"],
      ["button", "en", "en", "false", "English"],
    ]);
    expect(options[1]!.querySelector("i.ph.ph-check")).toBeTruthy();
    expect(options[0]!.querySelector("i")).toBeNull();
  });

  it("открытие фокусирует текущий язык; выбор меняет язык, закрывает меню и возвращает фокус на кнопку", async () => {
    const { user } = renderRoute("/", { locale: "ru", routes: frame("login") });
    const trigger = q<HTMLButtonElement>("[data-auth-language-toggle]");
    await user.click(trigger);
    expect(q("#auth-languages").hidden).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(q('[data-auth-lang="ru"]'));
    await user.click(q('[data-auth-lang="en"]'));
    await waitFor(() => expect(trigger.querySelector("span")!.textContent).toBe("ENG"));
    expect(document.documentElement.lang).toBe("en");
    expect(q("#auth-languages").hidden).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.getAttribute("aria-label")).toBe(en.portal.auth.lang);
    expect(document.activeElement).toBe(trigger);
  });

  it("Escape закрывает меню с возвратом фокуса, щелчок вне — без фокуса; повторный щелчок по кнопке закрывает", async () => {
    const { user } = renderRoute("/", { locale: "ru", routes: frame("login") });
    const trigger = q<HTMLButtonElement>("[data-auth-language-toggle]");
    await user.click(trigger);
    await user.keyboard("{Escape}");
    expect(q("#auth-languages").hidden).toBe(true);
    expect(document.activeElement).toBe(trigger);
    await user.click(trigger);
    await user.click(q("#child"));
    expect(q("#auth-languages").hidden).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).not.toBe(trigger);
    await user.click(trigger);
    await user.click(trigger);
    expect(q("#auth-languages").hidden).toBe(true);
  });

  it("смена языка не пересоздаёт детей рамки: введённое значение сохраняется (LANG-01)", async () => {
    const { user } = renderRoute("/", { locale: "ru", routes: frame("login", <Typed />) });
    const input = q<HTMLInputElement>("#auth-bin");
    await user.type(input, "1905");
    await user.click(q("[data-auth-language-toggle]"));
    await user.click(q('[data-auth-lang="kk"]'));
    await waitFor(() => expect(q("[data-auth-language-toggle]").getAttribute("aria-label")).toBe(kk.portal.auth.lang));
    expect(q("#auth-bin")).toBe(input);
    expect(input.value).toBe("1905");
  });

  it("слушатели снимаются при размонтировании", async () => {
    const { router, user } = renderRoute("/", { locale: "ru", routes: frame("login") });
    await user.click(q("[data-auth-language-toggle]"));
    await router.navigate("/none");
    await screen.findByText("без рамки");
    await user.keyboard("{Escape}");
    await user.click(document.body);
    expect(document.getElementById("auth-screen")).toBeNull();
  });
});

describe("AuthField (field, без пароля)", () => {
  it("div.form-field.auth-field > подпись, input.form-input, p.auth-error[role=alert]", () => {
    renderRoute("/", {
      locale: "ru",
      routes: frame(
        "register",
        <AuthField name="email" label="Email" type="email" star autoComplete="email" defaultValue="a@b.kz" />,
      ),
    });
    const field = q("div.form-field.auth-field");
    expect(Array.from(field.children).map((c) => c.tagName + "." + c.className)).toEqual([
      "DIV.auth-field-caption",
      "INPUT.form-input",
      "P.auth-error",
    ]);
    const label = field.querySelector(".auth-field-caption > label")!;
    expect(label.getAttribute("for")).toBe("auth-email");
    expect(label.textContent).toBe("Email");
    expect(label.querySelector('.auth-required-mark[aria-hidden="true"]')).toBeTruthy();
    const input = field.querySelector("input")!;
    expect(input.id).toBe("auth-email");
    expect(input.getAttribute("name")).toBe("email");
    expect(input.getAttribute("type")).toBe("email");
    expect(input.required).toBe(true);
    expect(input.getAttribute("autocomplete")).toBe("email");
    expect(input.getAttribute("placeholder")).toBe("name@company.kz");
    expect(input.getAttribute("aria-describedby")).toBe("auth-email-error");
    expect(input.value).toBe("a@b.kz");
    const error = field.querySelector("p")!;
    expect(error.id).toBe("auth-email-error");
    expect(error.getAttribute("role")).toBe("alert");
    expect(error.textContent).toBe("");
  });

  it("по умолчанию autocomplete=off, tel — своя подсказка; readOnly без required; ошибка — текст и aria-invalid; inputProps проходят", () => {
    renderRoute("/", {
      locale: "ru",
      routes: frame(
        "register",
        <>
          <AuthField name="phone" label="Телефон" type="tel" />
          <AuthField name="ro" label="RO" readOnly defaultValue="x" />
          <AuthField name="bin" label="БИН" error="Введите БИН" inputProps={{ inputMode: "numeric", maxLength: 12, placeholder: "190540012345" }} />
        </>,
      ),
    });
    const phone = q<HTMLInputElement>("#auth-phone");
    expect([phone.getAttribute("autocomplete"), phone.placeholder, phone.querySelector("span")]).toEqual(["off", "+7 (700) 000-00-00", null]);
    const ro = q<HTMLInputElement>("#auth-ro");
    expect([ro.readOnly, ro.required]).toEqual([true, false]);
    expect(q("label[for=auth-ro]").innerHTML).toBe("RO");
    const bin = q<HTMLInputElement>("#auth-bin");
    expect([bin.getAttribute("inputmode"), bin.maxLength, bin.placeholder, bin.getAttribute("aria-invalid")]).toEqual(["numeric", 12, "190540012345", "true"]);
    expect(q("#auth-bin-error").textContent).toBe("Введите БИН");
  });
});

describe("AuthCard и остальные части", () => {
  it("auth-single[.auth-wide] > ссылка .auth-back, section.imbc-card.auth-card > header.auth-heading", () => {
    renderRoute("/", {
      locale: "ru",
      routes: frame("register", <AuthCard title="Заголовок" hint="Подсказка" wide back><p id="in">x</p></AuthCard>),
    });
    const root = q(".auth-content > div");
    expect(classes(root)).toBe("auth-single auth-wide");
    expect(root.children).toHaveLength(1);
    const card = root.children[0]!;
    expect([card.tagName, classes(card)]).toEqual(["SECTION", "imbc-card auth-card"]);
    // «← Вернуться ко входу» — в шапке формы, над заголовком (редизайн 03.12.2026).
    const back = card.children[0] as HTMLAnchorElement;
    expect([back.tagName, back.className, back.getAttribute("href"), back.textContent]).toEqual(["A", "auth-back", "/login", "Вернуться ко входу"]);
    expect(Array.from(back.children).map((c) => c.className)).toEqual(["ph ph-arrow-left"]);
    const header = card.children[1]!;
    expect([header.tagName, header.className, header.innerHTML]).toEqual(["HEADER", "auth-heading", "<h1>Заголовок</h1><p>Подсказка</p>"]);
    expect(card.children[2]!.id).toBe("in");
  });

  it("без wide, back и hint: только auth-single, карточка и заголовок без <p>", () => {
    renderRoute("/", { locale: "ru", routes: frame("login", <AuthCard title="T">x</AuthCard>) });
    const root = q(".auth-content > div");
    expect(classes(root)).toBe("auth-single");
    expect(root.querySelector(".auth-back")).toBeNull();
    expect(root.querySelector("header")!.innerHTML).toBe("<h1>T</h1>");
  });

  it("AuthSubmit, AuthLink, AuthDetails, AuthRecord, AuthError, AuthAgree", () => {
    renderRoute("/", {
      locale: "ru",
      routes: frame(
        "register",
        <>
          <AuthSubmit label="Создать" />
          <AuthSubmit label="Отправить" icon="paper-plane-tilt" pending pendingLabel="Идёт проверка…" />
          <AuthLink to="/register" label="Регистрация" />
          <AuthLink href="https://x.kz/a" label="Внешняя" />
          <AuthDetails entries={[["ФИО", "Иван"], ["Роль", "Админ"]]} />
          <AuthRecord title="Сведения" entries={[["БИН", "1"]]} />
          <AuthError id="auth-x-error">Ошибка</AuthError>
          <AuthAgree name="agree" checked={false} onChange={() => {}} error="Подтвердите">Принимаю</AuthAgree>
        </>,
      ),
    });
    const [submit, pendingSubmit] = Array.from(document.querySelectorAll<HTMLButtonElement>("button.auth-submit"));
    expect([submit!.type, classes(submit!), submit!.innerHTML]).toEqual([
      "submit",
      "button button--primary auth-submit",
      // Без стрелки «→» (редизайн 03.12.2026): значок — только если экран его передал.
      "<span>Создать</span>",
    ]);
    expect(submit!.disabled).toBe(false);
    expect([pendingSubmit!.disabled, pendingSubmit!.getAttribute("aria-busy"), pendingSubmit!.querySelector("span")!.textContent]).toEqual([true, "true", "Идёт проверка…"]);
    expect(pendingSubmit!.querySelector("i.ph-paper-plane-tilt")).toBeTruthy();
    const link = q<HTMLAnchorElement>("a.auth-link[href='/register']");
    expect(link.innerHTML).toBe("Регистрация");
    expect(q("a.auth-link[href='https://x.kz/a']")).toBeTruthy();
    expect(q("dl.auth-details").innerHTML).toBe("<div><dt>ФИО</dt><dd>Иван</dd></div><div><dt>Роль</dt><dd>Админ</dd></div>");
    const record = q("div.auth-record");
    expect(record.innerHTML).toBe(
      '<h3><i class="ph ph-seal-check" aria-hidden="true"></i>Сведения</h3><dl class="auth-details"><div><dt>БИН</dt><dd>1</dd></div></dl>',
    );
    const err = q("p#auth-x-error");
    expect([err.className, err.getAttribute("role"), err.textContent]).toEqual(["auth-error", "alert", "Ошибка"]);
    const agree = q("label.auth-agree");
    const box = agree.querySelector("input")!;
    expect([box.type, box.name, box.id, box.required, box.checked, box.getAttribute("aria-describedby")]).toEqual(["checkbox", "agree", "auth-agree", true, false, "auth-agree-error"]);
    expect(agree.textContent).toBe("Принимаю");
    const agreeError = q("#auth-agree-error");
    expect([agreeError.className, agreeError.getAttribute("role"), agreeError.textContent]).toEqual(["auth-error", "alert", "Подтвердите"]);
    expect(agree.parentElement).toBe(agreeError.parentElement);
  });
});

describe("AuthLayout", () => {
  it("кладёт маршрут в рамку; view — из handle маршрута (задача 3); у шагов после входа — панель входа", () => {
    renderRoute("/auth/nda", {
      locale: "ru",
      routes: [{ element: <AuthLayout />, children: [{ path: "/auth/nda", handle: { authView: "nda" }, element: <p id="page">nda</p> }] }],
    });
    expect(q(".auth-content").getAttribute("data-auth-view")).toBe("nda");
    expect(document.body.dataset.auth).toBe("nda");
    expect(q("main#main-content #auth-screen .auth-content #page")).toBeTruthy();
    // Правой панели реестра прежнего макета нет; левая панель IMBC (NFR-15) у nda — вариант входа.
    expect(screen.queryByText(ru.authLayout.title)).toBeNull();
    expect(q("aside.auth-panel h2").textContent).toBe(ru.authPanel.loginTitle);
  });
});
