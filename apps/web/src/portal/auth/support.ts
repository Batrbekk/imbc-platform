/**
 * Адрес поддержки на экранах входа (строка «Проблемы со входом?» внизу рабочей зоны, NFR-15). Адрес временный:
 * IMBC даст настоящий. Меняется только здесь; тема Keycloak держит побайтную копию этого файла
 * (infrastructure/keycloak/identity/src/login/support.ts, отдельный контекст сборки Docker) — после правки
 * скопируйте его туда (cp -p), scripts/identity-theme-styles.test.mjs и apps/web/test/auth-frame-parity.test.ts
 * не дадут копиям разойтись.
 */
export const SUPPORT_EMAIL = "support@imbc.kz";
