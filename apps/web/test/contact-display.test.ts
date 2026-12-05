// A-11, P1-№7: показ контактов профиля — хвосты разметки источника убираются только при показе, склеенная строка
// нескольких людей — одна карточка, а не копия в каждой записи. A-14: расхождение «Итого» Adata считается точно.
import { describe, expect, it } from "vitest";

import { cleanContactText, contactCards, contactPeople } from "@/features/company-profile/contact-display";
import { taxRoundingGap } from "@/features/portal-diligence/tax-rounding";

const merged = "Synthetic Person, Manager,  , Second Synthetic, Senior tender specialist phone:   ext:133 Mob. Email";

describe("contact display (A-11, P1-№7)", () => {
  it("drops parse tails without touching real names", () => {
    expect(cleanContactText("Madina, mob")).toBe("Madina");
    expect(cleanContactText("Айгерим, тел.: ")).toBe("Айгерим");
    expect(cleanContactText("Сотникова Анна")).toBe("Сотникова Анна");
    expect(cleanContactText("Next Telman")).toBe("Next Telman");
    expect(cleanContactText("  ")).toBe("");
  });

  it("splits a merged name into people with their own positions", () => {
    expect(contactPeople(merged, null)).toEqual([
      { name: "Synthetic Person", role: "Manager" },
      { name: "Second Synthetic", role: "Senior tender specialist" },
    ]);
    expect(contactPeople("Synthetic Staff, Engineer", null)).toEqual([{ name: "Synthetic Staff", role: "Engineer" }]);
    expect(contactPeople("Synthetic Staff, Jr", "Engineer")).toEqual([{ name: "Synthetic Staff, Jr", role: "Engineer" }]);
  });

  it("shows records sharing one merged string as one card with every phone", () => {
    const record = { fullName: merged, position: null, role: null, email: null };
    const cards = contactCards([
      { ...record, phone: "+70000000001" },
      { ...record, phone: "+70000000002" },
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ phones: ["+70000000001", "+70000000002"], merged: true });
    expect(cards[0]!.people.map((p) => p.name)).toEqual(["Synthetic Person", "Second Synthetic"]);
  });

  it("keeps separate people with the same name as separate cards", () => {
    const cards = contactCards([
      { fullName: "Synthetic Staff", position: "Engineer", role: null, email: "a@x.kz", phone: null },
      { fullName: "Synthetic Staff", position: "Engineer", role: null, email: "b@x.kz", phone: null },
    ]);
    expect(cards).toHaveLength(2);
    expect(cards.every((card) => !card.merged)).toBe(true);
  });
});

describe("Adata tax total gap (A-14)", () => {
  it("is exact on integer and decimal strings", () => {
    expect(taxRoundingGap("1743798712", "381336421", "2125135132")).toBe("1");
    expect(taxRoundingGap("1031904715", "32884922", "1064789638")).toBe("1");
    expect(taxRoundingGap("2239422990", "300054205", "2539477195")).toBeNull();
    expect(taxRoundingGap("10.25", "0.5", "10.70")).toBe("0.05");
    expect(taxRoundingGap(null, "1", "1")).toBeNull();
  });
});
