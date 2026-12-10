import { describe, expect, it } from "vitest";
import { formatNational, nationalDigits } from "@/features/profile/phone-mask";

describe("QA-04: Kazakhstan phone input", () => {
  it.each(["87001234567", "77001234567", "+77001234567", "8 700 123 45 67", "0077001234567", "7001234567"])(
    "recognizes a complete number from paste or autofill: %s", (input) => {
      expect(nationalDigits(input)).toBe("7001234567");
      expect(formatNational(nationalDigits(input)!)).toBe("+7 (700) 123-45-67");
    });
  it.each(["+44 20 7946 0958", "00442079460958", "+770012345678", "7001234567abc", "+1"])(
    "does not relabel or truncate %s into a local number", (input) => expect(nationalDigits(input)).toBeNull());
  it("keeps the fixed prefix when empty and formats partial input without trailing separators", () => {
    expect(formatNational("")).toBe("+7");
    expect(formatNational("70123")).toBe("+7 (701) 23");
  });
});
