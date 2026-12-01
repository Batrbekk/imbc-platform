import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import {
  catalogFilterSchema,
  catalogInternalCompanySchema,
  catalogObserverCompanySchema,
  catalogPublicCompanySchema,
  catalogPublicPageSchema,
  computeBinCheckDigit,
  internalCatalogPageSchema,
  type Role,
} from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import { refreshCatalogDisplayNames } from '../src/database/catalog-display-names.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { readCatalogCompanyBatch } from '../src/modules/catalog/catalog-company-batch.js';
import { CATALOG_EXPORT_COLUMNS } from '../src/modules/catalog/catalog-export.js';
import { readCatalogExportRows } from '../src/modules/catalog/catalog-export-facts.js';
import { CatalogService } from '../src/modules/catalog/catalog.service.js';
import { SmeJournalService } from '../src/modules/due-diligence/sme-journal.service.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

/**
 * Delta v1.4 (analyst, 01.12.2026; MAN-06, OPR-06, OPR-07): the displayed name is the Adata legal name without the
 * legal form and outer quotes, the short form is a separate field of the catalogue, the company page, the export and the
 * pull API; the full legal name stays in the legal information. Synthetic names only.
 */
const FULL = 'ТОВАРИЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ «СИНТЕТИКА СТРОЙ»';
const COMPANIES = [
  { register: 'ТОО «Синтетика Строй»', legal: FULL, form: 'Товарищество с ограниченной ответственностью', en: 'Sintetika Stroy LLP' },
  // An Adata ОПФ that is not in the mapping: no guess, the name stays as it is.
  { register: 'Частная компания Пример', legal: 'ЧАСТНАЯ КОМПАНИЯ ПРИМЕР LTD.', form: 'Частная компания', en: null },
] as const;

function bin(seed: number): string {
  for (let i = 0; i < 100; i++) {
    const head = `2512${String(seed * 100 + i).padStart(7, '0')}`;
    const digit = computeBinCheckDigit(head);
    if (digit !== null) return `${head}${digit}`;
  }
  throw new Error('no BIN');
}

async function catalogActor(pool: pg.Pool, role: 'operator' | 'observer'): Promise<AuthUser> {
  const organizationId = (await pool.query<{ id: string }>('insert into organizations(type,name) values($1,$2) returning id',
    [role, 'Legal form test ' + role])).rows[0]!.id;
  const email = `${role}@legal-form.local`;
  const id = (await pool.query<{ id: string }>(
    "insert into user_accounts(organization_id,role,state,email) values($1,$2,'active',$3) returning id",
    [organizationId, role, email])).rows[0]!.id;
  return { id, organizationId, organizationType: role, role, email, fullName: null, locale: 'ru' };
}

describe.skipIf(!process.env.TEST_DATABASE_URL)('short legal form in the catalogue (delta v1.4, MAN-06, OPR-06)', () => {
  vi.setConfig({ hookTimeout: 90_000, testTimeout: 30_000 });
  let pool: pg.Pool;
  let runtime: pg.Pool;
  let roleCreated = false;
  let catalog: CatalogService;
  let workflow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>;
  const ids: string[] = [];
  const actors = {} as Record<Role, AuthUser>;
  const dbRole = 'catalog_form_' + randomUUID().replaceAll('-', '');
  const filter = (fields: Record<string, unknown> = {}) => catalogFilterSchema.parse(fields);
  const search = async (fields: Record<string, unknown> = {}) =>
    catalogPublicPageSchema.parse(await catalog.search(filter(fields), 'visible', actors.operator));

  beforeAll(async () => {
    pool = openTestPool();
    await resetDatabase(pool);
    await migrateThrough(pool);
    workflow = await createVerifiedFixtureWorkflow(pool);
    actors.expert = workflow.expert;
    for (const role of ['operator', 'observer'] as const) actors[role] = await catalogActor(pool, role);
    for (const [i, c] of COMPANIES.entries()) {
      const org = (await pool.query<{ id: string }>("insert into organizations(type,name,bin) values('manufacturer',$1,$2) returning id",
        [c.register, bin(i + 1)])).rows[0]!.id;
      const profile = (await pool.query<{ id: string }>('insert into manufacturer_profile(organization_id) values($1) returning id', [org])).rows[0]!.id;
      const graph = await seedSubmissionProfile(pool, { profile, org });
      await pool.query('update main_information set legal_name=$1,legal_form_source_name=$2,name_en=$3 where id=$4',
        [c.legal, c.form, c.en, graph.rows.main_information!.id]);
      await workflow.verify(graph);
      await workflow.green(graph);
      ids.push(graph.profile);
    }
    const runtimeUrl = new URL(process.env.TEST_DATABASE_URL!);
    runtimeUrl.username = dbRole;
    runtimeUrl.password = randomUUID();
    await pool.query(`create role ${pg.escapeIdentifier(dbRole)} login password ${pg.escapeLiteral(runtimeUrl.password)}`);
    roleCreated = true;
    await applyAppRoleGrants(pool, dbRole);
    runtime = new pg.Pool({ connectionString: runtimeUrl.href, max: 3 });
    const db = drizzle(runtime, { schema, casing: 'snake_case' }) as Database;
    catalog = new CatalogService(db, { get: vi.fn().mockResolvedValue(null), set: vi.fn().mockResolvedValue('OK') } as never, new AuditService(db));
  });

  afterAll(async () => {
    await runtime?.end();
    await workflow?.close();
    if (roleCreated) await pool.query(`drop owned by ${pg.escapeIdentifier(dbRole)}; drop role ${pg.escapeIdentifier(dbRole)}`);
    await pool?.end();
  });

  it('the projection stores the short name and the short form; an unknown ОПФ leaves the form empty', async () => {
    const rows = (await pool.query('select profile_id,name_ru,name_en,legal_form from catalog_visible where profile_id=any($1::uuid[])', [ids])).rows;
    expect(rows.find((r) => r.profile_id === ids[0])).toMatchObject({ name_ru: 'СИНТЕТИКА СТРОЙ', name_en: 'Sintetika Stroy', legal_form: 'LLP' });
    expect(rows.find((r) => r.profile_id === ids[1])).toMatchObject({ name_ru: 'ЧАСТНАЯ КОМПАНИЯ ПРИМЕР LTD.', legal_form: null });
  });

  it('search rows carry the form, sort by the short name and are found by the short and by the full name (OPR-07)', async () => {
    const page = await search({ sort: 'name' });
    expect(page.items.map((i) => [i.nameRu, i.legalForm])).toEqual([['СИНТЕТИКА СТРОЙ', 'LLP'], ['ЧАСТНАЯ КОМПАНИЯ ПРИМЕР LTD.', null]]);
    for (const q of ['Синтетика Строй', 'ТОО Синтетика Строй', 'товарищество с ограниченной ответственностью синтетика', 'Sintetika Stroy LLP'])
      expect((await search({ q })).items.map((i) => i.profileId)).toEqual([ids[0]]);
  });

  it('company page: short name and form, the full legal name stays in the legal information', async () => {
    for (const role of ['operator', 'observer'] as const) {
      const raw = await catalog.company(ids[0]!, role, actors[role]);
      const page = role === 'observer' ? catalogObserverCompanySchema.parse(raw) : catalogPublicCompanySchema.parse(raw);
      expect(page).toMatchObject({ nameRu: 'СИНТЕТИКА СТРОЙ', legalForm: 'LLP', legalFormShort: 'ТОО', legalName: FULL });
      expect(page.verifiedSections.main_information.legalInformation).toMatchObject({ legalName: FULL, legalForm: COMPANIES[0].form });
    }
    expect(catalogPublicCompanySchema.parse(await catalog.company(ids[1]!, 'operator', actors.operator)))
      .toMatchObject({ legalForm: null, legalFormShort: null });
  });

  it('internal reading of IMBC staff: the same short name and form, from the current legal name', async () => {
    const page = internalCatalogPageSchema.parse(await catalog.search(filter({ sort: 'name' }), 'all', actors.expert));
    const mine = page.items.filter((i) => ids.includes(i.profileId));
    expect(mine.map((i) => [i.nameRu, i.legalForm])).toEqual([['СИНТЕТИКА СТРОЙ', 'LLP'], ['ЧАСТНАЯ КОМПАНИЯ ПРИМЕР LTD.', null]]);
    expect(catalogInternalCompanySchema.parse(await catalog.company(ids[0]!, 'expert', actors.expert)))
      .toMatchObject({ nameRu: 'СИНТЕТИКА СТРОЙ', legalForm: 'LLP' });
  });

  it('pull API serializer gives the optional legalFormShort; nameRu/nameEn are the short names', async () => {
    const db = drizzle(pool, { schema, casing: 'snake_case' }) as Database;
    const [first, second] = await db.transaction((tx) => readCatalogCompanyBatch(tx, ids, { focal: false, tier3: false }));
    expect(first).toMatchObject({ nameRu: 'СИНТЕТИКА СТРОЙ', nameEn: 'Sintetika Stroy', legalForm: 'LLP', legalFormShort: 'ТОО', legalName: FULL });
    expect(second).toMatchObject({ legalForm: null, legalFormShort: null });
  });

  it('DD journal picker: the current legal name without its form and the short form, found by either name', async () => {
    const db = drizzle(runtime, { schema, casing: 'snake_case' }) as Database;
    const journal = new SmeJournalService(runtime, new AuditService(db), workflow.boss);
    for (const q of ['синтетика', 'товарищество с ограниченной'])
      expect((await journal.companies(actors.expert, { q }, null)).items.find((i) => i.profileId === ids[0]))
        .toMatchObject({ name: 'СИНТЕТИКА СТРОЙ', legalForm: 'LLP' });
    expect((await journal.companies(actors.expert, { q: 'пример' }, null)).items.find((i) => i.profileId === ids[1]))
      .toMatchObject({ name: 'ЧАСТНАЯ КОМПАНИЯ ПРИМЕР LTD.', legalForm: null });
  });

  it('catalogue export: the legal_form column next to the legal name', async () => {
    const db = drizzle(pool, { schema, casing: 'snake_case' }) as Database;
    const { rows } = await db.transaction((tx) => readCatalogExportRows(tx, 'visible', sql`profile_id=${ids[0]}::uuid`, '2026-12-01', { focal: false, tier3: false }));
    expect(rows.length).toBeGreaterThan(0);
    const at = (column: (typeof CATALOG_EXPORT_COLUMNS)[number]) => CATALOG_EXPORT_COLUMNS.indexOf(column);
    expect(at('legal_form')).toBe(at('company_legal_name') + 1);
    expect(rows[0]![at('company_legal_name')]).toBe(FULL);
    expect(rows[0]![at('legal_form')]).toBe('ТОО');
  });

  it('migrator refresh fixes rows written by the previous application, once (NFR-06)', async () => {
    // The previous application wrote the full legal name and no form.
    await pool.query("update catalog_visible set name_ru=$2,name_en=$2,name_normalized='x',legal_form=null where profile_id=$1", [ids[0], FULL]);
    const first = await refreshCatalogDisplayNames(pool);
    expect(first).toMatchObject({ updated: 1, failed: 0 });
    expect(first.checked).toBeGreaterThanOrEqual(2);
    expect((await pool.query('select name_ru,legal_form from catalog_visible where profile_id=$1', [ids[0]])).rows[0])
      .toEqual({ name_ru: 'СИНТЕТИКА СТРОЙ', legal_form: 'LLP' });
    expect((await search({ q: 'Синтетика' })).items.map((i) => i.profileId)).toEqual([ids[0]]);
    expect(await refreshCatalogDisplayNames(pool)).toMatchObject({ updated: 0, failed: 0 });
  });
});
