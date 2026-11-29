import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { openTestPool } from './support/database.js';
import { closeNativePool, waitForExclusiveReset } from './support/native-peer-drain.js';

// LPS-09 / NFR-06: the real disposable database must be exclusive before any reset is allowed.
describe.skipIf(!process.env.TEST_DATABASE_URL)('exclusive native reset', () => {
  let observer: pg.Pool;
  beforeAll(() => {
    observer = openTestPool();
  });
  afterAll(async () => {
    if (observer) await closeNativePool(observer);
  });
  it('allows handoff when a real peer finishes closing within the deadline', async () => {
    const peer = openTestPool('native-drain-fixture');
    await peer.query('select 1');
    const closing = new Promise<void>((resolve, reject) => {
      setTimeout(() => {
        closeNativePool(peer).then(resolve, reject);
      }, 100);
    });
    try {
      await waitForExclusiveReset(observer);
    } finally {
      await closing;
    }
  });
  it('refuses reset while a peer remains, and does not emit arbitrary session names', async () => {
    const peer = openTestPool('PRIVATE_TEST_CONNECTION_TAG');
    try {
      await peer.query('select 1');
      await expect(waitForExclusiveReset(observer, 150)).rejects.toThrow(
        /^LPS7 refuses reset while another pool is connected: .*unidentified/,
      );
      expect((await peer.query('select 1 as alive')).rows[0].alive).toBe(1);
    } finally {
      await closeNativePool(peer);
    }
  });
});
