import { companyPageSchema } from '@imbc/contracts';
import { nativeContext } from './support/native-cohort.js';
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { AGAR_CDP_STATUSES, catalogFilterSchema, catalogObserverCompanySchema, catalogPublicCompanySchema, qualifiesProductTier3, type AgarCdpRecordView, type Role } from '@imbc/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import { AgarCdpService } from '../src/modules/agar-cdp/agar-cdp.service.js';
import { AgarCdpPublicationService } from '../src/modules/agar-cdp/agar-cdp-publication.service.js';
import { CatalogService } from '../src/modules/catalog/catalog.service.js';
import { CatalogController } from '../src/modules/catalog/catalog.controller.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { DiligenceService } from '../src/modules/due-diligence/diligence.service.js';
import { ProfileTierService } from '../src/modules/profiles/profile-tier.service.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';
import { startHttp, type HttpStand } from './support/http.js';

/** Real current verified graph, DD writer, AGAR writer, restricted tier3 native guards and mounted public controller. */
describe.skipIf(!process.env.TEST_DATABASE_URL)(
  'AGAR34 actual catalogue/status composition without any report or percentage gate',
  () => {
    vi.setConfig({ hookTimeout: 60000, testTimeout: 30000 });
    let pool: pg.Pool,
      app: pg.Pool,
      db: Database,
      w: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>,
      g: Awaited<ReturnType<typeof seedSubmissionProfile>>,
      records: AgarCdpService,
      catalog: CatalogService,
      current: AgarCdpRecordView,
      product: string;
    const role = 'agar_tier3_' + randomUUID().replaceAll('-', ''),
      actors = {} as Record<'operator' | 'observer', AuthUser>,
      stands: HttpStand[] = [];
    const statusInput = (status: string, percent: string | null) => ({
      status,
      executionPercent: percent,
      comment: 'Canonical product context only',
      reportFileId: null,
      expectedUpdatedAt: current.updatedAt,
    });
    const membership = async () =>
      (
        await app.query(
          'select product_line_identity_id as id from catalog_tier3_product where profile_id=$1 order by 1',
          [g.profile],
        )
      ).rows.map((r) => r.id);
    beforeAll(async () => {
      if (new URL(process.env.TEST_DATABASE_URL!).port !== String(nativeContext().port))
        throw new Error('Verified disposable native database required');
      pool = openTestPool();
      await resetDatabase(pool);
      await migrateThrough(pool);
      w = await createVerifiedFixtureWorkflow(pool);
      g = await seedSubmissionProfile(pool);
      await w.verify(g);
      await w.green(g);
      product = (await pool.query('select id from product_line_identity where profile_id=$1', [g.profile])).rows[0].id;
      await pool.query('create role ' + pg.escapeIdentifier(role) + ' nologin');
      await applyAppRoleGrants(pool, role);
      app = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, options: '-c role=' + role, max: 5 });
      db = drizzle(app, { schema, casing: 'snake_case' });
      records = new AgarCdpService(app, new AuditService(db), new AgarCdpPublicationService());
      catalog = new CatalogService(db, {} as Redis, new AuditService(db));
      // Exact isolated migration fixture supplies an existing CDP requested by its manufacturer; this does not fabricate a request API/import acceptance.
      const client = await pool.connect();
      try {
        await client.query('begin');
        await client.query('alter table agar_cdp_record disable trigger a_agar_cdp_record_guard');
        await client.query(
          `insert into agar_cdp_record(id,product_line_identity_id,profile_id,organization_id,kind,status,source,requested_by_manufacturer,created_at,updated_at)
        values($1,$2,$3,$4,'cdp','requested','migration',true,'2001-01-01','2002-01-01')`,
          [randomUUID(), product, g.profile, g.org],
        );
        await client.query('alter table agar_cdp_record enable trigger a_agar_cdp_record_guard');
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
      current = (await records.list(w.expert, g.profile, {})).items[0]!;
      for (const r of ['operator', 'observer'] as const) {
        const org = (
            await pool.query('insert into organizations(name,type) values($1,$2) returning id', ['Public ' + r, r])
          ).rows[0].id,
          user = (
            await pool.query(
              "insert into user_accounts(organization_id,role,state,email) values($1,$2,'active',$3) returning id",
              [org, r, randomUUID() + '@agar-public.local'],
            )
          ).rows[0].id;
        actors[r] = {
          id: user,
          organizationId: org,
          organizationType: r,
          role: r,
          email: r + '@agar-public.local',
          fullName: null,
          locale: 'en',
        };
      }
    });
    afterAll(async () => {
      for (const s of stands) await s.close();
      await app?.end();
      await w?.close();
      if (pool) {
        await pool.query('drop owned by ' + pg.escapeIdentifier(role));
        await pool.query('drop role ' + pg.escapeIdentifier(role));
      }
      await pool?.end();
    });
    it.each(AGAR_CDP_STATUSES)(
      'exact status %s with null/0/100 percent and no file has precisely canonical native/current membership',
      async (status) => {
        const before = (await pool.query('select count(*)::int n from notification')).rows[0].n;
        for (const percent of [null, '0.00', '100.00']) {
          current = await records.update(w.expert, g.profile, current.id, statusInput(status, percent), randomUUID());
          expect(current).toMatchObject({
            kind: 'cdp',
            status,
            executionPercent: percent,
            report: null,
            reportFileId: null,
          });
          const expected = qualifiesProductTier3(status) ? [product] : [];
          expect(await membership()).toEqual(expected);
          expect(
            (
              await app.query('select product_line_identity_id as id from agar_cdp_expected_tier3($1)', [g.profile])
            ).rows.map((r) => r.id),
          ).toEqual(expected);
          const operator = companyPageSchema.parse(await catalog.company(g.profile, 'operator', actors.operator));
          expect(operator.tier3Products?.map((p) => p.productLineIdentityId)).toEqual(expected);
          expect(operator.tier).toBe('tier_1');
          const observer = await catalog.company(g.profile, 'observer', actors.observer);
          expect(observer).not.toHaveProperty('tier3Products');
        }
        expect((await pool.query('select count(*)::int n from notification')).rows[0].n).toBe(before);
      },
    );
    it('actual mounted operator page exposes only current EN/RU product descriptors; observer omits them and both omit Class C records', async () => {
      current = await records.update(
        w.expert,
        g.profile,
        current.id,
        statusInput('report_issued', '0.00'),
        randomUUID(),
      );
      for (const r of ['operator', 'observer'] as const) {
        const h = await startHttp({
          controllers: [CatalogController],
          providers: [{ provide: CatalogService, useValue: catalog }],
          actors,
        });
        stands.push(h);
        const res = await h.get('/api/v1/catalog/companies/' + g.profile, r);
        expect(res.status).toBe(200);
        const body = (await res.json()) as Record<string, unknown>;
        if (r === 'operator')
          expect(body.tier3Products).toEqual([
            companyPageSchema.parse(await catalog.company(g.profile, 'operator', actors.operator)).tier3Products![0],
          ]);
        else expect(body).not.toHaveProperty('tier3Products');
        expect(JSON.stringify(body)).not.toContain('Canonical product context only');
        for (const key of ['report', 'executionPercent', 'recordedBy', 'agarCdp', 'status'])
          expect(body).not.toHaveProperty(key);
      }
    });
    it('actual red→green DD writer clears and recovers exact membership; previous tier and history remain coherent', async () => {
      const diligence = new DiligenceService(app, new AuditService(db)),
        before = await diligence.read({ actor: w.expert }, g.profile);
      await diligence.override({ actor: w.expert }, g.profile, {
        result: 'red',
        comment: null,
        reportFileId: null,
        expectedUpdatedAt: before.record!.updatedAt,
      });
      expect(await membership()).toEqual([]);
      await expect(catalog.company(g.profile, 'operator', actors.operator)).rejects.toMatchObject({
        code: 'not_found',
      });
      await w.green(g);
      expect(await membership()).toEqual([product]);
      expect(companyPageSchema.parse(await catalog.company(g.profile, 'operator', actors.operator)).tier).toBe('tier_1');
      expect((await records.history(w.expert, g.profile, current.id, {})).items[0]!.after.kind).toBe('cdp');
    });
    it('native derived projection denies false insertion/update/truncate and deferred omission without changing current business data', async () => {
      // Own qualifying precondition: a preceding DD test cannot turn this deletion into a no-op.
      await w.green(g);
      current = await records.update(
        w.expert,
        g.profile,
        current.id,
        statusInput('report_issued', '0.00'),
        randomUUID(),
      );
      expect(await membership()).toEqual([product]);
      const other = (
        await pool.query('insert into product_line_identity(profile_id,organization_id) values($1,$2) returning id', [
          g.profile,
          g.org,
        ])
      ).rows[0].id;
      await expect(
        app.query('insert into catalog_tier3_product(profile_id,product_line_identity_id) values($1,$2)', [
          g.profile,
          other,
        ]),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        app.query('update catalog_tier3_product set product_line_identity_id=$1 where profile_id=$2', [
          other,
          g.profile,
        ]),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(app.query('truncate catalog_tier3_product')).rejects.toMatchObject({ code: '42501' });
      await expect(
        app.query('delete from catalog_tier3_product where profile_id=$1', [g.profile]),
      ).rejects.toMatchObject({ code: '23514' });
      expect(await membership()).toEqual([product]);
    });
    it('missing verified revision clears native membership, restoring exact current pointer restores it without unverified replacement leakage', async () => {
      const s = (
        await pool.query(
          "select id,verified_revision_id from profile_section where profile_id=$1 and kind='products'",
          [g.profile],
        )
      ).rows[0];
      await pool.query('update profile_section set verified_revision_id=null where id=$1', [s.id]);
      expect(await membership()).toEqual([]);
      await expect(catalog.company(g.profile, 'operator', actors.operator)).rejects.toMatchObject({
        code: 'not_found',
      });
      await pool.query('update profile_section set verified_revision_id=$1 where id=$2', [
        s.verified_revision_id,
        s.id,
      ]);
      expect(await membership()).toEqual([product]);
    });
    it('QA-01 / OBS-01: a Tier 3 company stays in the catalogue; Observer product visibility follows each line’s own Tier 3 status', async () => {
      await w.green(g);
      await new ProfileTierService(app, new AuditService(db)).change(w.expert, g.profile, { tier: 'tier_3' });
      current = await records.update(w.expert, g.profile, current.id, statusInput('report_issued', '0.00'), randomUUID());
      expect(await membership()).toEqual([product]);
      const imbc = w.expert.organizationId;
      const staff = {} as Record<'director' | 'administrator', AuthUser>;
      for (const r of ['director', 'administrator'] as const) {
        const id = (await pool.query("insert into user_accounts(organization_id,role,state,email) values($1,$2,'active',$3) returning id",
          [imbc, r, randomUUID() + '@agar-public.local'])).rows[0].id;
        staff[r] = { id, organizationId: imbc, organizationType: 'imbc', role: r, email: r + '@agar-public.local', fullName: null, locale: 'en' };
      }
      const filter = (fields: Record<string, unknown> = {}) => catalogFilterSchema.parse(fields);
      const operator = catalogPublicCompanySchema.parse(await catalog.company(g.profile, 'operator', actors.operator));
      const line = operator.verifiedSections.products.lines.find((l) => l.identityId === product)!;
      expect(line).toBeDefined();
      const code = line.tnVedCode!;
      expect(code).toBeTruthy();
      expect(operator.tnvedCodes).toContain(code);
      expect(operator.tier3Products?.map((p) => p.productLineIdentityId)).toEqual([product]);

      // Observer: the company is found by the Tier 3 filter, its level is shown, no Tier 3 line, code, capacity or counter.
      const observer = catalogObserverCompanySchema.parse(await catalog.company(g.profile, 'observer', actors.observer));
      expect(observer.tier).toBe('tier_3');
      expect(operator.tier).toBe('tier_3');
      expect(observer.nameRu).toBe(operator.nameRu);
      expect(observer).not.toHaveProperty('tier3Products');
      expect(observer.verifiedSections.products.lines).toEqual([]);
      expect(observer.tnvedCodes).not.toContain(code);
      expect(observer.mainTnved).not.toBe(code);
      const body = JSON.stringify(observer);
      expect(body).not.toContain(product);
      expect(body).not.toContain(code);
      if (line.capacityText) expect(body).not.toContain(line.capacityText);
      const seen = await catalog.search(filter({ tier: 'tier_3' }), 'visible', actors.observer);
      const row = seen.items.find((i) => i.profileId === g.profile) as { productSummary?: { count: number; first: unknown }; mainTnved: string | null };
      expect(row).toBeDefined();
      expect(row.productSummary).toEqual({ count: 0, first: null });
      expect(row.mainTnved).not.toBe(code);
      expect((await catalog.search(filter({ tnved: code }), 'visible', actors.observer)).total).toBe(0);
      const opRow = (await catalog.search(filter({ tier: 'tier_3' }), 'visible', actors.operator)).items.find((i) => i.profileId === g.profile) as { productSummary?: { count: number } };
      expect(opRow.productSummary?.count).toBe(1);
      const matches=await catalog.search(filter({productTier3:'true'}),'visible',actors.operator,false,true);
      expect(matches.items.find(i=>i.profileId===g.profile)?.tier3Match).toEqual({nameRu:line.nameRu,nameEn:line.nameEn});
      expect(opRow).not.toHaveProperty('tier3Match');
      expect((await catalog.search(filter({ tnved: code }), 'visible', actors.operator)).total).toBe(1);
      const seenOverview = await catalog.overview(filter({}), actors.observer, 'en');
      const opOverview = await catalog.overview(filter({}), actors.operator, 'en');
      expect(seenOverview.total).toBe(opOverview.total);
      expect(seenOverview.production.products).toBe(opOverview.production.products - 1);
      expect(seenOverview).not.toHaveProperty('tier3Manufacturers');
      // A-01: the choices of «Тип товара» follow the same visible lines — the Tier 3 line's type is no choice of the Observer.
      const kind = operator.verifiedSections.products.selectedReferences.commodityTypes.find((k) => k.id === line.commodityTypeId)?.code;
      expect(kind).toBeTruthy();
      const offered = async (actor: AuthUser) => (await catalog.commodityTypesInUse(actor)).codes;
      expect(await offered(actors.operator)).toContain(kind);
      expect(await offered(actors.observer)).not.toContain(kind);
      await expect(catalog.commodityTypesInUse(g.actor)).rejects.toMatchObject({ code: 'forbidden' });

      // IMBC staff read the internal view; its published part keeps the Tier 3 line (they hold `tier.read_products`).
      for (const actor of [w.expert, staff.director, staff.administrator]) {
        const internal = (await catalog.company(g.profile, actor.role, actor)) as import('@imbc/contracts').CatalogInternalCompany;
        expect(internal.view).toBe('internal');
        expect(internal.published?.verifiedSections.products.lines.map((l) => l.identityId)).toEqual([product]);
        expect(internal.published?.tier3Products?.map((p) => p.productLineIdentityId)).toEqual([product]);
        expect(await offered(actor)).toContain(kind);
      }
      // The manufacturer has no catalogue read of a company page.
      await expect(catalog.company(g.profile, 'manufacturer', g.actor)).rejects.toMatchObject({ code: 'forbidden' });

      // A line that is not Tier 3 any more is the Observer's again.
      current = await records.update(w.expert, g.profile, current.id, statusInput('requested', null), randomUUID());
      expect(await membership()).toEqual([]);
      const back = catalogObserverCompanySchema.parse(await catalog.company(g.profile, 'observer', actors.observer));
      expect(back.tier).toBe('tier_3');
      expect(back.verifiedSections.products.lines.map((l) => l.identityId)).toEqual([product]);
      expect(back.tnvedCodes).toContain(code);
      const publicLine = back.verifiedSections.products.lines[0]!;
      for (const reader of [actors.observer, actors.operator]) {
        const listed = await catalog.search(filter({ tier: 'tier_3' }), 'visible', reader);
        expect(listed.items.find((i) => i.profileId === g.profile)).toMatchObject({
          tier: 'tier_3', mainTnved: code,
          productSummary: { count: 1, first: { nameRu: publicLine.nameRu, nameEn: publicLine.nameEn } },
        });
      }
      expect((await catalog.search(filter({ tnved: code }), 'visible', actors.observer)).total).toBe(1);
      expect((await catalog.overview(filter({}), actors.observer, 'en')).production.products).toBe(opOverview.production.products);
      expect(await offered(actors.observer)).toContain(kind);
    });
  },
);
