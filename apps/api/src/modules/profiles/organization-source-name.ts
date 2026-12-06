import type pg from 'pg';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AuditService } from '../../common/audit.service.js';
import type { Database } from '../../database/database.module.js';
import * as schema from '../../database/schema/index.js';

/**
 * NFR-06: the table arrives with migration 0130. A database still on an earlier migration (the previous release during
 * expand, the schema-pinned native cohorts) has no application row to read or write, so the callers skip it.
 */
const INSTALLED = "select to_regclass('public.manufacturer_registration') is not null as installed";

export async function manufacturerRegistrationInstalled(tx: Database): Promise<boolean> {
  return (await tx.execute<{ installed: boolean }>(sql.raw(INSTALLED))).rows[0]?.installed === true;
}

export type OrganizationNameSource = 'e_ondiris' | 'adata';

interface Candidate {
  currentName: string;
  currentSource: 'registration' | 'adata';
  source: OrganizationNameSource;
  name: string;
}

/**
 * The legal name a source returned for the organisation's BIN (MAN-06, MAN-08, MAN-09): e-Ondiris when its current
 * records carry exactly one name, otherwise the newest normalized Adata Main snapshot (`legal.legalName`: `name_ru`,
 * then `name_kz`, with the returned BIN verified; never the raw attempt body, GEN-11). Only organisations with a
 * temporary registration name or an Adata name are read, and only once the profile exists (MAN-03, IMBC-07).
 */
const CANDIDATE = `
  select o.name as "currentName",reg.name_source as "currentSource",src.source,src.name
  from organizations o
  join manufacturer_registration reg on reg.organization_id=o.id
  cross join lateral (
    select * from (
      select 'e_ondiris'::text as source,min(btrim(r.legal_name)) as name
      from e_ondiris_record r
      where r.bin=o.bin and r.is_current and btrim(coalesce(r.legal_name,''))<>''
      having count(distinct btrim(r.legal_name))=1
      union all
      select 'adata'::text,n.name from (
        select btrim(m.legal->>'legalName') as name from adata_main_snapshot m
        where m.organization_id=o.id and m.bin=o.bin and btrim(coalesce(m.legal->>'legalName',''))<>''
        order by m.observed_at desc,m.id limit 1
      ) n
    ) s order by case s.source when 'e_ondiris' then 0 else 1 end limit 1
  ) src
  where o.id=$1 and o.type='manufacturer' and reg.name_source in ('registration','adata')
    and exists(select 1 from manufacturer_profile p where p.organization_id=o.id)`;

/**
 * MAN-01 (owner's ruling 06.12.2026), MAN-06: a self-registered manufacturer starts with a temporary organisation
 * name (its login email, or the name an old form build sent; `manufacturer_registration.name_source='registration'`).
 * The first legal name from a source replaces it, so the admin register, SME tasks, emails and audit — every reader
 * of `organizations.name` — show the real name. e-Ondiris wins over Adata: an Adata name gives way to a later
 * e-Ondiris name, never the reverse. A name without a `manufacturer_registration` row (migration, import, staff
 * organisations) is never touched. The manufacturer cannot edit the organisation name, so no saved value of theirs
 * is replaced.
 *
 * Runs on its own connection after the source transaction committed: any statement on `organizations` takes the
 * major-operator serialisation lock (0037), so it must not wait inside a transaction holding profile or source locks.
 * The UPDATEs repeat the read conditions, so a concurrent run or another change is never overwritten. Returns the new
 * name, or null when nothing changed.
 */
export async function syncOrganizationSourceName(
  pool: pg.Pool,
  audit: AuditService,
  organizationId: string,
): Promise<{ name: string; source: OrganizationNameSource } | null> {
  if ((await pool.query<{ installed: boolean }>(INSTALLED)).rows[0]?.installed !== true) return null;
  const { rows } = await pool.query<Candidate>(CANDIDATE, [organizationId]);
  const candidate = rows[0];
  if (!candidate) return null;
  const replaces =
    candidate.currentSource === 'registration' || (candidate.currentSource === 'adata' && candidate.source === 'e_ondiris');
  if (!replaces) return null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // The registration row first: it serialises concurrent runs for this organisation before `organizations` is
    // touched. Both statements repeat the read conditions, so a concurrent change is never overwritten.
    const { rows: updated } = await client.query<{ id: string }>(
      `update manufacturer_registration set name_source=$2,updated_at=now()
       where organization_id=$1 and name_source=$3 and (name_source='registration' or (name_source='adata' and $2='e_ondiris'))
       returning organization_id as id`,
      [organizationId, candidate.source, candidate.currentSource],
    );
    if (updated.length) {
      const { rowCount } = await client.query(
        `update organizations set name=$2,updated_at=now() where id=$1 and type='manufacturer' and name=$3`,
        [organizationId, candidate.name, candidate.currentName],
      );
      if (rowCount !== 1) {
        await client.query('ROLLBACK');
        return null;
      }
      const tx = drizzle(client, { schema, casing: 'snake_case' }) as Database;
      await audit.record(
        {
          organizationId,
          action: 'organization.updated',
          objectType: 'organization',
          objectId: organizationId,
          diff: { oldName: candidate.currentName, newName: candidate.name, nameSource: candidate.source },
        },
        tx,
      );
    }
    await client.query('COMMIT');
    return updated.length ? { name: candidate.name, source: candidate.source } : null;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
