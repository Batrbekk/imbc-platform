// Экраны входа приложения на карточках утверждённого дизайна: вход, код, ответственность, NDA, юридический текст.
// Прототип (js/auth.js) этих трёх шагов не знает: они собраны по образцу карточек invite/reset.
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Providers } from "@/components/app/providers";
import type { Me } from "@/lib/session";
import { AuthLayout } from "@/routes/auth/layout";
import { LegalDialog } from "@/routes/auth/legal-dialog";

import ru from "../messages/ru.json";
import { stubApi } from "./support/api";
import { renderRoute } from "./support/render";

vi.mock("@/lib/leave-app", () => ({ leaveApp: vi.fn(), reloadApp: vi.fn() }));

const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const classes = (el: Element | null) => (el ? Array.from(el.classList).join(" ") : null);

const me = (gates: Me["gates"], role: Me["user"]["role"] = "operator"): Me => ({
  user: {
    id: "00000000-0000-4000-8000-000000000001",
    email: "operator@operator.local",
    fullName: "Оператор",
    role,
    organizationId: "00000000-0000-4000-8000-000000000002",
    organizationType: role === "manufacturer" ? "manufacturer" : "operator",
    locale: "kk",
  },
  gates,
  homePath: "/dashboard",
  otpDelivery: "email",
});

/** Карточка экрана: .auth-single > section.imbc-card.auth-card > header.auth-heading > h1 (как invite/reset). */
function expectCard(title: string, { wide = false, hint }: { wide?: boolean; hint?: string } = {}) {
  const content = q(".auth-content");
  const wrap = content.firstElementChild!;
  expect(classes(wrap)).toBe(wide ? "auth-single auth-wide" : "auth-single");
  const card = wrap.querySelector(":scope > section.imbc-card.auth-card")!;
  expect(card).toBeTruthy();
  const header = card.querySelector(":scope > header.auth-heading")!;
  expect(header.querySelector(":scope > h1")!.textContent).toBe(title);
  expect(document.querySelectorAll("h1")).toHaveLength(1);
  if (hint) expect(header.querySelector(":scope > p")!.textContent).toBe(hint);
  return card;
}

describe("/login — карточка по login прототипа", () => {
  it("ошибка: h1, .auth-error[role=alert], ссылка в BFF и блок .auth-entry-links с регистрацией и сбросом пароля", async () => {
    renderRoute("/login?error=no_account&returnTo=%2Fcatalog", { locale: "ru" });
    await screen.findByRole("heading", { level: 1 });
    const card = expectCard(ru.login.title, { hint: ru.login.subtitle });
    expect(card.querySelector("a.auth-back")).toBeNull();

    const alert = card.querySelector("p.auth-error[role=alert]")!;
    expect(alert.textContent).toBe(ru.login.errors.no_account);

    const primary = card.querySelector<HTMLAnchorElement>("a.button.button--primary.auth-submit")!;
    expect(primary.getAttribute("href")).toBe("/api/auth/login?returnTo=%2Fcatalog&locale=ru&prompt=login");
    expect(Array.from(primary.children).map((c) => c.tagName + "." + c.className)).toEqual(["SPAN.", "I.ph ph-arrow-right"]);
    expect(primary.textContent).toBe(ru.login.useAnotherEmail);

    const entry = card.querySelector(":scope > .auth-entry-links")!;
    expect(entry).toBeTruthy();
    const [register, forgot] = Array.from(entry.children);
    expect(register!.tagName).toBe("DIV");
    expect(register!.querySelector(":scope > span")!.textContent).toBe(ru.portal.auth.forManufacturers);
    const registerLink = register!.querySelector<HTMLAnchorElement>(":scope > a.auth-link")!;
    expect(registerLink.getAttribute("href")).toBe("/register");
    expect(registerLink.textContent).toBe(ru.portal.auth.registerLink);
    expect(forgot!.tagName).toBe("A");
    expect(classes(forgot!)).toBe("auth-link");
    expect(forgot!.getAttribute("href")).toBe("/api/auth/password-reset?returnTo=%2Fcatalog&locale=ru");
    expect(forgot!.textContent).toBe(ru.portal.auth.forgot);
    // «Вход по приглашению» страницы в приложении нет.
    expect(card.textContent).not.toContain(ru.portal.auth.inviteLink);
  });

  it("выход: заголовок выхода, нет сообщения об ошибке, три действия остаются", async () => {
    renderRoute("/login?logged_out=1&returnTo=%2Fdashboard", { locale: "ru" });
    await screen.findByRole("heading", { level: 1 });
    const card = expectCard(ru.login.signedOutTitle, { hint: ru.login.signedOutDescription });
    expect(card.querySelector("[role=alert]")).toBeNull();
    expect(card.querySelector("a.button.button--primary.auth-submit")!.textContent).toBe(ru.login.signInAgain);
    expect(card.querySelectorAll(".auth-entry-links a.auth-link")).toHaveLength(2);
  });
});

describe("/auth/verify — код из письма", () => {
  const verifyApi = () =>
    stubApi({
      "GET /api/auth/me": { body: me({ mfa: false, responsibility: false }) },
      "POST /api/auth/otp/send": { body: { sent: true, retryAfter: 60 } },
    });

  it("карточка: запись с адресом, поле кода, отправка и повторная отправка; без сегментов input-otp и без ссылки назад", async () => {
    verifyApi();
    renderRoute("/auth/verify?returnTo=%2Fcatalog", { locale: "ru" });
    await screen.findByText(ru.verify.sent);
    const card = expectCard(ru.verify.title, { hint: ru.verify.hint });
    expect(card.querySelector("a.auth-back")).toBeNull();
    expect(q(".auth-content").querySelector(":scope > .auth-single > a.auth-back")).toBeNull();

    const record = card.querySelector(".auth-record")!;
    expect(record.querySelector("h3")!.textContent).toBe("operator@operator.local");
    expect(record.getAttribute("aria-live")).toBe("polite");

    const form = card.querySelector("form")!;
    const input = form.querySelector<HTMLInputElement>("div.form-field.auth-field input.form-input#auth-code")!;
    expect([input.inputMode, input.autocomplete, input.maxLength, input.name]).toEqual(["numeric", "one-time-code", 6, "code"]);
    expect(form.querySelector("label[for=auth-code]")!.textContent).toBe(ru.verify.codeLabel);
    expect(card.querySelector("[data-slot=input-otp]")).toBeNull();
    const submit = form.querySelector<HTMLButtonElement>("button[type=submit].button.button--primary.auth-submit")!;
    expect(submit.disabled).toBe(true);

    const resend = card.querySelector<HTMLButtonElement>("button.button.button--secondary")!;
    expect(resend.type).toBe("button");
    expect(resend.textContent).toContain(ru.verify.resendIn.replace("{seconds}", "60"));
    expect(resend.disabled).toBe(true);
  });

  it("ввод только цифр и не более шести; отправка открывается на шестой цифре; ошибка проверки — под полем", async () => {
    let calls = 0;
    stubApi({
      "GET /api/auth/me": { body: me({ mfa: false, responsibility: false }) },
      "POST /api/auth/otp/send": { body: { sent: true, retryAfter: 60 } },
      "POST /api/auth/otp/verify": () => {
        calls++;
        return Response.json({ type: "about:blank", title: "otp_invalid", status: 400, code: "otp_invalid" }, { status: 400 });
      },
    });
    const { user } = renderRoute("/auth/verify", { locale: "ru" });
    await screen.findByText(ru.verify.sent);
    const input = q<HTMLInputElement>("#auth-code");
    await user.type(input, "12a34-5678");
    expect(input.value).toBe("123456");
    const submit = q<HTMLButtonElement>("button.auth-submit[type=submit]");
    expect(submit.disabled).toBe(false);
    await user.click(submit);
    await waitFor(() => expect(q("#auth-code-error").textContent).toBe(ru.verify.invalid));
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(calls).toBe(1);
  });

  it("выход к другому адресу — кнопка .auth-back, а не ссылка на /login", async () => {
    verifyApi();
    renderRoute("/auth/verify", { locale: "ru" });
    await screen.findByText(ru.verify.sent);
    const exit = screen.getByRole("button", { name: ru.auth.changeAccount });
    expect(exit.tagName).toBe("BUTTON");
    expect(classes(exit)).toBe("auth-back");
  });
});

describe("/auth/responsibility", () => {
  it("карточка с текстом согласия, формой с кнопкой «Принимаю» и выходом; один h1", async () => {
    stubApi({ "GET /api/auth/me": { body: me({ mfa: true, responsibility: false }) } });
    renderRoute("/auth/responsibility", { locale: "ru" });
    await screen.findByRole("button", { name: ru.responsibility.accept });
    const card = expectCard(ru.responsibility.title);
    expect(card.querySelector(":scope > p")!.textContent).toBe(ru.responsibility.text);
    const submit = card.querySelector("form button[type=submit].button.button--primary.auth-submit")!;
    expect(submit.textContent).toBe(ru.responsibility.accept);
    expect(card.querySelector("a.auth-back")).toBeNull();
    expect(screen.getByRole("button", { name: ru.auth.signOut }).className).toBe("auth-back");
  });

  it("сбой сохранения — сообщение .auth-error[role=alert] над кнопкой", async () => {
    stubApi({
      "GET /api/auth/me": { body: me({ mfa: true, responsibility: false }) },
      "POST /api/auth/responsibility": () => Response.json({ code: "x" }, { status: 500 }),
    });
    const { user } = renderRoute("/auth/responsibility", { locale: "ru" });
    await user.click(await screen.findByRole("button", { name: ru.responsibility.accept }));
    const alert = await screen.findByText(ru.responsibility.error);
    expect(alert.tagName).toBe("P");
    expect(classes(alert)).toBe("auth-error");
    expect(alert.getAttribute("role")).toBe("alert");
  });
});

describe("/auth/nda", () => {
  const session = me({ mfa: true, responsibility: true, initialNdaRequired: true }, "manufacturer");
  const state = (accepted = false) => ({
    accountId: session.user.id,
    organizationId: session.user.organizationId,
    nda: { version: 3, body: "Первый абзац.\n\nВторой абзац." },
    accepted,
    profileLinked: accepted,
    acceptedAt: accepted ? "2026-11-18T00:00:00.000Z" : null,
  });

  it("широкая карточка: запись с текстом документа, согласие label.auth-agree, кнопка; согласие открывает кнопку", async () => {
    stubApi({ "GET /api/auth/me": { body: session }, "GET /api/v1/nda/initial": { body: state() } });
    const { user } = renderRoute("/auth/nda", { locale: "ru" });
    await screen.findByRole("document");
    const card = expectCard(ru.initialNda.title, { wide: true, hint: ru.initialNda.description });
    const record = card.querySelector("form .auth-record")!;
    expect(record.querySelector("h3")!.textContent).toContain(ru.legal.nda.title.replace("{version}", "3"));
    const doc = record.querySelector<HTMLElement>("[role=document]")!;
    expect(doc.textContent).toBe("Первый абзац.\n\nВторой абзац.");
    expect(doc.tabIndex).toBe(0);
    expect(doc.getAttribute("aria-labelledby")).toBe(record.querySelector("h3")!.id);

    const agree = card.querySelector<HTMLInputElement>("label.auth-agree > input[type=checkbox]")!;
    expect(agree.closest("label")!.textContent).toBe(ru.initialNda.checkbox);
    const submit = card.querySelector<HTMLButtonElement>("form button[type=submit].button--primary.auth-submit")!;
    expect(submit.disabled).toBe(true);
    await user.click(agree);
    expect(agree.checked).toBe(true);
    expect(submit.disabled).toBe(false);
    expect(card.querySelector("a.auth-back")).toBeNull();
    expect(screen.getByRole("button", { name: ru.auth.signOut }).className).toBe("auth-back");
  });

  it("уже принятая версия: вместо согласия — пояснение, кнопка «Продолжить»", async () => {
    stubApi({ "GET /api/auth/me": { body: session }, "GET /api/v1/nda/initial": { body: state(true) } });
    renderRoute("/auth/nda", { locale: "ru" });
    await screen.findByText(ru.initialNda.alreadyAccepted);
    expect(document.querySelector("label.auth-agree")).toBeNull();
    expect(screen.getByRole("button", { name: ru.initialNda.continue })).toBeTruthy();
  });
});

describe("LegalDialog на Panel", () => {
  const dialogs = () => (
    <Providers initialLocale="ru" initialMessages={ru}>
      <button type="button">до</button>
      <LegalDialog title="Условия" body={"ВРЕМЕННЫЙ ТЕКСТ — заглушка.\n\nВторой абзац."} trigger={<button type="button">открыть</button>} />
      <button type="button">после</button>
    </Providers>
  );

  it("открывается как .final-dialog в #final-overlay с названием по заголовку, текстом и отметкой «Заглушка»", async () => {
    render(dialogs());
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "открыть" }));
    const dialog = await screen.findByRole("dialog", { name: "Условия" });
    expect(dialog.closest("#final-overlay > .final-backdrop")).toBeTruthy();
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.textContent).toContain(ru.legal.placeholder);
    const doc = screen.getByRole("document", { name: "Условия" });
    expect(doc.textContent).toBe("ВРЕМЕННЫЙ ТЕКСТ — заглушка.\n\nВторой абзац.");
    expect(doc.tabIndex).toBe(0);
  });

  it("Tab не покидает окно; Escape и кнопка «Закрыть» закрывают и возвращают фокус на открывший элемент", async () => {
    render(dialogs());
    const user = userEvent.setup();
    const opener = screen.getByRole("button", { name: "открыть" });
    await user.click(opener);
    const dialog = await screen.findByRole("dialog", { name: "Условия" });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    for (let i = 0; i < 5; i++) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));

    await user.click(opener);
    await user.click(await screen.findByRole("button", { name: ru.legal.close }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
    cleanup();
  });
});

describe("рамка берёт экран из маршрута (handle.authView), а не из адреса", () => {
  const routes = [
    {
      element: <AuthLayout />,
      children: [
        { path: "a", handle: { authView: "verify" }, element: <p>a</p> },
        { path: "b/nested", handle: { authView: "nda" }, element: <p>b</p> },
        { path: "c", element: <p>c</p> },
      ],
    },
  ];
  it.each([
    ["/a", "verify"],
    ["/b/nested", "nda"],
    ["/c", "login"],
  ])("%s → %s", async (path, view) => {
    renderRoute(path, { routes });
    await act(async () => {});
    expect(document.body.dataset.auth).toBe(view);
    expect(q(".auth-content").getAttribute("data-auth-view")).toBe(view);
    cleanup();
  });

  it.each([
    ["/login?error=no_account", "login", me({ mfa: false, responsibility: false })],
    ["/register", "register", me({ mfa: false, responsibility: false })],
    ["/auth/verify", "verify", me({ mfa: false, responsibility: false })],
    ["/auth/responsibility", "responsibility", me({ mfa: true, responsibility: false })],
    ["/auth/nda", "nda", me({ mfa: true, responsibility: true, initialNdaRequired: true }, "manufacturer")],
  ])("пять экранов приложения: %s → %s", async (path, view, session) => {
    stubApi({
      "GET /api/auth/me": { body: session },
      "POST /api/auth/otp/send": { body: { sent: true, retryAfter: 60 } },
    });
    renderRoute(path, { locale: "kk" });
    await waitFor(() => expect(q(".auth-content")).toBeTruthy());
    expect(q(".auth-content").getAttribute("data-auth-view")).toBe(view);
    expect(document.body.dataset.auth).toBe(view);
    cleanup();
  });
});
