/**
 * Одноразовое перепроецирование опубликованного каталога (ADM-08, OPR-09; 06.12.2026). Карточка `catalog_visible.card`
 * хранит снимок названий справочников на момент проекции: после замены временных названий КПВЭД и ТН ВЭД
 * («<код> — наименование не загружено (временно)») на официальные старый текст остаётся в карточках до следующей
 * публикации профиля. Команда проходит все строки `catalog_visible` и пересобирает каждую тем же писателем, что
 * публикация и `catalog-backfill` (`rebuildVerifiedCatalogProjection`, режим `projection_only`): те же семь точных
 * проверенных ревизий и правила видимости, без обследований, уведомлений, новостей и аудита.
 *
 * - По одному профилю в транзакции, под блокировкой профиля и с ограниченным ожиданием (`boundLockWaits`).
 * - Идемпотентно: строка, у которой после пересборки ничего не изменилось (кроме `refreshed_at`), откатывается —
 *   повторный запуск ничего не пишет.
 * - Видимость не меняется: если по действующим правилам профиль больше не соответствует публикации, пересборка
 *   откатывается и строка остаётся как была (считается отдельно; такие профили разбирает штатная публикация).
 * - Вывод — только счётчики и коды SQLSTATE отказов, без БИН, названий и текста ошибок.
 *
 * Запуск в контейнере `api` (DATABASE_URL роли приложения) или `migrate` (владелец):
 * `node dist/database/catalog-reproject.js`. Код выхода 1 — если были отказы; повторный запуск безопасен.
 */
import 'reflect-metadata';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { catalogV2Available } from '../modules/catalog/catalog-company-projector.js';
import { rebuildVerifiedCatalogProjection } from '../modules/due-diligence/catalog-projection.js';
import type { Database } from './database.module.js';
import { boundLockWaits } from './lock-waits.js';
import { databaseErrorSummary } from './pg-errors.js';
import * as schema from './schema/index.js';

const PAGE_SIZE = 64;

export type CatalogReprojectSummary = {
  /** Строки `catalog_visible` на момент обхода. */
  checked: number;
  /** Карточка или поля строки изменились и записаны. */
  updated: number;
  /** Пересборка дала то же самое: откат, ничего не записано. */
  unchanged: number;
  /** По действующим правилам профиль больше не соответствует публикации: откат, строка оставлена как была. */
  notCurrent: number;
  /** Строку убрал из каталога другой писатель между выборкой и обработкой. */
  gone: number;
  failed: number;
  /** Число отказов по SQLSTATE (`other` — не ошибка базы). */
  failures: Record<string, number>;
};

class RollBack extends Error {
  constructor(readonly outcome: 'unchanged' | 'notCurrent') {
    super(outcome);
  }
}

/** Всё, что пишет пересборка для профиля, кроме времени записи: строка каталога, карта разделов, фасеты, Tier 3. */
async function projectionState(tx: Database, profileId: string): Promise<string | null> {
  const row = (await tx.execute<{ state: string }>(sql`
    select jsonb_build_array(to_jsonb(c)-'refreshed_at',
      (select coalesce(jsonb_agg(to_jsonb(s) order by to_jsonb(s)::text),'[]'::jsonb) from catalog_projection_section s where s.profile_id=c.profile_id),
      (select coalesce(jsonb_agg(to_jsonb(f) order by to_jsonb(f)::text),'[]'::jsonb) from catalog_profile_facet f where f.profile_id=c.profile_id),
      (select coalesce(jsonb_agg(t.product_line_identity_id order by t.product_line_identity_id),'[]'::jsonb) from catalog_tier3_product t where t.profile_id=c.profile_id)
    )::text as state
    from catalog_visible c where c.profile_id=${profileId}`)).rows[0];
  return row?.state ?? null;
}

export async function reprojectVisibleCatalog(pool: pg.Pool): Promise<CatalogReprojectSummary> {
  const db = drizzle(pool, { schema, casing: 'snake_case' });
  const result: CatalogReprojectSummary = { checked: 0, updated: 0, unchanged: 0, notCurrent: 0, gone: 0, failed: 0, failures: {} };
  if (!(await catalogV2Available(db))) return result;
  let after: string | null = null;
  for (;;) {
    const ids: { profileId: string }[] = (await db.execute<{ profileId: string }>(sql`
      select profile_id as "profileId" from catalog_visible
      where ${after}::uuid is null or profile_id>${after}::uuid
      order by profile_id limit ${PAGE_SIZE}`)).rows;
    if (!ids.length) return result;
    for (const { profileId } of ids) {
      result.checked++;
      try {
        const outcome = await db.transaction(async (tx) => {
          await boundLockWaits(tx);
          const profile = (await tx.execute<{ organizationId: string }>(sql`
            select organization_id as "organizationId" from manufacturer_profile
            where id=${profileId} for no key update`)).rows[0];
          const before = profile ? await projectionState(tx, profileId) : null;
          if (!profile || before === null) return 'gone' as const;
          const visible = await rebuildVerifiedCatalogProjection(tx, { profileId, organizationId: profile.organizationId },
            undefined, 'projection_only');
          if (!visible) throw new RollBack('notCurrent');
          if ((await projectionState(tx, profileId)) === before) throw new RollBack('unchanged');
          return 'updated' as const;
        });
        result[outcome]++;
      } catch (error) {
        if (error instanceof RollBack) {
          result[error.outcome]++;
          continue;
        }
        result.failed++;
        const code = databaseErrorSummary(error)?.sqlState ?? 'other';
        result.failures[code] = (result.failures[code] ?? 0) + 1;
      }
    }
    after = ids.at(-1)!.profileId;
  }
}

export function catalogReprojectReport(r: CatalogReprojectSummary): string {
  const codes = Object.entries(r.failures).sort(([a], [b]) => a.localeCompare(b)).map(([code, n]) => `${code}: ${n}`).join(', ');
  return `Каталог: проверено ${r.checked}, обновлено ${r.updated}, без изменений ${r.unchanged}, ` +
    `не соответствуют публикации (оставлены как были) ${r.notCurrent}, уже скрыты ${r.gone}, отказов ${r.failed}` +
    (codes ? ` (${codes})` : '');
}

async function main(): Promise<void> {
  if (process.argv.length > 2) throw new Error('Usage: catalog-reproject');
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL не задан');
  const pool = new pg.Pool({ connectionString: url, max: 1, application_name: 'imbc-catalog-reproject' });
  try {
    const summary = await reprojectVisibleCatalog(pool);
    console.log(catalogReprojectReport(summary));
    if (summary.failed) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

// Older supported runtimes have no import.meta.main; real paths also honor --preserve-symlinks-main.
const isCliEntry = (path: string | undefined) => {
  try {
    return Boolean(path) && realpathSync(path!) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};
if (isCliEntry(process.argv[1]))
  main().catch((error: unknown) => {
    // A database error is reported by its SQLSTATE only: its text may carry row values.
    const state = databaseErrorSummary(error)?.sqlState;
    console.error(state ? `Каталог не перепроецирован (SQLSTATE ${state})`
      : error instanceof Error ? error.message : 'Каталог не перепроецирован');
    process.exitCode = 1;
  });
