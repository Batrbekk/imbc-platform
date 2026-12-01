import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { catalogFilterSchema, SECTION_KINDS, type SectionKind } from '@imbc/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { CatalogService } from '../src/modules/catalog/catalog.service.js';
import { DiligenceService } from '../src/modules/due-diligence/diligence.service.js';
import { TEST_PUBLICATION_ACTIONS, TEST_PUBLICATION_NOTE } from '../src/modules/initial-import/test-publication.js';
import { writeTierSelection } from '../src/modules/profiles/profile-tier.service.js';
import { revisionContent } from '../src/modules/profiles/revision-copy.js';
import { testPublishImportedCli } from '../src/test-publish-imported-cli.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { nativeContext } from './support/native-cohort.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

// MIG-09/10, OPR-01, owner's decision 01.12.2026: the initial import's drafts are published on the stand for acceptance
// testing and reverted before the real launch. Synthetic data only; the command runs as the application role, as on the stand.
const databaseUrl = process.env.TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)(
  'test-publish-imported: тестовая публикация начального импорта (MIG-09/10, OPR-01)',
  () => {
    vi.setConfig({ testTimeout: 120000, hookTimeout: 240000 });
    type Graph = Awaited<ReturnType<typeof seedSubmissionProfile>>;
    type Staff = 'operator' | 'observer' | 'expert' | 'administrator';
    const actors = {} as Record<Staff, AuthUser>;
    const role = 'test_publish_' + randomUUID().replaceAll('-', '');
    const password = randomUUID();
    let pool: pg.Pool;
    let db: Database;
    let appUrl: string;
    let catalog: CatalogService;
    let workflow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>;
    /** Imported drafts: amber, red (also incomplete), amber later given a Tier by a person, and one a person edited. */
    let amber: Graph, red: Graph, tiered: Graph, edited: Graph;
    /** Imported, amber, with a site survey whose operator notice (NOT-11) waits for the company to become visible. */
    let surveyed: Graph;
    /** Not from the import: a registered producer's draft and a profile published the regular way. */
    let manual: Graph, regular: Graph;
    let othersBefore: unknown;

    const cli = (mode: string) => testPublishImportedCli([mode], { DATABASE_URL: appUrl });
    const filter = (q: Record<string, unknown> = {}) => catalogFilterSchema.parse(q);
    const ids = (page: { items: { profileId: string }[] }) => page.items.map((item) => item.profileId);

    async function staff(kind: Staff) {
      const type = kind === 'operator' || kind === 'observer' ? kind : 'imbc';
      let org = (await pool.query<{ id: string }>('select id from organizations where type=$1 limit 1', [type])).rows[0]
        ?.id;
      if (!org)
        org = (
          await pool.query<{ id: string }>('insert into organizations(type,name) values($1,$2) returning id', [
            type,
            'QA ' + kind,
          ])
        ).rows[0]!.id;
      const email = `${randomUUID()}@test-publish.local`;
      const {
        rows: [account],
      } = await pool.query<{ id: string }>(
        "insert into user_accounts(organization_id,role,state,email,full_name) values($1,$2,'active',$3,$4) returning id",
        [org, kind, email, 'QA ' + kind],
      );
      actors[kind] = {
        id: account!.id,
        organizationId: org,
        organizationType: type,
        role: kind,
        email,
        fullName: null,
        locale: 'en',
      } as AuthUser;
    }

    /** As initial-targets.ts leaves a profile: source migration, the batch link, revisions of origin migration, no author. */
    async function imported(
      batchId: string,
      result: 'amber' | 'red' | null,
      diligence: DiligenceService,
    ): Promise<Graph> {
      const g = await seedSubmissionProfile(pool);
      await pool.query(
        `update manufacturer_profile set source='migration',migrated=true,
        migration_flags=jsonb_build_object('sourceBatchId',$2::text,'sourceRows',jsonb_build_array(1),'issues','[]'::jsonb) where id=$1`,
        [g.profile, batchId],
      );
      await pool.query(
        `update section_revision r set origin='migration' from profile_section s where s.working_revision_id=r.id and s.profile_id=$1`,
        [g.profile],
      );
      if (result)
        await diligence.override({ actor: actors.expert }, g.profile, {
          result,
          comment: null,
          reportFileId: null,
          expectedUpdatedAt: null,
        });
      return g;
    }

    /** Row counts of every table, in every schema (including the job queue). */
    async function tableCounts(): Promise<Record<string, number>> {
      const { rows } = await pool.query<{
        name: string;
      }>(`select quote_ident(schemaname)||'.'||quote_ident(tablename) as name
      from pg_tables where schemaname not in ('pg_catalog','information_schema') order by 1`);
      const out: Record<string, number> = {};
      for (const { name } of rows)
        out[name] = Number((await pool.query(`select count(*) as n from ${name}`)).rows[0].n);
      return out;
    }
    const changedTables = (before: Record<string, number>, after: Record<string, number>) =>
      [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => before[k] !== after[k]).sort();
    /** Mail, notifications, news, outboxes and every queue table outside public. */
    const notifying = (name: string) =>
      !name.startsWith('public.') ||
      /notification|notice|news_item|outbox|mail|subscription_run|export_request|certificate_expiry|digest/.test(name);

    async function profileState(g: Graph) {
      const { rows } = await pool.query(
        `select (select to_jsonb(p) from manufacturer_profile p where p.id=$1) as profile,
        (select jsonb_agg(to_jsonb(s) order by s.kind) from profile_section s where s.profile_id=$1) as sections,
        (select to_jsonb(c) from catalog_visible c where c.profile_id=$1) as catalog,
        (select count(*)::int from section_revision r join profile_section s on s.id=r.profile_section_id where s.profile_id=$1) as revisions`,
        [g.profile],
      );
      return rows[0];
    }
    const status = async (g: Graph) =>
      (
        await pool.query<{ status: string; verifiedAt: Date | null; completeness: string }>(
          'select status,verified_at as "verifiedAt",completeness_percent::text as completeness from manufacturer_profile where id=$1',
          [g.profile],
        )
      ).rows[0]!;
    const inCatalog = async (g: Graph) =>
      (
        await pool.query(
          'select 1 from catalog_visible where profile_id=$1 and catalog_projection_current(profile_id)',
          [g.profile],
        )
      ).rows.length === 1;
    const newsCursor = async (g: Graph) =>
      (await pool.query('select 1 from portal_news_catalog_cursor where profile_id=$1', [g.profile])).rows.length === 1;
    const sections = async (g: Graph) =>
      (
        await pool.query<{ kind: SectionKind; working: string | null; verified: string | null }>(
          'select kind,working_revision_id as working,verified_revision_id as verified from profile_section where profile_id=$1 order by kind',
          [g.profile],
        )
      ).rows;
    /** Revision content without row identities: a copy has new ids, the same data. */
    async function content(g: Graph, revisions: Record<string, string>) {
      const strip = (row: Record<string, unknown>) =>
        JSON.stringify(
          Object.fromEntries(
            Object.entries(row).filter(
              ([k]) =>
                ![
                  'id',
                  'section_revision_id',
                  'main_information_id',
                  'personnel_id',
                  'product_line_id',
                  'production_id',
                  'equipment_item_id',
                ].includes(k),
            ),
          ),
        );
      const out: Record<string, Record<string, string[]>> = {};
      for (const kind of SECTION_KINDS) {
        const c = await revisionContent(db, kind, revisions[kind]!, g.org);
        out[kind] = Object.fromEntries(Object.entries(c).map(([table, rows]) => [table, rows.map(strip).sort()]));
      }
      return out;
    }
    const auditRows = async (action: string) =>
      (
        await pool.query<{ userId: string | null; objectId: string | null; diff: Record<string, unknown> }>(
          'select user_id as "userId",object_id as "objectId",diff from audit_entries where action=$1 order by at,id',
          [action],
        )
      ).rows;
    let publishedContent: Record<string, unknown>;

    beforeAll(async () => {
      pool = openTestPool();
      await resetDatabase(pool);
      await migrateThrough(pool);
      db = drizzle(pool, { schema, casing: 'snake_case' }) as unknown as Database;
      for (const kind of ['operator', 'observer', 'expert', 'administrator'] as const) await staff(kind);
      workflow = await createVerifiedFixtureWorkflow(pool);
      const diligence = new DiligenceService(pool, new AuditService(db));
      // The staged batch with its same-transaction audit, as the initial import writes it (0041 guard).
      const batchId = randomUUID();
      const client = await pool.connect();
      try {
        await client.query('begin');
        const {
          rows: [entry],
        } = await client.query<{ id: string }>(
          "insert into audit_entries(user_id,action,object_type,object_id,outcome) values($1,'migration.staged','initial_migration',$2,'ok') returning id",
          [actors.expert.id, batchId],
        );
        await client.query(
          `insert into import_batch(id,source_kind,source_filename,source_sha256,source_bytes,sheet_name,source_metadata,row_count,started_by,audit_entry_id)
         values($1,'manufacturer','synthetic.xlsx',$2,1,'Sheet1','{}'::jsonb,4,$3,$4)`,
          [batchId, createHash('sha256').update(randomUUID()).digest('hex'), actors.expert.id, entry!.id],
        );
        await client.query('commit');
      } finally {
        client.release();
      }
      const batch = { id: batchId };
      amber = await imported(batch.id, 'amber', diligence);
      red = await imported(batch.id, 'red', diligence);
      await pool.query(
        `update main_information m set company_phone=null from profile_section s
       where s.profile_id=$1 and s.kind='main_information' and m.section_revision_id=s.working_revision_id`,
        [red.profile],
      );
      tiered = await imported(batch.id, 'amber', diligence);
      edited = await imported(batch.id, 'amber', diligence);
      // A person saved this draft (author recorded on the working revision, as ProfileSectionsService.save does).
      await pool.query(
        `update section_revision r set author_id=$2 from profile_section s
       where s.working_revision_id=r.id and s.profile_id=$1 and s.kind='contacts'`,
        [edited.profile, edited.actor.id],
      );
      surveyed = await imported(batch.id, 'amber', diligence);
      await workflow.addSurvey(surveyed);
      expect(
        (await pool.query("select count(*)::int n from site_survey_notice_outbox where profile_id=$1 and state='pending'", [surveyed.profile]))
          .rows[0].n,
      ).toBe(1);
      manual = await seedSubmissionProfile(pool);
      regular = await seedSubmissionProfile(pool);
      await workflow.verify(regular);
      await workflow.green(regular);
      await pool.query(`create role ${pg.escapeIdentifier(role)} login password '${password}'`);
      await applyAppRoleGrants(pool, role);
      const url = new URL(nativeContext().connectionString);
      url.username = role;
      url.password = password;
      appUrl = url.href;
      catalog = new CatalogService(db, {} as never, new AuditService(db));
      othersBefore = {
        manual: await profileState(manual),
        regular: await profileState(regular),
        edited: await profileState(edited),
        surveyed: await profileState(surveyed),
      };
    });
    afterAll(async () => {
      await workflow?.close();
      await pool?.query(`drop owned by ${pg.escapeIdentifier(role)}`).catch(() => undefined);
      await pool?.query(`drop role if exists ${pg.escapeIdentifier(role)}`).catch(() => undefined);
      await pool?.end();
    });

    it('plan печатает только числа и ничего не пишет', async () => {
      const before = await tableCounts();
      const plan = await cli('plan');
      expect(changedTables(before, await tableCounts())).toEqual([]);
      expect(plan).toMatchObject({
        mode: 'plan',
        importedProfiles: 5,
        toPublish: 3,
        alreadyPublished: 0,
        skipped: {
          edited_by_person: 1,
          survey_notice_pending: 1,
          not_draft: 0,
          graph_invalid: 0,
          file_unavailable: 0,
          quarter_notice_due: 0,
        },
        diligence: { amber: 2, red: 1, green: 0, none: 0 },
        visibleToOperators: 2,
      });
      expect((plan as { earliestQuarterReminder: string }).earliestQuarterReminder).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      const printed = JSON.stringify(plan);
      for (const g of [amber, red, tiered, edited, surveyed, manual, regular]) {
        const {
          rows: [o],
        } = await pool.query<{ bin: string; name: string }>('select bin,name from organizations where id=$1', [g.org]);
        for (const value of [g.profile, g.org, o!.bin, o!.name]) expect(printed).not.toContain(value);
      }
    });

    it('apply публикует только импортные черновики, без Tier, писем, уведомлений и новостей', async () => {
      const before = await tableCounts();
      const result = await cli('apply');
      expect(result).toMatchObject({
        mode: 'apply',
        importedProfiles: 5,
        published: 3,
        alreadyPublished: 0,
        skipped: { edited_by_person: 1, survey_notice_pending: 1 },
        diligence: { amber: 2, red: 1, green: 0, none: 0 },
        catalogVisible: 2,
        failed: {},
      });
      const changed = changedTables(before, await tableCounts());
      expect(changed.filter(notifying)).toEqual([]);
      expect(changed).toEqual(
        expect.arrayContaining([
          'public.test_publication',
          'public.catalog_visible',
          'public.portal_news_catalog_cursor',
        ]),
      );
      for (const table of changed)
        expect([
          'public.audit_entries',
          'public.test_publication',
          'public.catalog_visible',
          'public.catalog_projection_section',
          'public.catalog_profile_facet',
          'public.catalog_tier3_product',
          'public.portal_news_catalog_cursor',
          'public.revision_file_version',
          'public.submission_requirement',
        ]).toContain(table);
      for (const g of [amber, red, tiered]) {
        expect((await status(g)).status).toBe('verified');
        expect((await sections(g)).every((s) => s.working === null && s.verified !== null)).toBe(true);
        expect(await newsCursor(g)).toBe(true);
      }
      // Control: the regular publication produced its news item; the test publication produced none.
      const news = async (g: Graph) =>
        (await pool.query('select count(*)::int n from portal_news_item where profile_id=$1', [g.profile])).rows[0].n;
      expect(await news(regular)).toBe(1);
      for (const g of [amber, red, tiered]) expect(await news(g)).toBe(0);
      // Completeness stays honest: the red draft lacks its company phone and is not marked filled.
      expect(Number((await status(red)).completeness)).toBeLessThan(100);
      expect((await pool.query('select count(*)::int n from profile_tier_selection')).rows[0].n).toBe(0);
      expect({
        manual: await profileState(manual),
        regular: await profileState(regular),
        edited: await profileState(edited),
        surveyed: await profileState(surveyed),
      }).toEqual(othersBefore);
      const run = await auditRows(TEST_PUBLICATION_ACTIONS.applied);
      expect(run).toHaveLength(1);
      expect(run[0]).toMatchObject({ userId: null, diff: { note: TEST_PUBLICATION_NOTE, published: 3 } });
      const perProfile = await auditRows(TEST_PUBLICATION_ACTIONS.published);
      expect(perProfile.map((r) => r.objectId).sort()).toEqual([amber.profile, red.profile, tiered.profile].sort());
      expect(perProfile.every((r) => r.userId === null && r.diff.note === TEST_PUBLICATION_NOTE)).toBe(true);
      const verified = Object.fromEntries((await sections(amber)).map((s) => [s.kind, s.verified!]));
      publishedContent = await content(amber, verified);
    });

    it('оператор и наблюдатель видят жёлтые и не видят красные; IMBC видит все (OPR-01)', async () => {
      expect(await inCatalog(amber)).toBe(true);
      expect(await inCatalog(red)).toBe(false);
      for (const reader of [actors.operator, actors.observer]) {
        const visible = ids(await catalog.search(filter(), 'visible', reader));
        expect(visible).toEqual(expect.arrayContaining([amber.profile, tiered.profile, regular.profile]));
        for (const hidden of [red, edited, manual, surveyed]) expect(visible).not.toContain(hidden.profile);
        await expect(catalog.company(red.profile, reader.role, reader)).rejects.toMatchObject({ status: 404 });
      }
      for (const reader of [actors.expert, actors.administrator]) {
        const page = await catalog.search(filter(), 'all', reader);
        expect(ids(page)).toEqual(
          expect.arrayContaining([amber, red, tiered, edited, surveyed, manual, regular].map((g) => g.profile)),
        );
        const items = page.items as unknown as {
          profileId: string;
          profileStatus: string;
          published: boolean;
          tier: string | null;
        }[];
        expect(items.find((i) => i.profileId === red.profile)).toMatchObject({
          profileStatus: 'verified',
          published: false,
        });
        expect(items.find((i) => i.profileId === amber.profile)).toMatchObject({
          profileStatus: 'verified',
          published: true,
        });
      }
    });

    it('повторный apply ничего не меняет', async () => {
      const before = await tableCounts();
      const states = [await profileState(amber), await profileState(red), await profileState(tiered)];
      expect(await cli('apply')).toMatchObject({
        published: 0,
        alreadyPublished: 3,
        skipped: { edited_by_person: 1, survey_notice_pending: 1 },
        failed: {},
      });
      expect(changedTables(before, await tableCounts())).toEqual(['public.audit_entries']);
      expect([await profileState(amber), await profileState(red), await profileState(tiered)]).toEqual(states);
      expect(await auditRows(TEST_PUBLICATION_ACTIONS.published)).toHaveLength(3);
    });

    it('revert возвращает в черновик и убирает из каталога; изменённый человеком профиль не трогает и пересчитывает', async () => {
      // A person chose a Tier for one published profile after the test publication.
      await db.transaction(async (tx) => {
        await writeTierSelection(tx as unknown as Database, {
          profileId: tiered.profile,
          organizationId: tiered.org,
          tier: 'tier_2',
          actor: actors.expert,
          source: 'manual',
          ip: null,
        });
      });
      const tieredState = await profileState(tiered);
      const before = await tableCounts();
      const result = await cli('revert');
      expect(result).toMatchObject({
        mode: 'revert',
        published: 3,
        reverted: 2,
        kept: { tier_selected: 1, edited_by_person: 0 },
        failed: {},
      });
      expect(changedTables(before, await tableCounts()).filter(notifying)).toEqual([]);
      for (const g of [amber, red]) {
        expect(await status(g)).toMatchObject({ status: 'draft', verifiedAt: null });
        expect((await sections(g)).every((s) => s.working !== null && s.verified === null)).toBe(true);
        expect(await inCatalog(g)).toBe(false);
        expect(await newsCursor(g)).toBe(false);
      }
      // The draft has its data back, in new working revisions.
      const working = Object.fromEntries((await sections(amber)).map((s) => [s.kind, s.working!]));
      expect(await content(amber, working)).toEqual(publishedContent);
      expect(await profileState(tiered)).toEqual(tieredState);
      expect(await inCatalog(tiered)).toBe(true);
      const visible = ids(await catalog.search(filter(), 'visible', actors.operator));
      expect(visible).not.toContain(amber.profile);
      expect(visible).toEqual(expect.arrayContaining([tiered.profile, regular.profile]));
      expect({
        manual: await profileState(manual),
        regular: await profileState(regular),
        edited: await profileState(edited),
        surveyed: await profileState(surveyed),
      }).toEqual(othersBefore);
      expect(await auditRows(TEST_PUBLICATION_ACTIONS.reverted)).toHaveLength(1);
      expect((await auditRows(TEST_PUBLICATION_ACTIONS.unpublished)).map((r) => r.objectId).sort()).toEqual(
        [amber.profile, red.profile].sort(),
      );
    });

    it('повторный revert ничего не меняет и снова считает изменённый профиль', async () => {
      const before = await tableCounts();
      expect(await cli('revert')).toMatchObject({ published: 1, reverted: 0, kept: { tier_selected: 1 }, failed: {} });
      expect(changedTables(before, await tableCounts())).toEqual(['public.audit_entries']);
    });

    it('после revert импортный черновик снова виден в plan как готовый к публикации', async () => {
      expect(await cli('plan')).toMatchObject({ toPublish: 2, alreadyPublished: 1, skipped: { edited_by_person: 1, survey_notice_pending: 1 } });
    });
  },
);
