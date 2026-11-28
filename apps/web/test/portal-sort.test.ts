import { describe, expect, it } from "vitest";

import { compareLabels } from "@/i18n/format";
import { sortedOptions } from "@/portal/ui/filter-state";

const labels = (list: string[], locale: string) =>
  sortedOptions(
    list.map((label) => ({ label })),
    locale,
  ).map((o) => o.label);

describe("sortedOptions: общий сборщик (F.sortedOptions)", () => {
  it("en: регистр не важен, числа как числа", () => {
    expect(labels(["item 10", "Item 2", "alpha", "Beta"], "en")).toEqual(["alpha", "Beta", "Item 2", "item 10"]);
  });
  it("ru: «ё» не отделяется от «е» на уровне базовой буквы, регистр не важен", () => {
    expect(labels(["Яблоко", "елка", "ёлка", "Арбуз", "арбуз 2"], "ru")).toEqual([
      "Арбуз",
      "арбуз 2",
      "елка",
      "ёлка",
      "Яблоко",
    ]);
  });
  it("kk: порядок задаёт тот же сборщик, что и Intl.Collator('kk', …) прототипа (без своего алфавита)", () => {
    const input = ["Ү", "А", "Ә", "Һ", "І", "Қ", "Ң", "Ө", "Ұ", "Ғ", "Б", "Я"];
    const expected = [...input].sort(new Intl.Collator("kk", { numeric: true, sensitivity: "base" }).compare);
    expect(labels(input, "kk")).toEqual(expected);
  });
  it("сборщик для языка кэшируется", () => {
    expect(compareLabels("ru")).toBe(compareLabels("ru"));
    expect(compareLabels("ru")).not.toBe(compareLabels("en"));
  });
});
