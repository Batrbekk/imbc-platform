import { sql, type SQL } from 'drizzle-orm';
import type { Database } from '../database/database.module.js';

/**
 * ADM-03, DBML 28.11: условие «организация не удалена» для столбца `column` (uuid организации). Таблица удалений
 * появляется миграцией 0106; на схеме без неё (нативные тесты прежних этапов) удалённых организаций нет.
 */
export async function liveOrganization(tx: Database, column: SQL): Promise<SQL> {
  const present = (await tx.execute<{ present: boolean }>(
    sql`select to_regclass('public.admin_organization_deletion') is not null as present`,
  )).rows[0]?.present;
  return present ? sql`not exists (select 1 from admin_organization_deletion d where d.organization_id = ${column})` : sql`true`;
}
