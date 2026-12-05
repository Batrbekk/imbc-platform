import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { KcContext } from "../src/login/KcContext";
import KcPage from "../src/login/KcPage";
import { copy, type Locale } from "../src/login/translations";
import { SUPPORT_EMAIL } from "../src/login/support";
import { createPreviewContext } from "../src/preview";

/*
 * Страницы сервиса идентификации на фикстурах Keycloakify (те же, что у превью src/preview.ts).
 * Договор с сервисом (AUTH-01): форма — POST на подписанный адрес из kcContext, имена полей, значения скрытых
 * полей и именованных кнопок — ровно те, что ждёт Keycloak. Таблица ниже снята с экранов, сверенных при ревью
 * фазы 0б со старым KcPage; меняется только вместе с проверкой на живом сервисе идентификации.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Action = "loginAction" | "logoutConfirmAction";
type Case = { action?: Action; controls: string[]; tweak?: (kc: KcContext) => void };

/** Элемент управления формы: `тег:type:name`, для скрытых полей и кнопок — `=value`. */
const FORMS: Record<string, Case> = {
  "login.ftl": {
    action: "loginAction",
    controls: ["input:email:username", "input:password:password", "input:checkbox:rememberMe"],
  },
  "login-username.ftl": { action: "loginAction", controls: ["input:email:username", "input:checkbox:rememberMe"] },
  "login-password.ftl": { action: "loginAction", controls: ["input:password:password"] },
  "login-password.ftl + selectedCredential": {
    action: "loginAction",
    controls: ["input:password:password", "input:hidden:credentialId=credential-1"],
    tweak: (kc) => Object.assign(kc.auth ?? {}, { selectedCredential: "credential-1" }),
  },
  "login-reset-password.ftl": { action: "loginAction", controls: ["input:email:username"] },
  "login-update-password.ftl": {
    action: "loginAction",
    controls: ["input:password:password-new", "input:password:password-confirm", "input:hidden:logout-sessions=on"],
  },
  "login-update-password.ftl + app-initiated": {
    action: "loginAction",
    controls: [
      "input:password:password-new",
      "input:password:password-confirm",
      "input:hidden:logout-sessions=on",
      "button:submit:cancel-aia=true",
    ],
    tweak: (kc) => Object.assign(kc, { isAppInitiatedAction: true }),
  },
  "login-verify-email.ftl": { controls: [] },
  "info.ftl": { controls: [] },
  "error.ftl": { controls: [] },
  "login-page-expired.ftl": { controls: [] },
  "logout-confirm.ftl": {
    action: "logoutConfirmAction",
    controls: ["input:hidden:session_code=123", "input:hidden:confirmLogout=true"],
  },
  "login-update-profile.ftl": {
    action: "loginAction",
    controls: ["input:email:email", "input:text:firstName", "input:text:lastName"],
  },
  "login-update-profile.ftl + app-initiated": {
    action: "loginAction",
    controls: ["input:email:email", "input:text:firstName", "input:text:lastName", "button:submit:cancel-aia=true"],
    tweak: (kc) => Object.assign(kc, { isAppInitiatedAction: true }),
  },
  "idp-review-user-profile.ftl": {
    action: "loginAction",
    controls: ["input:email:email", "input:text:firstName", "input:text:lastName"],
  },
  "update-email.ftl": { action: "loginAction", controls: ["input:email:email"] },
  "login-otp.ftl": { action: "loginAction", controls: ["select::selectedCredentialId", "input::otp"] },
  "select-authenticator.ftl": {
    action: "loginAction",
    controls: [
      "button:submit:authenticationExecution=f607f83c-537e-42b7-99d7-c52d459afe84",
      "button:submit:authenticationExecution=5ed881b1-84cd-4e9b-b4d9-f329ea61a58c",
    ],
  },
  "login-idp-link-confirm.ftl": {
    action: "loginAction",
    controls: ["button:submit:submitAction=updateProfile", "button:submit:submitAction=linkAccount"],
  },
  "login-idp-link-email.ftl": { controls: [] },
  "terms.ftl": { action: "loginAction", controls: ["button:submit:accept=true", "button:submit:cancel=true"] },
};
const PAGES = [...new Set(Object.keys(FORMS).map((key) => key.split(" ")[0]!))];
const LOCALES: Locale[] = ["kk", "ru", "en"];

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

async function render(page: string, locale: Locale, extra: Record<string, string> = {}, tweak?: Case["tweak"]) {
  const kc = createPreviewContext(new URLSearchParams({ page, locale, ...extra }));
  tweak?.(kc);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<KcPage kcContext={kc} />));
  cleanup = async () => {
    await act(async () => root.unmount());
    container.remove();
  };
  return { kc, container };
}

function controls(form: HTMLFormElement) {
  return [...form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>("input, select, button")]
    .filter((control) => control.hasAttribute("name"))
    .map((control) => {
      const tag = control.tagName.toLowerCase();
      const named = `${tag}:${control.getAttribute("type") ?? ""}:${control.getAttribute("name")}`;
      const valued = tag === "button" || control.getAttribute("type") === "hidden";
      return valued ? `${named}=${control.getAttribute("value")}` : named;
    });
}

/** Отправка формы без перехода: событие submit, как у кнопки; отменённое — проверка не пустила форму. */
async function submit(form: HTMLFormElement) {
  const event = new Event("submit", { bubbles: true, cancelable: true });
  await act(async () => void form.dispatchEvent(event));
  return event;
}

/** Области оповещения (role alert/status) без текста — их на странице быть не должно. */
const emptyLiveRegions = (container: HTMLElement) =>
  [...container.querySelectorAll('[role="alert"], [role="status"]')].filter((element) => !element.textContent?.trim());

describe("страницы сервиса идентификации", () => {
  for (const page of [...PAGES, "register.ftl"]) {
    for (const locale of LOCALES) {
      it(`${page} (${locale}): рамка, один h1 на языке страницы, нет пустых областей оповещения`, async () => {
        const { container } = await render(page, locale);
        expect(emptyLiveRegions(container)).toEqual([]);
        expect(container.querySelector("main#main-content > section#auth-screen .auth-content .auth-card")).not.toBeNull();
        const headings = container.querySelectorAll("h1");
        expect(headings).toHaveLength(1);
        expect(Object.values(copy[locale])).toContain(headings[0]!.textContent);
        expect(document.documentElement.lang).toBe(locale);
        expect(document.body.dataset.auth).toBeTruthy();
        // Строка поддержки внизу рабочей зоны — на каждой странице, на языке страницы, ссылка mailto.
        const support = container.querySelector("section#auth-screen > .auth-work > .auth-support");
        expect(support?.querySelector("span")?.textContent).toBe(copy[locale].support);
        const mail = support?.querySelector<HTMLAnchorElement>("a.auth-support-link");
        expect([mail?.getAttribute("href"), mail?.textContent]).toEqual([`mailto:${SUPPORT_EMAIL}`, SUPPORT_EMAIL]);
      });
    }
  }

  for (const [key, expected] of Object.entries(FORMS)) {
    it(`${key}: форма — POST на адрес сервиса, имена и значения полей`, async () => {
      const { kc, container } = await render(key.split(" ")[0]!, "ru", {}, expected.tweak);
      const forms = [...container.querySelectorAll("form")];
      if (!expected.action) {
        expect(forms).toHaveLength(0);
        return;
      }
      expect(forms).toHaveLength(1);
      const form = forms[0]!;
      expect(form.getAttribute("method")).toBe("post");
      const url = kc.url as Record<Action, string>;
      expect(url[expected.action]).toBeTruthy();
      expect(form.getAttribute("action")).toBe(url[expected.action]);
      expect(controls(form)).toEqual(expected.controls);
      // Ни одного именованного поля вне формы: всё, что уходит сервису, — внутри неё.
      const outside = [...container.querySelectorAll("[name]")].filter((element) => !form.contains(element));
      expect(outside).toEqual([]);
    });
  }

  it("новый пароль: оба поля — minLength 12, autocomplete new-password, совпадение проверяется", async () => {
    const { container } = await render("login-update-password.ftl", "ru");
    const first = container.querySelector<HTMLInputElement>('input[name="password-new"]')!;
    const second = container.querySelector<HTMLInputElement>('input[name="password-confirm"]')!;
    for (const input of [first, second]) {
      expect(input.minLength).toBe(12);
      expect(input.getAttribute("autocomplete")).toBe("new-password");
      expect(input.required).toBe(true);
    }
    expect(first.getAttribute("aria-describedby")).toBe("auth-strength");
    expect(container.querySelector("#auth-strength span")?.textContent).toBe(copy.ru.passwordHint);
    await act(async () => {
      first.value = "correct horse battery";
      second.value = "something else";
      second.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // Wave 2: без всплывающих сообщений браузера — несовпадение видно под подтверждением после попытки отправки.
    const submitted = await submit(second.form!);
    expect(submitted.defaultPrevented).toBe(true);
    expect(container.querySelector("#auth-password-confirm-error")?.textContent).toBe(copy.ru.mismatch);
    expect(second.getAttribute("aria-describedby")).toBe("auth-password-confirm-error");
    expect(second.getAttribute("aria-invalid")).toBe("true");
    expect(container.querySelector("#auth-password-new-error")).toBeNull();
  });

  for (const locale of LOCALES)
    it(`вход (${locale}): noValidate, ошибки до отправки — на языке страницы под полем, фокус на первом; ввод снимает ошибку`, async () => {
      const { container } = await render("login.ftl", locale);
      const t = copy[locale];
      const form = container.querySelector<HTMLFormElement>("form#kc-form-login")!;
      expect(form.noValidate).toBe(true);
      const username = form.querySelector<HTMLInputElement>('input[name="username"]')!;
      const password = form.querySelector<HTMLInputElement>('input[name="password"]')!;
      await act(async () => {
        username.value = "";
        password.value = "";
      });
      expect((await submit(form)).defaultPrevented).toBe(true);
      for (const input of [username, password]) {
        const error = container.querySelector(`#${input.id}-error`)!;
        expect([error.textContent, error.getAttribute("role")]).toEqual([t.required, "alert"]);
        expect(input.getAttribute("aria-describedby")).toBe(`${input.id}-error`);
        expect(input.getAttribute("aria-invalid")).toBe("true");
      }
      expect(document.activeElement).toBe(username);
      await act(async () => {
        username.value = "имя@company.kz";
        password.value = "secret";
        username.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(container.querySelector(`#${username.id}-error`)).toBeNull();
      expect((await submit(form)).defaultPrevented).toBe(true);
      expect(container.querySelector(`#${username.id}-error`)?.textContent).toBe(t.emailError);
      expect(container.querySelector(`#${password.id}-error`)).toBeNull();
    });

  it("forms with fields have noValidate; a valid sign-in is not stopped", async () => {
    for (const page of ["login-reset-password.ftl", "login-update-password.ftl", "login-otp.ftl", "login-update-profile.ftl"]) {
      const { container } = await render(page, "en");
      expect(container.querySelector("form")!.noValidate, page).toBe(true);
      await cleanup?.();
      cleanup = undefined;
    }
    const { container } = await render("login.ftl", "en");
    const form = container.querySelector<HTMLFormElement>("form#kc-form-login")!;
    await act(async () => {
      form.querySelector<HTMLInputElement>('input[name="username"]')!.value = "name@company.kz";
      form.querySelector<HTMLInputElement>('input[name="password"]')!.value = "secret";
    });
    const submitted = await submit(form);
    expect(submitted.defaultPrevented).toBe(false);
    expect(container.querySelector(".auth-error")).toBeNull();
  });

  it("вход: autocomplete username и current-password, кнопка показа пароля", async () => {
    const { container } = await render("login.ftl", "ru");
    expect(container.querySelector('input[name="username"]')?.getAttribute("autocomplete")).toBe("username");
    const password = container.querySelector<HTMLInputElement>('input[name="password"]')!;
    expect(password.getAttribute("autocomplete")).toBe("current-password");
    expect(password.minLength).toBe(-1);
    const toggle = container.querySelector<HTMLButtonElement>('button[data-auth-password="password"]')!;
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    await act(async () => toggle.click());
    expect(password.type).toBe("text");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(toggle.getAttribute("aria-label")).toBe(copy.ru.hide);
  });

  const filled = (container: HTMLElement, selector: string) =>
    [...container.querySelectorAll(selector)].filter((element) => element.textContent?.trim());

  // Общее сообщение по правилу displayMessage штатных шаблонов Keycloak 26: на terms.ftl его нет никогда, на страницах
  // профиля — только при messagesPerField.exists('global'), на остальных — пока у полей нет ошибки.
  // На страницах профиля сообщение без поля — `global` (так его отдаёт живой Keycloak; превью делает то же).
  const NEVER = ["terms.ftl"];
  const GLOBAL_ONLY = ["login-update-profile.ftl", "idp-review-user-profile.ftl", "update-email.ftl"];
  for (const page of PAGES) {
    const shown = !NEVER.includes(page);
    it(`${page}: ошибка сервиса — ${shown ? "один раз в карточке с role=\"alert\"" : "не выводится (штатный шаблон)"}`, async () => {
      const { container } = await render(page, "ru", { message: "error" });
      expect(emptyLiveRegions(container)).toEqual([]);
      const alerts = filled(container, '[role="alert"]');
      expect(alerts).toHaveLength(shown ? 1 : 0);
      if (!shown) return;
      expect(alerts[0]!.closest(".auth-card")).not.toBeNull();
      expect(alerts[0]!.textContent).toContain("Неверный адрес");
    });

    it(`${page}: сообщение не об ошибке — ${shown ? "один раз в карточке с role=\"status\"" : "не выводится"}`, async () => {
      const { container } = await render(page, "ru", { message: "success" });
      expect(emptyLiveRegions(container)).toEqual([]);
      expect(filled(container, '[role="alert"]')).toHaveLength(0);
      const statuses = filled(container, '[role="status"]');
      expect(statuses).toHaveLength(shown ? 1 : 0);
      if (shown) expect(statuses[0]!.closest(".auth-card")).not.toBeNull();
    });
  }

  for (const page of GLOBAL_ONLY) {
    it(`${page}: сообщение без messagesPerField.exists('global') не выводится (штатный шаблон)`, async () => {
      const { container } = await render(page, "ru", {}, (kc) =>
        Object.assign(kc, { message: { type: "error", summary: "Ошибка без поля" } }),
      );
      expect(filled(container, '[role="alert"], [role="status"]')).toHaveLength(0);
    });

    it(`${page}: ошибка у поля — у поля, без общего дубля`, async () => {
      const field = page === "update-email.ftl" ? "email" : "firstName";
      const { container } = await render(page, "ru", { message: "error", field });
      expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
      expect(container.querySelector(`#auth-${field}-error`)?.getAttribute("role")).toBe("alert");
    });
  }

  it("info.ftl и error.ftl: сообщение — текст страницы, предупреждение при действии приложения тоже выводится", async () => {
    for (const page of ["info.ftl", "error.ftl"]) {
      const { container } = await render(page, "ru", { message: "warning" }, (kc) =>
        Object.assign(kc, { isAppInitiatedAction: true }),
      );
      expect(filled(container, '[role="status"]')).toHaveLength(1);
      await cleanup?.();
      cleanup = undefined;
    }
  });

  it("предупреждение при действии, начатом приложением, не выводится (штатный template.ftl)", async () => {
    const { container } = await render("login-update-password.ftl", "ru", { message: "warning" }, (kc) =>
      Object.assign(kc, { isAppInitiatedAction: true }),
    );
    expect(filled(container, '[role="status"], [role="alert"]')).toHaveLength(0);
  });

  /** Сколько раз text встречается в тексте элемента. */
  const occurrences = (element: Element, text: string) => element.textContent!.split(text).length - 1;
  const SERVER_ERROR = "Неверный адрес электронной почты или пароль.";

  it("login.ftl как ответ живого Keycloak на неверный пароль: ошибка один раз, под почтой, оба поля aria-invalid", async () => {
    // Сервер отдаёт ту же ошибку и сообщением страницы, и у полей username и password.
    const { container } = await render("login.ftl", "ru", { message: "error", field: "username,password" }, (kc) =>
      Object.assign(kc, { login: { username: "name@company.local" } }),
    );
    const card = container.querySelector(".auth-card")!;
    expect(occurrences(container, SERVER_ERROR)).toBe(1);
    expect(occurrences(card, SERVER_ERROR)).toBe(1);
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(emptyLiveRegions(container)).toEqual([]);
    const username = container.querySelector<HTMLInputElement>('input[name="username"]')!;
    const password = container.querySelector<HTMLInputElement>('input[name="password"]')!;
    expect(username.getAttribute("aria-invalid")).toBe("true");
    expect(password.getAttribute("aria-invalid")).toBe("true");
    expect(username.value).toBe("name@company.local");
    const error = container.querySelector(`#${username.getAttribute("aria-describedby")}`)!;
    expect(error.id).toBe("auth-username-error");
    expect(error.getAttribute("role")).toBe("alert");
    expect(error.textContent).toBe(SERVER_ERROR);
    expect(password.hasAttribute("aria-describedby")).toBe(false);
  });

  it("login-password.ftl (почта скрыта): ошибка один раз — под паролем", async () => {
    const { container } = await render("login-password.ftl", "ru", { message: "error", field: "password" });
    expect(occurrences(container, SERVER_ERROR)).toBe(1);
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    const password = container.querySelector<HTMLInputElement>('input[name="password"]')!;
    expect(password.getAttribute("aria-invalid")).toBe("true");
    expect(container.querySelector(`#${password.getAttribute("aria-describedby")}`)?.textContent).toBe(SERVER_ERROR);
  });

  it("login-update-password.ftl: ошибка у password — один раз у поля, без общего дубля; aria-invalid у обоих полей", async () => {
    const { container } = await render("login-update-password.ftl", "ru", { message: "error", field: "password" });
    expect(occurrences(container, SERVER_ERROR)).toBe(1);
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(emptyLiveRegions(container)).toEqual([]);
    const first = container.querySelector<HTMLInputElement>('input[name="password-new"]')!;
    const second = container.querySelector<HTMLInputElement>('input[name="password-confirm"]')!;
    expect(first.getAttribute("aria-invalid")).toBe("true");
    expect(second.getAttribute("aria-invalid")).toBe("true");
    expect(first.getAttribute("aria-describedby")).toBe("auth-password-new-error auth-strength");
    expect(container.querySelector("#auth-password-new-error")?.textContent).toBe(SERVER_ERROR);
  });

  for (const [page, field, input] of [
    ["login-reset-password.ftl", "username", "username"],
    ["login-otp.ftl", "totp", "otp"],
    ["update-email.ftl", "email", "email"],
  ] as const) {
    it(`${page}: ошибка у ${field} — один раз у поля, без общего дубля`, async () => {
      const { container } = await render(page, "ru", { message: "error", field });
      expect(occurrences(container, SERVER_ERROR)).toBe(1);
      expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
      expect(emptyLiveRegions(container)).toEqual([]);
      const control = container.querySelector<HTMLInputElement>(`input[name="${input}"]`)!;
      expect(control.getAttribute("aria-invalid")).toBe("true");
      expect(container.querySelector(`#${control.getAttribute("aria-describedby")}`)?.textContent).toBe(SERVER_ERROR);
    });
  }

  it("HTML сообщения сервера проходит kcSanitize: скрипт и обработчики не попадают на страницу", async () => {
    const { container } = await render("login.ftl", "ru", {}, (kc) =>
      Object.assign(kc, { message: { type: "error", summary: '<b>Ошибка</b><script>alert(1)</script><img src=x onerror="alert(1)">' } }),
    );
    const alert = filled(container, '[role="alert"]')[0]!;
    expect(alert.querySelector("b")?.textContent).toBe("Ошибка");
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("[onerror]")).toBeNull();
  });

  it("ошибка поля — в p.auth-error[role=alert] поля, связанном через aria-describedby", async () => {
    const { container } = await render("login.ftl", "ru", { field: "username" });
    const input = container.querySelector<HTMLInputElement>('input[name="username"]')!;
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const error = container.querySelector(`#${input.getAttribute("aria-describedby")}`)!;
    expect(error.getAttribute("role")).toBe("alert");
    expect(error.textContent).toBe("Проверьте значение этого поля.");
  });

  it("login-update-password.ftl: ошибка у password-confirm — под подтверждением, связана, без общего дубля", async () => {
    const { container } = await render("login-update-password.ftl", "ru", { message: "error", field: "password-confirm" });
    expect(occurrences(container, SERVER_ERROR)).toBe(1);
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    const first = container.querySelector<HTMLInputElement>('input[name="password-new"]')!;
    const second = container.querySelector<HTMLInputElement>('input[name="password-confirm"]')!;
    expect(first.getAttribute("aria-invalid")).toBe("true");
    expect(second.getAttribute("aria-invalid")).toBe("true");
    expect(first.getAttribute("aria-describedby")).toBe("auth-strength");
    expect(second.getAttribute("aria-describedby")).toBe("auth-password-confirm-error");
    expect(container.querySelector("#auth-password-confirm-error")?.textContent).toBe(SERVER_ERROR);
  });

  it("login.ftl с usernameHidden: общая ошибка username/password — один раз, под паролем", async () => {
    const { container } = await render("login.ftl", "ru", { message: "error", field: "username,password" }, (kc) =>
      Object.assign(kc, { usernameHidden: true }),
    );
    expect(container.querySelector('input[name="username"]')).toBeNull();
    expect(occurrences(container, SERVER_ERROR)).toBe(1);
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    const password = container.querySelector<HTMLInputElement>('input[name="password"]')!;
    expect(password.getAttribute("aria-invalid")).toBe("true");
    expect(password.getAttribute("aria-describedby")).toBe("auth-password-error");
    expect(container.querySelector("#auth-password-error")?.textContent).toBe(SERVER_ERROR);
  });

  for (const summary of ["   ", "<br>", "<b> </b>&nbsp;"]) {
    it(`сообщение страницы без видимого текста (${JSON.stringify(summary)}) — ни alert, ни status`, async () => {
      for (const type of ["error", "info"]) {
        const { container } = await render("login.ftl", "ru", {}, (kc) => Object.assign(kc, { message: { type, summary } }));
        expect(container.querySelectorAll('[role="alert"], [role="status"]')).toHaveLength(0);
        await cleanup?.();
        cleanup = undefined;
      }
    });
  }

  it("ошибка поля из одних пробелов — нет p.auth-error и нет висячей ссылки aria-describedby", async () => {
    const { container } = await render("login.ftl", "ru", {}, (kc) =>
      Object.assign(kc.messagesPerField, {
        get: (name: string) => (name === "username" ? "  " : ""),
        existsError: (...names: string[]) => names.includes("username"),
        getFirstError: (...names: string[]) => (names.includes("username") ? "  " : ""),
      }),
    );
    expect(container.querySelectorAll('[role="alert"], [role="status"]')).toHaveLength(0);
    for (const input of container.querySelectorAll("input[aria-describedby]")) {
      for (const id of input.getAttribute("aria-describedby")!.split(" ")) {
        expect(container.querySelector(`#${id}`), id).not.toBeNull();
      }
    }
    expect(container.querySelector('input[name="username"]')?.hasAttribute("aria-describedby")).toBe(false);
  });

  for (const page of ["register.ftl", "webauthn-authenticate.ftl", "login-config-totp.ftl"]) {
    it(`${page} (не настроена): карточка «недоступно», без формы поставщика`, async () => {
      const { container } = await render(page, "ru");
      expect(container.querySelector("h1")?.textContent).toBe(copy.ru.errorTitle);
      expect(container.querySelector(".auth-heading p")?.textContent).toBe(copy.ru.unavailable);
      expect(container.querySelector("form")).toBeNull();
      expect(container.querySelector("a.auth-back")?.getAttribute("href")).toBeTruthy();
    });
  }
});
