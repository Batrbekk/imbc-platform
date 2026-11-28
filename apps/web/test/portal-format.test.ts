import { describe, expect, it } from "vitest";

import { dateOrNotSpecified, formatDate, formatNumber, initials, personInitials } from "@/portal/ui/format";
import { formatPhone, isValidEmail, isValidPhone } from "@/portal/ui/validate";

describe("formatPhone (js/ui.js)", () => {
  it.each([
    ["87011234567", "+7 (701) 123-45-67"],
    ["+7701", "+7 (701)"],
    ["", ""],
    ["+", "+"],
    ["+7", "+7"],
    ["7011234567", "+7 (701) 123-45-67"],
    ["+44 20 7946 0958", "+44 207 946 095 8"],
    ["+49301234567", "+49 301 234 567"],
  ])("%s -> %s", (input, expected) => expect(formatPhone(input)).toBe(expected));
  it("null не падает", () => expect(formatPhone(null)).toBe(""));
});

describe("isValidPhone / isValidEmail", () => {
  it("телефон", () => {
    expect(isValidPhone("+7 (701) 123-45-67")).toBe(true);
    expect(isValidPhone("87011234567")).toBe(false);
    expect(isValidPhone("+7 (701) 123-45")).toBe(false);
    expect(isValidPhone("+44 207 946 0958")).toBe(true);
    expect(isValidPhone("")).toBe(false);
    expect(isValidPhone(null)).toBe(false);
  });
  it("почта: только латиница", () => {
    expect(isValidEmail("a@b.kz")).toBe(true);
    expect(isValidEmail("тест@mail.kz")).toBe(false);
    expect(isValidEmail("a@почта.kz")).toBe(false);
    expect(isValidEmail("a@b")).toBe(false);
    expect(isValidEmail("a@@b.kz")).toBe(false);
    expect(isValidEmail("")).toBe(false);
    expect(isValidEmail(undefined)).toBe(false);
  });
});

describe("initials / personInitials", () => {
  it("инициалы компании без формы и кавычек", () => {
    expect(initials("Ахметов Олжас")).toBe("АО");
    expect(initials("ТОО «AMPO»")).toBe("A");
    expect(initials("АО Казпромбанк-Север Альфа")).toBe("КС");
    expect(initials("")).toBe("");
    expect(initials(null)).toBe("");
  });
  it("инициалы человека", () => {
    expect(personInitials("  айгуль Нурлан ")).toBe("АН");
    expect(personInitials(undefined)).toBe("");
  });
});

describe("formatDate / formatNumber", () => {
  it("дата ДД.ММ.ГГГГ без сдвига часового пояса", () => {
    expect(formatDate("2026-11-28", "ru")).toBe("28.11.2026");
    expect(formatDate("2026-11-28", "kk")).toBe("28.11.2026");
    expect(formatDate("2026-11-28", "en")).toBe("28.11.2026");
  });
  it("пустое и нечитаемое", () => {
    expect(formatDate("", "ru")).toBe("—");
    expect(formatDate(null, "ru")).toBe("—");
    expect(formatDate("не дата", "ru")).toBe("не дата");
  });
  it("dateOrNotSpecified", () => {
    expect(dateOrNotSpecified("", "ru", "Не указано")).toBe("Не указано");
    expect(dateOrNotSpecified("2026-11-28", "ru", "Не указано")).toBe("28.11.2026");
  });
  it("число", () => {
    expect(formatNumber(1234567, "ru")).toBe(new Intl.NumberFormat("ru-RU").format(1234567));
    expect(formatNumber(0.5, "en", { style: "percent" })).toBe("50%");
  });
});
