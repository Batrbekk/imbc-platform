// P2-05 (QA 02.12.2026): the image's CSP (`font-src 'self'`, `script-src 'self'`) is kept; the bundle obeys it instead.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { globalConfig } from "zod/v4/core";
import { assetsInlineLimit } from "../asset-inline";

describe("CSP-compatible bundle (P2-05)", () => {
  it("never inlines a font as a data: URL", () => {
    expect(readFileSync(resolve(import.meta.dirname, "../vite.config.ts"), "utf8")).toContain("build: { assetsInlineLimit }");
    for (const font of ["/src/portal/fonts/font-10.woff2", "/x/Phosphor.woff", "/x/a.ttf"]) expect(assetsInlineLimit(font)).toBe(false);
    expect(assetsInlineLimit("/src/assets/logo.svg")).toBeUndefined();
  });
  it("parses schemas without eval: zod is jitless before the application starts", async () => {
    const main = readFileSync(resolve(import.meta.dirname, "../src/main.tsx"), "utf8");
    expect(main.match(/^import .+$/m)?.[0]).toBe('import "./lib/zod-config";');
    await import("@/lib/zod-config");
    expect(globalConfig.jitless).toBe(true);
  });
});
