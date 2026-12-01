/**
 * Одноразовый запуск миграций (сервис `migrate` в docker-compose, Job в Kubernetes).
 * Схема меняется по правилу expand → migrate → contract (NFR-06): каждая миграция
 * совместима с предыдущей версией приложения. После миграций и выдачи прав загружаются списки
 * справочников из `reference-data/release`.
 */
import 'reflect-metadata';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { applyAppRoleGrants } from './app-role.js';
import { backfillCatalogProjection } from './catalog-backfill.js';
import { refreshCatalogDisplayNames } from './catalog-display-names.js';
import { applyMigrations } from './migrator.js';
import { loadReferenceDirectory, REFERENCE_DATA_DIR, referenceLoadSummary } from './reference-data.js';
import * as schema from './schema/index.js';
import { reconcileMigratedFilePublications } from '../modules/site-survey/file-publication-reconciliation.service.js';

const here = dirname(fileURLToPath(import.meta.url));
const migrationsFolder = process.env.MIGRATIONS_DIR ?? resolve(here, '../../drizzle');

const args = process.argv.slice(2);
if (args.length !== 0 && (args.length !== 2 || args[0] !== '--until' || !args[1]))
  throw new Error('Usage: migrate [--until exact_migration_tag]');
const bound = args.length === 2 ? { untilTag: args[1]! } : undefined;

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL не задан');
  const pool = new pg.Pool({ connectionString: url, max: 1, application_name: 'imbc-migrate' });
  try {
    // Расширения и миграции — на одном соединении с lock_timeout сеанса (MIGRATION_LOCK_TIMEOUT, migrator.ts):
    // чужая открытая транзакция записи даёт отказ выката, а не зависание.
    const appRole = process.env.DB_APP_ROLE;
    await applyMigrations(pool, migrationsFolder, undefined, bound, appRole);

    // Права роли приложения, одной транзакцией; журналы аудита и писем, принятия NDA — только добавление,
    // правила писем и справочники — только чтение (app-role.ts).
    if (appRole) await applyAppRoleGrants(pool, appRole);
    console.log('Миграции применены');

    // Списки, которые фиксирует спецификация (ADM-08, DATA-03): добавляется только недостающее — нового значения
    // нет в базе или ему не хватает перевода. У существующих значений названия, порядок, обязательность и вывод
    // из оборота не меняются; значение, которое администратор удалил (аудит dictionary.entry_deleted), не
    // возвращается (DATA-04). Временные значения прототипа сюда не входят — их грузит seed.
    const db = drizzle(pool, { schema, casing: 'snake_case' });
    for (const r of await loadReferenceDirectory(db, join(REFERENCE_DATA_DIR, 'release'), 'release'))
      console.log(`Справочники: ${referenceLoadSummary(r)}`);

    const exactPublicationInstalled = (await db.execute<{ installed: boolean }>(sql`
      select to_regclass('public.file_publication_refresh_pending') is not null as installed`)).rows[0]?.installed;
    if (!exactPublicationInstalled) return; // A bounded, partially staged migration must not publish v2 rows.
    // Upgrade-time storage changes must publish catalogue, survey and NOT11 together before the
    // remaining v1 catalogue rows can be backfilled without advancing business state.
    const recovered = await reconcileMigratedFilePublications(db);
    if (recovered.checked)
      console.log(`Публикация файлов: обработано ${recovered.checked}, отменено устаревших уведомлений ${recovered.obsolete}`);
    const catalog = await backfillCatalogProjection(pool);
    if (catalog.migrated || catalog.noLongerVisible)
      console.log(`Каталог: пересобрано ${catalog.migrated}, больше не соответствуют публикации ${catalog.noLongerVisible}`);
    // Delta v1.4 (MAN-06, OPR-06): короткие названия и форма собственности у уже опубликованных строк, идемпотентно.
    const names = await refreshCatalogDisplayNames(pool);
    if (names.updated || names.failed)
      console.log(`Каталог: названия и форма собственности обновлены у ${names.updated} из ${names.checked}, не обновлено ${names.failed}`);
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
