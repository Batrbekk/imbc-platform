import { setTimeout as delay } from 'node:timers/promises';
import type pg from 'pg';

// NFR-06: pg-pool can resolve end() before the physical clients finish closing.
const closing = new WeakMap<pg.Pool, Map<pg.PoolClient, Promise<void>>>();
export function trackNativePool(pool: pg.Pool): pg.Pool {
  const clients = new Map<pg.PoolClient, Promise<void>>();
  closing.set(pool, clients);
  pool.on('connect', (client) => clients.set(client, new Promise((resolve) => client.once('end', resolve))));
  pool.on('remove', (client) => clients.delete(client));
  return pool;
}
export async function closeNativePool(pool: pg.Pool) {
  const clients = closing.get(pool);
  if (!clients) throw new Error('Untracked native pool');
  await pool.end();
  if (!clients.size) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.all([...clients.values()]),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Native pool did not disconnect')), 5000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const knownNames = new Set([
  'native-cohort-verification',
  'diligence-owner',
  'diligence-app',
  'diligence-legacy',
  'pgboss',
  'native-drain-fixture',
]);
// LPS-09 / NFR-06: retain the original refusal predicate. Only retry observation; never kill or ignore a peer.
export async function waitForExclusiveReset(pool: pg.Pool, timeoutMs = 2500) {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const { rows } = await pool.query<{ name: string; kind: string; count: number }>(`
      select application_name as name, backend_type as kind, count(*)::int as count from pg_stat_activity
      where datname=current_database() and pid<>pg_backend_pid() and application_name<>'psql'
      group by application_name, backend_type
    `);
    if (!rows.length) return;
    const left = deadline - performance.now();
    if (left <= 0) {
      const peers = rows
        .map(
          ({ name, kind, count }) =>
            `${count}×${knownNames.has(name) ? name : kind === 'autovacuum worker' ? 'autovacuum' : 'unidentified'}`,
        )
        .sort();
      throw new Error('LPS7 refuses reset while another pool is connected: ' + peers.join(', '));
    }
    await delay(Math.min(40, left));
  }
}
