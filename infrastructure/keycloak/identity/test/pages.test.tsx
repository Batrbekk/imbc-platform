import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { KcContext } from "../src/login/KcContext";
import KcPage from "../src/login/KcPage";
import { copy, type Locale } from "../src/login/translations";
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

describe("страницы сервиса идентификации", () => {
  for (const page of PAGES) {
    for (const locale of LOCALES) {
      it(`${page} (${locale}): рамка, один h1 на языке страницы`, async () => {
        const { container } = await render(page, locale);
        expect(container.querySelector("main#main-content > section#auth-screen .auth-content .auth-card")).not.toBeNull();
        const headings = container.querySelectorAll("h1");
        expect(headings).toHaveLength(1);
        expect(Object.values(copy[locale])).toContain(headings[0]!.textContent);
        expect(document.documentElement.lang).toBe(locale);
        expect(document.body.dataset.auth).toBeTruthy();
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
    expect(first.getAttribute("aria-describedby")).toBe("auth-password-new-error auth-strength");
    expect(container.querySelector("#auth-strength span")?.textContent).toBe(copy.ru.passwordHint);
    await act(async () => {
      first.value = "correct horse battery";
      second.value = "something else";
      second.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(second.validationMessage).toBe(copy.ru.mismatch);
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

  for (const page of PAGES) {
    it(`${page}: ошибка сервиса — один раз в карточке с role="alert", HTML через kcSanitize`, async () => {
      const { container } = await render(page, "ru", { message: "error" });
      const alerts = filled(container, '[role="alert"]');
      expect(alerts).toHaveLength(1);
      expect(alerts[0]!.closest(".auth-card")).not.toBeNull();
      expect(alerts[0]!.textContent).toContain("Неверный адрес");
    });

    it(`${page}: сообщение не об ошибке — один раз в карточке с role="status"`, async () => {
      const { container } = await render(page, "ru", { message: "success" });
      expect(filled(container, '[role="alert"]')).toHaveLength(0);
      const statuses = filled(container, '[role="status"]');
      expect(statuses).toHaveLength(1);
      expect(statuses[0]!.closest(".auth-card")).not.toBeNull();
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
