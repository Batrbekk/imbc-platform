// Стили, шрифты и иконки утверждённого дизайна лежат в src/portal побайтно как в прототипе:
// SHA-256 каждого файла сверяется с SOURCE.json, порядок @import и порядок импорта в main.tsx зафиксирован.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, type Dirent } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const portal = join(process.cwd(), "src", "portal");
const read = (p: string) => readFileSync(join(portal, p));

const IMPORT_ORDER = [
  "fonts/fonts.css",
  "fonts/phosphor-regular.css",
  "styles/utilities.css",
  "styles/tokens.css",
  "styles/components.css",
  "styles/mobile.css",
  "styles/mobile-dashboard.css",
  "styles/mobile-cards.css",
  "styles/manufacturer-development.css",
  "styles/forecast.css",
  "styles/manufacturer-profile.css",
  "styles/auth.css",
  "styles/admin.css",
  "styles/sme.css",
  "styles/sme-field-review.css",
  "styles/admin-access.css",
  "styles/admin-publications.css",
  "styles/editorial.css",
  "overrides.css",
  // Экраны входа IMBC (редизайн 03.12.2026): свой файл, побайтная копия — в теме Keycloak.
  "auth-layout.css",
];

describe("стили утверждённого дизайна", () => {
  const source = JSON.parse(read("SOURCE.json").toString("utf8")) as Record<string, string>;

  it("скопированные файлы совпадают с SOURCE.json по SHA-256", () => {
    const paths = Object.keys(source);
    for (const path of paths) {
      expect(existsSync(join(portal, path)), path).toBe(true);
      const sha = createHash("sha256").update(read(path)).digest("hex");
      expect(sha, path).toBe(source[path]);
    }
  });

  it("состав файлов на диске совпадает с SOURCE.json", () => {
    // tw4-exclusions.css не копия, а файл, сгенерированный scripts/portal-tw4-exclusions.mjs.
    // auth-layout.css — рамка экранов входа IMBC, написана здесь (копию в теме сверяет scripts/identity-theme-styles.test.mjs).
    const authored = new Set(["portal.css", "overrides.css", "auth-layout.css", "tw4-exclusions.css", "SOURCE.json"]);
    const onDisk = (readdirSync(portal, { recursive: true, withFileTypes: true }) as Dirent[])
      .filter((e) => e.isFile())
      .map((e) => relative(portal, join(e.parentPath, e.name)).split(sep).join("/"))
      // Код оболочки и компонентов портала (src/portal/shell, src/portal/ui, src/portal/auth) написан здесь, а не скопирован;
      // любой другой файл вне SOURCE.json, в том числе код в папках стилей, шрифтов и assets, — ошибка.
      .filter((p) => !authored.has(p) && !/^(shell|ui|auth)\/[^/]+\.tsx?$/.test(p))
      .sort();
    expect(onDisk).toEqual(Object.keys(source).sort());
  });

  it("portal.css состоит только из @import в заданном порядке", () => {
    const css = read("portal.css").toString("utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const statements = css.split(";").map((s) => s.trim()).filter(Boolean);
    const imports = statements.map((s) => {
      const m = /^@import\s+(?:url\()?["']\.\/([^"']+)["']\)?$/.exec(s);
      expect(m, s).not.toBeNull();
      return m![1];
    });
    expect(imports).toEqual(IMPORT_ORDER);
  });

  it("main.tsx импортирует portal.css сразу после index.css", () => {
    const main = readFileSync(join(process.cwd(), "src", "main.tsx"), "utf8");
    const index = main.indexOf('import "./index.css"');
    const portalIdx = main.indexOf('import "./portal/portal.css"');
    expect(index).toBeGreaterThanOrEqual(0);
    expect(portalIdx).toBeGreaterThan(index);
    expect(main.slice(index, portalIdx).match(/^import /gm)?.length).toBe(1);
  });
});
