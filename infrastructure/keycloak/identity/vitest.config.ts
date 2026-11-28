import { defineConfig } from "vitest/config";

// Тесты страниц (npm test): без плагина Keycloakify из vite.config.ts — он нужен только сборке темы.
export default defineConfig({
  test: { environment: "jsdom", include: ["test/**/*.test.tsx"] },
});
