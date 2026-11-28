// Изоляция стилей прототипа от Tailwind 4 (спека дизайна портала, 5.1; решение 14).
// I1: src/portal/tw4-exclusions.css сгенерирован из utilities.css и с ним синхронен.
// I2: плагин PostCSS переименовывает --tw-* в --ptw-* только в скопированных стилях прототипа.
// Собранный CSS проверяет scripts/portal-css-isolation.test.mjs (после сборки).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { isPrototypeStylesheet, portalCssIsolation } from "../portal-css-isolation.ts";

const web = process.cwd();
const generator = join(web, "..", "..", "scripts", "portal-tw4-exclusions.mjs");

describe("исключения Tailwind 4 для классов прототипа", () => {
  it("tw4-exclusions.css совпадает с выводом генератора по utilities.css", () => {
    const expected = execFileSync(process.execPath, [generator, "--stdout"], { encoding: "utf8" });
    const actual = readFileSync(join(web, "src", "portal", "tw4-exclusions.css"), "utf8");
    // Расхождение: node scripts/portal-tw4-exclusions.mjs перезаписывает файл.
    expect(actual).toBe(expected);
  });

  it("index.css импортирует исключения", () => {
    const index = readFileSync(join(web, "src", "index.css"), "utf8");
    expect(index).toMatch(/^@import "\.\/portal\/tw4-exclusions\.css";$/m);
  });
});

describe("переименование --tw-* в стилях прототипа", () => {
  const run = (file: string | undefined, prop: string, value: string) => {
    const decl = { prop, value, source: { input: { file } } };
    portalCssIsolation().Declaration(decl);
    return decl;
  };

  it("в src/portal/styles меняет и объявление, и var()", () => {
    const decl = run(join(web, "src", "portal", "styles", "utilities.css"), "--tw-translate-y", "var(--tw-a) var(--tw-b, 0)");
    expect(decl).toMatchObject({ prop: "--ptw-translate-y", value: "var(--ptw-a) var(--ptw-b, 0)" });
  });

  it("другие файлы не трогает", () => {
    for (const file of [join(web, "src", "index.css"), join(web, "src", "portal", "overrides.css"), undefined]) {
      expect(isPrototypeStylesheet(file)).toBe(false);
      expect(run(file, "--tw-ring-shadow", "var(--tw-ring-color)")).toMatchObject({
        prop: "--tw-ring-shadow",
        value: "var(--tw-ring-color)",
      });
    }
  });
});
