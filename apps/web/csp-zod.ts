import type { Plugin } from "vite";

const CORE = /[\\/]zod[\\/]v4[\\/]core[\\/]core\.js$/;
const DEFAULT = "(_a.__zod_globalConfig = {})";
const JITLESS = "(_a.__zod_globalConfig = { jitless: true })";

/** zod's own default of the shared config object, with `jitless` (see `zodJitless`). */
export function jitlessZodCore(code: string): string {
  if (!code.includes(DEFAULT)) throw new Error("zod core changed: the jitless default of csp-zod.ts no longer applies");
  return code.replace(DEFAULT, JITLESS);
}

/**
 * P2-05 (QA 02.12.2026): the page runs under `script-src 'self'` (infrastructure/nginx/web.conf), which forbids eval.
 * Zod probes its JIT with `Function("")` on the first object parse, and some schemas are parsed while the bundle's
 * chunks are still evaluating — before any application code could call `z.config`. The probe was blocked and reported
 * as a CSP violation from `session-*.js`. The shared config object zod creates is therefore `jitless` from the start:
 * schemas are parsed without generated code and the probe is skipped.
 */
export function zodJitless(): Plugin {
  return {
    name: "imbc:zod-jitless",
    enforce: "pre",
    transform(code, id) {
      return CORE.test(id.split("?")[0]!) ? { code: jitlessZodCore(code), map: null } : null;
    },
  };
}
