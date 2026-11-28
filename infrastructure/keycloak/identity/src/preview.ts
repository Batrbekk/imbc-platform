import { createGetKcContextMock } from "keycloakify/login/KcContext";
import type { KcContext } from "./login/KcContext";

/*
 * Только для разработки (npm run dev): контекст страницы из фикстур Keycloakify.
 *   ?page=<страница>.ftl&locale=kk|ru|en — экран и язык (страницы без своего экрана — запасной экран, например register.ftl);
 *   &message=error|success|warning|info — сообщение сервиса в карточке;
 *   &field=<ключ kc.messagesPerField> — ошибка поля (username, password, password-confirm, totp, email, firstName…).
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
  if (field) {
    const text = "Проверьте значение этого поля.";
    Object.assign(kc.messagesPerField, {
      get: (name: string) => (name === field ? text : ""),
      existsError: (...names: string[]) => names.includes(field),
    });
  }
  return kc;
}
