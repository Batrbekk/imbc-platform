import { defineConfig } from 'vitest/config';
import base from './vitest.config.js';

export default defineConfig({
  ...base,
  test: { ...base.test, include: ['test/nfr07-seed-pilot.native.ts'], fileParallelism: false, testTimeout: 120_000 },
});
