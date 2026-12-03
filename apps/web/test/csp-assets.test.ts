// P2-05 (QA 02.12.2026): the image's CSP (`font-src 'self'`, `script-src 'self'`) is kept; the bundle obeys it instead.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { jitlessZodCore } from "../csp-zod";
import { assetsInlineLimit } from "../asset-inline";

describe("CSP-compatible bundle (P2-05)", () => {
  it("never inlines a font as a data: URL", () => {
    expect(readFileSync(resolve(import.meta.dirname, "../vite.config.ts"), "utf8")).toContain("build: { assetsInlineLimit }");
    for (const font of ["/src/portal/fonts/font-10.woff2", "/x/Phosphor.woff", "/x/a.ttf"]) expect(assetsInlineLimit(font)).toBe(false);
    expect(assetsInlineLimit("/src/assets/logo.svg")).toBeUndefined();
  });
  it("parses schemas without eval: the shared zod config is jitless from zod's first line", () => {
    expect(readFileSync(resolve(import.meta.dirname, "../vite.config.ts"), "utf8")).toContain("plugins: [zodJitless(),");
    // The installed zod still has the default this build rewrites (the build fails otherwise).
    const core = readFileSync(resolve(import.meta.dirname, "../node_modules/zod/v4/core/core.js"), "utf8");
    expect(jitlessZodCore(core)).toContain("(_a.__zod_globalConfig = { jitless: true })");
    expect(() => jitlessZodCore("export const globalConfig = {};")).toThrow(/zod core changed/);
  });
});
