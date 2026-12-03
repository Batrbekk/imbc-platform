/// <reference types="vitest/config" />
import { fileURLToPath, URL } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

import { assetsInlineLimit } from "./asset-inline.ts";
import { zodJitless } from "./csp-zod.ts";
import { devProxy } from "./dev-proxy.ts";
import { portalCssIsolation } from "./portal-css-isolation.ts";

// Каталог пакета, а не process.cwd(): при запуске с --config из корня репозитория
// переменные прокси всё равно читаются из apps/web/.env.local.
const packageDir = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig(({ mode }) => ({
  // zodJitless: schemas are parsed without eval under `script-src 'self'` (P2-05, csp-zod.ts).
  plugins: [zodJitless(), react(), tailwindcss()],
  // Свойства --tw-* стилей прототипа переименовываются в --ptw-*, чтобы не сбрасывать Tailwind 4 (спека 5.1).
  css: {
    postcss: { plugins: [portalCssIsolation()] },
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    proxy: devProxy(loadEnv(mode, packageDir, "")),
  },
  // P2-05: fonts are never inlined as `data:` URLs (`font-src 'self'`), see asset-inline.ts.
  build: { assetsInlineLimit },
  test: {
    environment: "jsdom",
    setupFiles: ["test/setup.ts"],
    include: ["test/**/*.test.{ts,tsx}"],
  },
}));
