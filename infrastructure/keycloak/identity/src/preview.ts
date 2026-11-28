import { createGetKcContextMock } from "keycloakify/login/KcContext";
import type { KcContext } from "./login/KcContext";

/*
 * Только для разработки (npm run dev): контекст страницы из фикстур Keycloakify.
 *   ?page=<страница>.ftl&locale=kk|ru|en — экран и язык (страницы без своего экрана — запасной экран, например register.ftl);
 *   &message=error|success|warning|info — сообщение сервиса в карточке;
 *   &field=<ключи kc.messagesPerField через запятую> — ошибки полей (username, password, password-confirm, totp, email,
 *     firstName…); вместе с &message=error у полей тот же текст, что в сообщении, — так отвечает живой Keycloak на
 *     неверный пароль (&message=error&field=username,password); на страницах профиля &message без &field — общее
 *     сообщение (messagesPerField.exists('global')), как его отдаёт живой Keycloak.
 * Те же фикстуры читает test/pages.test.tsx (npm test).
 */
export function createPreviewContext(query = new URLSearchParams(location.search)): KcContext {
  const pageId = (query.get("page") || "login.ftl") as KcContext["pageId"];
  const locale = query.get("locale") || "ru";
  const message = query.get("message") as "error" | "success" | "warning" | "info" | null;
  const field = query.get("field");
  const keep = (languageTag: string) => {
    const next = new URLSearchParams(query);
    next.set("locale", languageTag);
    return `?${next.toString()}`;
  };
  const { getKcContextMock } = createGetKcContextMock({
    kcContextExtension: {},
    kcContextExtensionPerPage: {},
    overrides: {
      themeName: "imbc",
      realm: { name: "imbc", displayName: "IMBC", registrationEmailAsUsername: true },
      locale: {
        currentLanguageTag: locale,
        supported: ["kk", "ru", "en"].map((languageTag) => ({ languageTag, label: languageTag, url: keep(languageTag) })),
      },
      url: { loginAction: "#preview-submit", loginUrl: "?page=login.ftl", loginRestartFlowUrl: "?page=login.ftl" },
    },
  });
  const kc = getKcContextMock({ pageId });
  if (message) {
    const summaries = {
      error: "Неверный адрес электронной почты или пароль.",
      success: "Ваша учётная запись обновлена.",
      warning: "Необходимо сменить пароль, чтобы активировать учётную запись.",
      info: "В ближайшее время вы получите письмо с инструкциями.",
    };
    Object.assign(kc, { message: { type: message, summary: summaries[message] } });
  }
  // Страницы профиля: сообщение без поля живой Keycloak относит к `global` (messagesPerField.exists('global')).
  const profilePages = ["login-update-profile.ftl", "idp-review-user-profile.ftl", "update-email.ftl"];
  if (message && !field && profilePages.includes(pageId)) {
    const summary = kc.message?.summary ?? "";
    const get = (name: string) => (name === "global" ? summary : "");
    Object.assign(kc.messagesPerField, { get, exists: (name: string) => get(name) !== "" });
  }
  if (field) {
    const fields = field.split(",").filter(Boolean);
    const text = message === "error" ? kc.message?.summary ?? "" : "Проверьте значение этого поля.";
    const get = (name: string) => (fields.includes(name) ? text : "");
    Object.assign(kc.messagesPerField, {
      get,
      exists: (name: string) => get(name) !== "",
      existsError: (...names: string[]) => names.some((name) => fields.includes(name)),
      getFirstError: (...names: string[]) => get(names.find((name) => fields.includes(name)) ?? ""),
    });
  }
  return kc;
}
