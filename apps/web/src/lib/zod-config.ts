import { z } from "zod";

/**
 * P2-05 (QA 02.12.2026): the page runs under `script-src 'self'` (infrastructure/nginx/web.conf), which forbids eval.
 * Zod's JIT probe `Function("")` was blocked and reported as a CSP violation from the `session-*.js` chunk; the
 * schemas are parsed without generated code instead. Imported first by `main.tsx`, before any schema is used.
 */
z.config({ jitless: true });
