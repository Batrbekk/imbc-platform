/**
 * Применение миграций (`migrate.ts`): отдельный модуль, чтобы тест вызывал тот же код, что и выкат.
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type pg from 'pg';
import { applyReleasePolicyRules } from './policy-data.js';

/**
 * Предел ожидания блокировки в сеансе мигратора (NFR-06). Миграции drizzle идут одной транзакцией, и внешние
 * ключи (в 0009 — на `user_accounts` и `organizations`) берут блокировку SHARE ROW EXCLUSIVE, несовместимую с
 * записью, до фиксации всей пачки. Без предела `migrate` ждёт открытую транзакцию записи прежних `api` и `worker`
 * сколько угодно, а встав в очередь блокировки, задерживает и все новые записи в эти таблицы — выкат зависает
 * вместе со входом. С пределом худший случай — безопасный отказ выката: `migrate` падает с 55P03
 * (`lock_not_available`), пачка откатывается, прежние `api` и `worker` работают на прежней схеме, повтор
 * `migrate` безопасен.
 */
export const MIGRATION_LOCK_TIMEOUT = '10s';

export type MigrationBound = { untilTag: string };

/** A prefix uses the exact original SQL bytes and Drizzle hash/journal runner, never a second migration engine. */
function boundedFolder(folder: string, bound: MigrationBound | undefined): { folder: string; cleanup: () => void; until: number | null } {
  if (!bound) return { folder, cleanup: () => undefined, until: null };
  if (!/^[0-9]{4}_[a-z0-9_]+$/.test(bound.untilTag)) throw new Error('Invalid migration bound');
  const journal = JSON.parse(readFileSync(join(folder, 'meta/_journal.json'), 'utf8')) as {
    entries: { tag: string; when: number }[];
  };
  const index = journal.entries.findIndex(entry => entry.tag === bound.untilTag);
  if (index < 0) throw new Error('Unknown migration bound');
  const entries = journal.entries.slice(0, index + 1), copy = mkdtempSync(join(tmpdir(), 'imbc-bounded-migrations-'));
  try {
    mkdirSync(join(copy, 'meta'));
    for (const entry of entries) copyFileSync(join(folder, entry.tag + '.sql'), join(copy, entry.tag + '.sql'));
    writeFileSync(join(copy, 'meta/_journal.json'), JSON.stringify({ ...journal, entries }));
  } catch (error) { rmSync(copy, { recursive: true, force: true }); throw error; }
  return { folder: copy, cleanup: () => rmSync(copy, { recursive: true, force: true }), until: entries.at(-1)!.when };
}

/**
 * Расширения и миграции из `migrationsFolder` на одном соединении пула с `lock_timeout` этого сеанса. Параметр
 * сеанса действует только на своё соединение, а запрос через пул может уйти на другое, поэтому drizzle получает
 * этого же клиента: у клиента (не пула) drizzle и транзакцию миграций ведёт на нём. Соединение с изменённым
 * параметром в пул не возвращается — права и загрузка справочников идут на новом, с умолчанием базы.
 */
export async function applyMigrations(
  pool: pg.Pool,
  migrationsFolder: string,
  lockTimeout: string = MIGRATION_LOCK_TIMEOUT,
  bound?: MigrationBound,
  appRole?: string,
): Promise<void> {
  const selected = boundedFolder(migrationsFolder, bound);
  let client: pg.PoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query("select set_config('lock_timeout', $1, false)", [lockTimeout]);
    if (appRole) await client.query("select set_config('imbc.release_app_role', $1, false)", [appRole]);
    // Расширения создаются до миграций: pg_trgm нужен индексам каталога.
    await client.query('CREATE EXTENSION IF NOT EXISTS pg_trgm');
    if (selected.until !== null) {
      const exists = await client.query<{ present: boolean }>("select to_regclass('drizzle.__drizzle_migrations') is not null as present");
      if (exists.rows[0]?.present) {
        const applied = await client.query<{ latest: string | null }>('select max(created_at)::text as latest from drizzle.__drizzle_migrations');
        if (applied.rows[0]?.latest !== null && Number(applied.rows[0]?.latest) > selected.until)
          throw new Error('Database already exceeds requested migration bound');
      }
    }
    await migrate(drizzle(client), { migrationsFolder: selected.folder });
    await applyReleasePolicyRules(client);
    // Reinstall guards against the complete FK graph after every future expand migration as well (DATA-05/06).
    const guards = await client.query<{ exists: boolean }>(
      "SELECT to_regprocedure('install_file_binding_guards()') IS NOT NULL AS exists",
    );
    if (guards.rows[0]?.exists) await client.query('SELECT install_file_binding_guards()');
  } finally {
    client?.release(true);
    selected.cleanup();
  }
}
