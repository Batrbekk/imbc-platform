import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import base from './vitest.config.js';

export default defineConfig({
  ...base,
  resolve: {
    ...base.resolve,
    alias: [{ find: /^@imbc\/contracts$/, replacement: fileURLToPath(new URL('../../packages/contracts/src/index.ts', import.meta.url)) }],
  },
  test: { ...base.test, include: ['test/nfr07-seed-pilot.native.ts'], fileParallelism: false, testTimeout: process.env.IMBC_NFR07_SEED_SCOPE === 'full' ? 60 * 60_000 : 120_000 },
});
