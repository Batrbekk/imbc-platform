import { describe, expect, it, test } from "vitest";

// Рамка приложения теперь — AuthFrame по утверждённому дизайну (portal-auth-frame.test.tsx); правой панели реестра
// и её текстов authLayout в ней нет. Рамку темы Keycloak переписывает задача 5 фазы 0б; до неё сверка ждёт.
describe("рамка экранов входа", () => {
  it("тексты authLayout остаются в словарях до уборки: наборы ключей совпадают на kk, ru и en", async () => {
    const [kk, ru, en] = await Promise.all([
      import("../messages/kk.json"),
      import("../messages/ru.json"),
      import("../messages/en.json"),
    ]);
    const keys = (m: { authLayout: Record<string, string> }) => Object.keys(m.authLayout).sort();
    expect(keys(kk)).toEqual(keys(ru));
    expect(keys(en)).toEqual(keys(ru));
  });

  test.todo("включить в задаче 5 фазы 0б: рамка темы Keycloak и рамка SPA показывают одни и те же тексты на kk, ru и en (LANG-01)");
});
