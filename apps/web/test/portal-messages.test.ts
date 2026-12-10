// Тексты оболочки и общих компонентов утверждённого портала на трёх языках (LANG-02).
import { createTranslator } from "use-intl";
import { describe, expect, it } from "vitest";
import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";

function flatten(value: unknown, prefix = ""): Record<string, string> {
  if (typeof value === "string") return { [prefix]: value };
  const result: Record<string, string> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    Object.assign(result, flatten(child, prefix ? `${prefix}.${key}` : key));
  }
  return result;
}

const portal = {
  en: flatten((en as { portal?: unknown }).portal ?? {}),
  kk: flatten((kk as { portal?: unknown }).portal ?? {}),
  ru: flatten((ru as { portal?: unknown }).portal ?? {}),
};

describe("portal messages", () => {
  it("наборы ключей portal.* совпадают в kk, ru и en", () => {
    const expected = Object.keys(portal.ru).sort();
    expect(expected.length).toBeGreaterThan(0);
    expect(Object.keys(portal.kk).sort()).toEqual(expected);
    expect(Object.keys(portal.en).sort()).toEqual(expected);
  });

  it("значения непустые", () => {
    for (const [locale, entries] of Object.entries(portal)) {
      for (const [key, value] of Object.entries(entries)) {
        expect(value.trim(), `${locale}: portal.${key}`).not.toBe("");
      }
    }
  });

  it("ключи оболочки, ролей и общих компонентов на месте", () => {
    for (const key of ["logout", "language", "navigation", "help"]) {
      expect(portal.ru, key).toHaveProperty(`shell.${key}`);
    }
    for (const role of ["operator", "observer", "director", "manufacturer", "expert", "administrator"]) {
      expect(portal.ru, role).toHaveProperty(`roles.${role}`);
    }
    for (const key of ["perPage", "previousPage", "nextPage", "resetFilters", "discardTitle", "rowActions.heading"]) {
      expect(portal.ru, key).toHaveProperty(`ui.${key}`);
    }
  });

  it("демо-ключи прототипа не перенесены", () => {
    for (const entries of Object.values(portal)) {
      expect(entries).not.toHaveProperty("shell.switchRole");
      expect(entries).not.toHaveProperty("shell.loginScreen");
      expect(entries).not.toHaveProperty("shell.sme");
      expect(entries).not.toHaveProperty("shell.admin");
    }
  });

  it("плейсхолдеры одинаковы во всех языках", () => {
    // Кратность проверяется для всех ключей; для plural-ключей — множество имён
    // (один и тот же {total} стоит в каждой форме ru и в единственной форме kk).
    const names = (value: string, unique: boolean) => {
      const all = [...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
      return (unique ? [...new Set(all)] : all).sort();
    };
    for (const [key, value] of Object.entries(portal.ru)) {
      const unique = value.includes("plural,");
      expect(names(portal.kk[key] ?? "", unique), key).toEqual(names(value, unique));
      expect(names(portal.en[key] ?? "", unique), key).toEqual(names(value, unique));
    }
  });

  it("русские значения совпадают с прототипом (js/app.js, js/i18n.js)", () => {
    expect(portal.ru["shell.logout"]).toBe("Выйти");
    expect(portal.ru["shell.language"]).toBe("Язык");
    expect(portal.ru["shell.navigation"]).toBe("Меню");
    expect(portal.ru["shell.help"]).toBe("Справка");
  });

  it("названия SME и генерального директора IMBC — по глоссарию v1.4 (Avoid: Expert, Director)", () => {
    expect(portal.ru["roles.expert"]).toBe("Специалист IMBC");
    expect(portal.ru["roles.director"]).toBe("Генеральный директор IMBC");
    expect(portal.en["roles.expert"]).toBe("IMBC SME");
    expect(portal.en["roles.director"]).toBe("IMBC general director");
  });

  describe("portal.catalogue и portal.company — тексты каталога и профиля (LANG-02, OPR-06, OPR-10)", () => {
    const group = (entries: Record<string, string>, name: string) =>
      Object.keys(entries)
        .filter((key) => key.startsWith(`${name}.`))
        .sort();
    const names = (value: string, unique: boolean) => {
      const all = [...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
      return (unique ? [...new Set(all)] : all).sort();
    };

    it("ключи каталога и профиля на трёх языках", () => {
      for (const name of ["catalogue", "company"]) {
        const expected = group(portal.ru, name);
        expect(expected.length, name).toBeGreaterThan(20);
        expect(group(portal.kk, name), `kk: ${name}`).toEqual(expected);
        expect(group(portal.en, name), `en: ${name}`).toEqual(expected);
        for (const key of expected) {
          for (const [locale, entries] of Object.entries(portal)) {
            expect(entries[key]?.trim(), `${locale}: portal.${key}`).toBeTruthy();
            const unique = (portal.ru[key] ?? "").includes("plural,");
            expect(names(entries[key] ?? "", unique), `${locale}: portal.${key}`).toEqual(
              names(portal.ru[key] ?? "", unique),
            );
          }
        }
      }
      for (const key of ["filters", "filtersCount"]) {
        for (const entries of Object.values(portal)) expect(entries, key).toHaveProperty(`ui.${key}`);
      }
    });

    it("ключи, названные в плане, на месте", () => {
      for (const key of [
        "catalogue.subtitle",
        "catalogue.export",
        ...["title", "companies", "rows", "format", "hint", "submit", "submitting", "empty", "failed"].map(
          (name) => `catalogue.exportDialog.${name}`,
        ),
        "catalogue.tier.tier_1",
        "catalogue.columns.verification",
        "catalogue.freshUnresponsive",
        "company.tab.contacts",
        "company.card.eondiris",
        "company.kv.legalName",
        "company.productCount",
        "company.focal",
        "company.downloadPdf",
      ]) {
        expect(portal.ru, key).toHaveProperty(key);
      }
    });

    it("строки дословно по прототипу", () => {
      expect(portal.ru["catalogue.title"]).toBe("Производители");
      expect(portal.en["catalogue.emptyTitle"]).toBe("No Manufacturers Found");
      expect(portal.kk["catalogue.freshActive"]).toBe("Деректер өзекті");
      expect(portal.en["company.requestData"]).toBe("Request Information");
      expect(portal.kk["company.sections"]).toBe("Профиль бөлімдері");
    });

    it("значения, взятые из существующих ключей, совпадают с ними", () => {
      const existing = {
        "catalogue.copyLink": ["catalog", "copyLink"],
        "catalogue.freshUnresponsive": ["catalog", "status", "unresponsive"],
      } as const;
      const read = (root: unknown, path: readonly string[]) =>
        path.reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], root);
      for (const [key, path] of Object.entries(existing)) {
        expect(portal.ru[key]).toBe(read(ru, path));
        expect(portal.kk[key]).toBe(read(kk, path));
        expect(portal.en[key]).toBe(read(en, path));
      }
    });

    it("plural-сообщения отображаются реальным форматтером (ru: 1, 2, 5, 21; kk: 1, 5)", () => {
      const render = (locale: "ru" | "kk", messages: unknown, key: string, count: number) =>
        (
          createTranslator({ locale, messages: messages as never } as never) as unknown as (
            key: string,
            values: Record<string, unknown>,
          ) => string
        )(`portal.${key}`, { count, total: String(count) });
      for (const [key, forms] of Object.entries({
        "catalogue.subtitle": ["компания", "компании", "компаний", "компания"],
        "company.productCount": ["позиция", "позиции", "позиций", "позиция"],
      })) {
        const suffix = key === "catalogue.subtitle" ? " в выборке" : "";
        expect(render("ru", ru, key, 1)).toBe(`1 ${forms[0]}${suffix}`);
        expect(render("ru", ru, key, 2)).toBe(`2 ${forms[1]}${suffix}`);
        expect(render("ru", ru, key, 5)).toBe(`5 ${forms[2]}${suffix}`);
        expect(render("ru", ru, key, 21)).toBe(`21 ${forms[3]}${suffix}`);
      }
      expect(render("kk", kk, "catalogue.subtitle", 1)).toBe("1 компания іріктелді");
      expect(render("kk", kk, "catalogue.subtitle", 5)).toBe("5 компания іріктелді");
      expect(render("kk", kk, "company.productCount", 1)).toBe("1 позиция");
      expect(render("kk", kk, "company.documentCount", 5)).toBe("5 құжат");
      expect(render("kk", kk, "company.contactCount", 5)).toBe("5 байланыс");
    });

    it("нет форматирования чисел и дат в сообщениях", () => {
      for (const [locale, entries] of Object.entries(portal)) {
        for (const [key, value] of Object.entries(entries)) {
          if (!key.startsWith("catalogue.") && !key.startsWith("company.")) continue;
          expect(value, `${locale}: portal.${key}`).not.toMatch(/#|, ?number|, ?date/);
        }
      }
    });
  });

  describe("portal.auth — тексты экранов входа (js/locales/auth.js прототипа)", () => {
    const authKeys = (entries: Record<string, string>) =>
      Object.keys(entries)
        .filter((key) => key.startsWith("auth."))
        .sort();

    it("набор ключей portal.auth.* не пуст и совпадает в kk, ru и en", () => {
      const expected = authKeys(portal.ru);
      expect(expected).toHaveLength(75); // AUTH-01: две группы партнёров, название ленты и подсказка для ручной прокрутки.
      expect(authKeys(portal.kk)).toEqual(expected);
      expect(authKeys(portal.en)).toEqual(expected);
    });

    it("демо-ключей прототипа нет (карточки ролей, демо-личности, данные-заглушки Adata)", () => {
      const demo = [
        "roles",
        "demo",
        "entrance.invite",
        "entrance.register",
        "entrance.system",
        "identity.operator",
        "identity.observer",
        "identity.director",
        "identity.manufacturer",
        "identity.sme",
        "identity.admin",
        "ministry",
        "displayLogin",
        "defaultForm",
        "fixtureName",
        "fixtureName2",
        "fixtureNameOther",
        "fixtureDirector",
        "fixtureAddress",
        "fixtureActivity",
        // совпадают с portal.roles.* во всех языках — не дублируются
        "role.operator",
        "role.observer",
        "role.manufacturer",
        // ключи прототипа с нашими кодами ролей
        "role.sme",
        "role.admin",
      ];
      for (const [locale, entries] of Object.entries(portal)) {
        for (const key of demo) {
          expect(entries, `${locale}: portal.auth.${key}`).not.toHaveProperty(`auth.${key}`);
        }
      }
    });

    it("подписи ролей приглашения — с нашими кодами ролей", () => {
      for (const key of ["role.director", "role.expert", "role.administrator"]) {
        expect(portal.ru, key).toHaveProperty(`auth.${key}`);
      }
    });

    it("русские значения совпадают с прототипом", () => {
      expect(portal.ru["auth.login"]).toBe("Вход в портал");
      expect(portal.ru["auth.signIn"]).toBe("Войти");
      expect(portal.ru["auth.forgot"]).toBe("Забыли пароль?");
      expect(portal.ru["auth.register"]).toBe("Регистрация производителя");
      expect(portal.ru["auth.resetSend"]).toBe("Отправить ссылку для сброса");
      expect(portal.ru["auth.resetSent"]).toBe(
        "Если аккаунт существует, письмо со ссылкой для сброса отправлено на {email}",
      );
    });
  });
});
