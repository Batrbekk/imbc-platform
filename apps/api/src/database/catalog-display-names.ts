import type pg from 'pg';
import { catalogCompanyNames } from '../modules/catalog/catalog-company-name.js';

type Row = {
  profile_id: string; bin: string; organization: string; legal_name: string | null; alternate: string | null;
  legal_form_source: string | null; name_ru: string; name_en: string; name_normalized: string; legal_form: string | null;
  refreshed_at: string;
};

/**
 * Delta v1.4 (MAN-06, OPR-06): published catalogue rows get the short display name and the short legal form from the
 * verified legal name and ОПФ already stored in their card. Only the four name columns change; nothing is re-published,
 * no survey, notice, tier or audit state moves. Idempotent: an unchanged row is not written. A row rewritten meanwhile
 * by the application (`refreshed_at` moved) is left to that writer, which uses the same parser.
 */
export async function refreshCatalogDisplayNames(pool: pg.Pool): Promise<{ checked: number; updated: number; failed: number }> {
  const client = await pool.connect();
  try {
    const installed = (await client.query<{ installed: boolean }>(`
      select exists(select from information_schema.columns where table_schema='public' and table_name='catalog_visible'
        and column_name='legal_form') as installed`)).rows[0]?.installed;
    if (!installed) return { checked: 0, updated: 0, failed: 0 };
    const { rows } = await client.query<Row>(`
      select c.profile_id,c.bin,o.name as organization,
        coalesce(c.card->>'legalName',c.card #>> '{verifiedSections,main_information,legalInformation,legalName}') as legal_name,
        coalesce(c.card->>'suppliedNameEn',c.card #>> '{verifiedSections,main_information,legalInformation,alternativeName}') as alternate,
        c.card #>> '{verifiedSections,main_information,legalInformation,legalForm}' as legal_form_source,
        c.name_ru,c.name_en,c.name_normalized,c.legal_form,c.refreshed_at::text as refreshed_at
      from catalog_visible c join organizations o on o.id=c.organization_id order by c.profile_id`);
    let updated = 0, failed = 0;
    for (const row of rows) {
      const next = catalogCompanyNames(row.bin, row.organization, row.legal_name, row.alternate, row.legal_form_source);
      if (next.nameRu === row.name_ru && next.nameEn === row.name_en && next.nameNormalized === row.name_normalized
        && next.legalForm === row.legal_form) continue;
      try {
        // One statement per row (autocommit): the deferred projection guards check each row on its own, and a row that
        // is already incoherent keeps its previous names instead of failing the whole rollout.
        const result = await client.query(`
          update catalog_visible set name_ru=$2,name_en=$3,name_normalized=$4,legal_form=$5
          where profile_id=$1 and refreshed_at=$6::timestamptz`,
          [row.profile_id, next.nameRu, next.nameEn, next.nameNormalized, next.legalForm, row.refreshed_at]);
        updated += result.rowCount ?? 0;
      } catch {
        failed++;
      }
    }
    return { checked: rows.length, updated, failed };
  } finally {
    client.release();
  }
}
