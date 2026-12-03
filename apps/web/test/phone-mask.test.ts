// P2-13 (QA 02.12.2026), MAN-15: the Kazakhstan phone mask `+7 (___) ___-__-__` on typing and paste.
import { normalizeProfilePhone } from "@imbc/contracts";
import { describe, expect, it } from "vitest";
import { maskPhone, PHONE_MASK_PLACEHOLDER } from "@/features/profile/phone-mask";

describe("phone mask (P2-13)", () => {
  it.each([
    ["87001234567", "+7 (700) 123-45-67"],
    ["77001234567", "+7 (700) 123-45-67"],
    ["+77001234567", "+7 (700) 123-45-67"],
    ["8 700 123 45 67", "+7 (700) 123-45-67"],
    ["+7 700 123-45-67", "+7 (700) 123-45-67"],
    ["7001234567", "+7 (700) 123-45-67"],
  ])("pastes %s as %s, which the contract stores as E.164", (input, masked) => {
    expect(maskPhone(input)).toBe(masked);
    expect(normalizeProfilePhone(maskPhone(input))).toBe("+77001234567");
  });

  it("formats while typing digit by digit and never inserts a closing mark ahead of the next digit", () => {
    let value = "";
    const shown: string[] = [];
    for (const digit of "87001234567") {
      value = maskPhone(value + digit);
      shown.push(value);
    }
    expect(shown).toEqual([
      "+7", "+7 (7", "+7 (70", "+7 (700", "+7 (700) 1", "+7 (700) 12", "+7 (700) 123",
      "+7 (700) 123-4", "+7 (700) 123-45", "+7 (700) 123-45-6", "+7 (700) 123-45-67",
    ]);
    expect(maskPhone(value + "9")).toBe("+7 (700) 123-45-67");
  });

  it("erases backwards without getting stuck on a bracket or a hyphen", () => {
    expect(maskPhone("+7 (700) ")).toBe("+7 (700");
    expect(maskPhone("+7 (700) 123-")).toBe("+7 (700) 123");
    expect(maskPhone("+7 (")).toBe("+7");
    expect(maskPhone("+")).toBe("+");
    expect(maskPhone("")).toBe("");
  });

  it("keeps a number of another country as typed: MAN-15 accepts any country code", () => {
    expect(maskPhone("+44 20 7946 0958")).toBe("+44 20 7946 0958");
    expect(maskPhone("+49")).toBe("+49");
    expect(maskPhone("0049 30 123456")).toBe("0049 30 123456");
  });

  it("is idempotent, so a stored or already masked value shows the same mask", () => {
    const once = maskPhone("+77010000101");
    expect(once).toBe("+7 (701) 000-01-01");
    expect(maskPhone(once)).toBe(once);
    expect(PHONE_MASK_PLACEHOLDER).toBe("+7 (___) ___-__-__");
  });
});
