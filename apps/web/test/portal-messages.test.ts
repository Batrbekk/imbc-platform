// Тексты оболочки и общих компонентов утверждённого портала на трёх языках (LANG-02).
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
    const names = (value: string) => [...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
    for (const [key, value] of Object.entries(portal.ru)) {
      expect(names(portal.kk[key] ?? ""), key).toEqual(names(value));
      expect(names(portal.en[key] ?? ""), key).toEqual(names(value));
    }
  });

  it("русские значения совпадают с прототипом (js/app.js, js/i18n.js)", () => {
    expect(portal.ru["shell.logout"]).toBe("Выйти");
    expect(portal.ru["shell.language"]).toBe("Язык");
    expect(portal.ru["shell.navigation"]).toBe("Меню");
    expect(portal.ru["shell.help"]).toBe("Справка");
    expect(portal.ru["roles.expert"]).toBe("Специалист IMBC");
  });
});
