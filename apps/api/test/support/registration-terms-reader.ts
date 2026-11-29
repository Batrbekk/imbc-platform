import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

/** Two reads for a current, published localized NDA. Unexpected SQL fails the HTTP test. */
export function registrationTermsReader(version: number) {
  const id = '11620000-0000-4000-8000-000000000001';
  const texts: Record<string, string> = { ru: 'NDA (тест)', kk: 'NDA (сынақ)', en: 'NDA (test)' };
  const dialect = new PgDialect();
  return {
    select: () => ({ from: () => ({ where: async () => [{ id, version, body: 'Legacy NDA' }] }) }),
    execute: async (query: SQL) => {
      const { sql, params } = dialect.sqlToQuery(query);
      if (sql === "select to_regclass('public.portal_nda_document') is not null as ok") return { rows: [{ ok: true }] };
      if (sql.includes('from portal_nda_document where nda_version_id=') && params[1] === id && Object.hasOwn(texts, String(params[0]))) {
        return { rows: [{ body: texts[String(params[0])] }] };
      }
      throw new Error('Unexpected registration terms query');
    },
  };
}
