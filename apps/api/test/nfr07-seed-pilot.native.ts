import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { catalogFilterSchema, catalogPublicCompanySchema, catalogPublicPageSchema } from '@imbc/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { it, vi } from 'vitest';
import { pilotCount, readSeedPlan } from '../../../scripts/nfr07/seed-plan.mjs';
import { AuditService } from '../src/common/audit.service.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { CatalogService } from '../src/modules/catalog/catalog.service.js';
import { migrateThrough } from './support/database.js';
import { writeNativeArtifact } from './support/native-artifacts.js';
import { assertNativeTestUrl, nativeContext, verifyNativeCohort } from './support/native-cohort.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

function requirePilot(value: unknown): asserts value {
  if (!value) throw new Error('Pilot assertion failed');
}

function safeFailure(stage: string, error: unknown) {
  // Refuse to emit arbitrary errors: pg errors can carry statement contents and generated credentials.
  const state = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  return new Error(`NFR-07 seed pilot failed: ${stage}${typeof state === 'string' && /^[A-Z0-9]{5}$/.test(state) ? ` (${state})` : ''}`);
}

it('loads the contracts of this exact checkout rather than a dependency dist', async () => {
  const source = await vi.importActual<typeof import('@imbc/contracts')>('../../../packages/contracts/src/index.ts');
  requirePilot(catalogFilterSchema === source.catalogFilterSchema);
});

it('publishes only the selected canonical synthetic profiles through native review and diligence', async () => {
  let stage = 'disposable-scope';
  let owner: pg.Pool | undefined, runtime: pg.Pool | undefined;
  let workflow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>> | undefined;
  try {
    const context = nativeContext();
    requirePilot(context.mode === 'nfr07-seed' && context.database === 'imbc_auth_test' && !context.mailpit);
    const connectionString = assertNativeTestUrl(process.env.TEST_DATABASE_URL, context);
    const { plan, sha256 } = readSeedPlan(process.env.IMBC_NFR07_SEED_PLAN);
    const count = pilotCount(process.env.IMBC_NFR07_SEED_COUNT);
    requirePilot(process.env.IMBC_NFR07_SEED_COUNT && sha256 === process.env.IMBC_NFR07_SEED_PLAN_SHA256 &&
      plan.buildSha === process.env.IMBC_NFR07_SEED_BUILD_SHA);
    owner = new pg.Pool({ connectionString, max: 4 });
    await verifyNativeCohort(owner);

    stage = 'fresh-database';
    const fresh = await owner.query<{ empty: boolean }>(`select
      not exists(select 1 from pg_namespace where nspname not in ('public','pg_catalog','information_schema','pg_toast')
        and nspname !~ '^pg_(temp|toast_temp)_[0-9]+$')
      and not exists(select 1 from pg_class where relnamespace = 'public'::regnamespace)
      and not exists(select 1 from pg_extension where extname <> 'plpgsql')
      and not exists(select 1 from pg_stat_activity where datname=current_database()
        and pid<>pg_backend_pid() and backend_type='client backend') as empty`);
    requirePilot(fresh.rows[0]?.empty);
    stage = 'migration';
    await owner.query('CREATE EXTENSION pg_trgm');
    await migrateThrough(owner); // Additive on the newly allocated database. No reset or destructive retry.

    stage = 'operator-and-catalog';
    const org = (await owner.query<{ id: string }>(`insert into organizations(type,name) values('operator',$1) returning id`,
      [`NFR07 ${plan.cohort} pilot operator`])).rows[0]!.id;
    const email = plan.accounts[0]!.email;
    const id = (await owner.query<{ id: string }>(`insert into user_accounts(organization_id,role,state,email)
      values($1,'operator','active',$2) returning id`, [org, email])).rows[0]!.id;
    const actor: AuthUser = { id, organizationId: org, organizationType: 'operator', role: 'operator', email, fullName: null, locale: 'ru' };
    const runtimeUrl = new URL(connectionString);
    runtimeUrl.username = `nfr07_catalog_${randomUUID().replaceAll('-', '')}`;
    runtimeUrl.password = randomUUID();
    await owner.query(`CREATE ROLE ${pg.escapeIdentifier(runtimeUrl.username)} LOGIN PASSWORD ${pg.escapeLiteral(runtimeUrl.password)}`);
    await applyAppRoleGrants(owner, runtimeUrl.username);
    runtime = new pg.Pool({ connectionString: runtimeUrl.href, max: 1 });
    const db = drizzle(runtime, { schema, casing: 'snake_case' });
    // These public CatalogService methods query PostgreSQL; no live caching/analytics/email/provider service.
    const catalog = new CatalogService(db, {} as never, new AuditService(db));
    const filter = catalogFilterSchema.parse({ page: 1, pageSize: 100 });
    const search = async () => catalogPublicPageSchema.parse(await catalog.search(filter, 'visible', actor));
    requirePilot((await search()).total === 0);

    stage = 'workflow-setup';
    workflow = await createVerifiedFixtureWorkflow(owner);
    const authors = new Map(plan.accounts.flatMap(a => a.role === 'manufacturer' ? [[a.ownsSyntheticBin, a.email] as const] : []));
    const expected = new Map<string, (typeof plan.profiles)[number]>();
    const started = performance.now();
    for (const profile of plan.profiles.slice(0, count)) {
      stage = 'candidate-graph';
      const organizationId = (await owner.query<{ id: string }>(`insert into organizations(type,name,bin)
        values('manufacturer',$1,$2) returning id`, [profile.legalName, profile.syntheticBin])).rows[0]!.id;
      const profileId = (await owner.query<{ id: string }>('insert into manufacturer_profile(organization_id) values($1) returning id',
        [organizationId])).rows[0]!.id;
      const graph = await seedSubmissionProfile(owner, { org: organizationId, profile: profileId }, { ownerEmail: authors.get(profile.syntheticBin) });
      await owner.query('update main_information set legal_name=$1,name_en=$1 where id=$2', [profile.legalName, graph.rows.main_information!.id]);
      stage = 'canonical-review';
      await workflow.verify(graph);
      if (!expected.size) {
        stage = 'pre-diligence-catalog';
        requirePilot((await search()).total === 0);
      }
      stage = 'green-diligence';
      await workflow.green(graph);
      expected.set(profileId, profile);
    }
    const seedMs = Math.round(performance.now() - started);

    stage = 'public-projection';
    const page = await search();
    requirePilot(page.contractVersion === 2 && page.view === 'public' && page.total === count && page.items.length === count);
    const seen = new Set<string>();
    for (const row of page.items) {
      const profile = expected.get(row.profileId);
      requirePilot(profile && row.nameRu === profile.legalName && row.bin === profile.syntheticBin && !seen.has(row.profileId));
      seen.add(row.profileId);
      const company = catalogPublicCompanySchema.parse(await catalog.company(row.profileId, 'operator', actor));
      requirePilot(company.profileId === row.profileId && Object.values(company.verifiedSections).every(Boolean));
    }
    stage = 'private-receipt';
    writeNativeArtifact('nfr07-seed-pilot.json', JSON.stringify({
      version: 1, kind: 'nfr07-native-seed-pilot', buildSha: plan.buildSha, configSha256: plan.configSha256,
      planSha256: sha256, plannedProfiles: plan.profiles.length, verifiedPublicProfiles: seen.size, seedMs,
    }) + '\n');
  } catch (error) {
    throw safeFailure(stage, error);
  } finally {
    const closed = await Promise.allSettled([workflow?.close(), runtime?.end(), owner?.end()]);
    if (closed.some(result => result.status === 'rejected')) throw safeFailure('connection-cleanup', null);
  }
});
