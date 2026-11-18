import { describe, expect, it } from 'vitest';
import type pg from 'pg';
import { retryConfirmedDeadlock } from '../src/database/confirmed-deadlock-retry.js';
import { transactionWasRolledBack, withQueueTransaction } from '../src/database/transaction.js';

const failure = (code: string) => Object.assign(new Error('synthetic transaction failure'), { code });
function stand(failAt?: 'commit' | 'rollback', failWith = failure('40P01')) {
  const commands: string[] = [];
  const client = {
    async query(text: string | { text: string }) {
      const command = (typeof text === 'string' ? text : text.text).toLowerCase();
      commands.push(command);
      if (command === failAt) throw failWith;
      return { rows: [] };
    },
    release() {},
  };
  return { commands, pool: { connect: async () => client } as unknown as pg.Pool };
}

describe('one bounded retry requires a positively acknowledged callback rollback', () => {
  it('retries a confirmed deadlock once in a fresh transaction and commits only the second result', async () => {
    const s = stand(); let calls = 0;
    const value = await retryConfirmedDeadlock(() => withQueueTransaction(s.pool, async () => {
      if (++calls === 1) throw failure('40P01');
      return { receipt: 'committed once' };
    }));
    expect(value).toEqual({ receipt: 'committed once' });
    expect(calls).toBe(2);
    expect(s.commands).toEqual(['begin', 'rollback', 'begin', 'commit']);
  });
  it('returns the second deadlock unchanged and cannot loop', async () => {
    const s = stand(); const errors = [failure('40P01'), failure('40P01')]; let calls = 0;
    await expect(retryConfirmedDeadlock(() => withQueueTransaction(s.pool, async () => { throw errors[calls++]; }))).rejects.toBe(errors[1]);
    expect(calls).toBe(2); expect(s.commands).toEqual(['begin', 'rollback', 'begin', 'rollback']);
  });
  it('does not trust a SQLSTATE without rollback provenance', async () => {
    const error = failure('40P01'); let calls = 0;
    await expect(retryConfirmedDeadlock(async () => { calls++; throw error; })).rejects.toBe(error);
    expect(calls).toBe(1); expect(transactionWasRolledBack(error)).toBe(false);
  });
  for (const code of ['55P03', '40001']) it(`does not retry confirmed ${code}`, async () => {
    const s = stand(); const error = failure(code); let calls = 0;
    await expect(retryConfirmedDeadlock(() => withQueueTransaction(s.pool, async () => { calls++; throw error; }))).rejects.toBe(error);
    expect(calls).toBe(1); expect(transactionWasRolledBack(error)).toBe(true);
  });
  it('does not retry an uncertain COMMIT even if its error carries deadlock SQLSTATE', async () => {
    const error = failure('40P01'); const s = stand('commit', error); let calls = 0;
    const seen: unknown[] = [];
    const outcome = await retryConfirmedDeadlock(async () => {
      try { return await withQueueTransaction(s.pool, async () => { calls++; return 'potentially committed'; }); }
      catch (e) { seen.push(e); throw e; }
    }).catch((e) => e);
    expect(seen).toHaveLength(1); expect(outcome).toBe(seen[0]);
    expect(outcome).toMatchObject({ cause: error });
    expect(calls).toBe(1); expect(transactionWasRolledBack(outcome)).toBe(false);
  });
  it('does not retry when ROLLBACK itself failed', async () => {
    const error = failure('40P01'); const s = stand('rollback', error); let calls = 0;
    const seen: unknown[] = [];
    const outcome = await retryConfirmedDeadlock(async () => {
      try { return await withQueueTransaction(s.pool, async () => { calls++; throw failure('40P01'); }); }
      catch (e) { seen.push(e); throw e; }
    }).catch((e) => e);
    expect(seen).toHaveLength(1); expect(outcome).toBe(seen[0]);
    expect(outcome).toMatchObject({ cause: error });
    expect(calls).toBe(1); expect(transactionWasRolledBack(outcome)).toBe(false);
  });
  it('recognizes the unchanged Drizzle cause shape after a confirmed rollback', async () => {
    const s = stand(); let calls = 0;
    const value = await retryConfirmedDeadlock(() => withQueueTransaction(s.pool, async () => {
      if (++calls === 1) throw new Error('wrapper', { cause: failure('40P01') });
      return 'ok';
    }));
    expect(value).toBe('ok'); expect(calls).toBe(2);
  });
});
