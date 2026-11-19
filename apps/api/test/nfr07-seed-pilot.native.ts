import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { catalogFilterSchema, catalogPublicCompanySchema, catalogPublicPageSchema } from '@imbc/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { it, vi } from 'vitest';
import { createPortableObjectStager, verifyPortableObjects, writePortableObjects, type SyntheticObjectRow } from '../../../scripts/nfr07/portable-objects.mjs';
import { pilotCount, readSeedPlan, verifyCatalogCohort } from '../../../scripts/nfr07/seed-plan.mjs';
import { AuditService } from '../src/common/audit.service.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { CatalogService } from '../src/modules/catalog/catalog.service.js';
import { ProfileSectionsService } from '../src/modules/profiles/profile-sections.service.js';
import { migrateThrough } from './support/database.js';
import { nativeArtifactPath, writeNativeArtifact } from './support/native-artifacts.js';
import { assertNativeTestUrl, nativeContext, verifyNativeCohort } from './support/native-cohort.js';
import { seedSubmissionProfile, submissionHandlers } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

function requirePilot(value: unknown): asserts value {
  if (!value) throw new Error('Pilot assertion failed');
}

function safeFailure(stage: string, error: unknown) {
  // Refuse to emit arbitrary errors: pg errors can carry statement contents and generated credentials.
  const state = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  return new Error(`NFR-07 native seed failed: ${stage}${typeof state === 'string' && /^[A-Z0-9]{5}$/.test(state) ? ` (${state})` : ''}`);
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
    const scope = process.env.IMBC_NFR07_SEED_SCOPE;
    const full = scope === 'full';
    const count = full ? plan.profiles.length : pilotCount(process.env.IMBC_NFR07_SEED_COUNT);
    const runnerSha = process.env.IMBC_NFR07_SEED_RUNNER_SHA;
    requirePilot((full || scope === 'pilot') && String(count) === process.env.IMBC_NFR07_SEED_COUNT &&
      sha256 === process.env.IMBC_NFR07_SEED_PLAN_SHA256 && plan.buildSha === process.env.IMBC_NFR07_SEED_BUILD_SHA &&
      runnerSha && /^[a-f0-9]{40}$/.test(runnerSha));
    owner = new pg.Pool({ connectionString, max: 4, connectionTimeoutMillis: 10_000, statement_timeout: 15_000 });
    await verifyNativeCohort(owner);

    stage = 'fresh-database';
    const version = (await owner.query<{ version: string }>("select current_setting('server_version_num') version")).rows[0]?.version;
    requirePilot(version && Number(version) >= 180000 && Number(version) < 190000);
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
      [`NFR07 ${plan.cohort} operator`])).rows[0]!.id;
    const operatorEmails = plan.accounts.filter(a => a.role === 'operator').map(a => a.email).slice(0, full ? undefined : 1);
    const email = operatorEmails[0]!;
    const operatorRows = (await owner.query<{ id: string; email: string }>(`insert into user_accounts(organization_id,role,state,email)
      select $1,'operator','active',email from unnest($2::text[]) email returning id,email`, [org, operatorEmails])).rows;
    requirePilot(operatorRows.length === operatorEmails.length);
    const id = operatorRows.find(row => row.email === email)?.id;
    requirePilot(id);
    const actor: AuthUser = { id, organizationId: org, organizationType: 'operator', role: 'operator', email, fullName: null, locale: 'ru' };
    const runtimeUrl = new URL(connectionString);
    runtimeUrl.username = `nfr07_catalog_${randomUUID().replaceAll('-', '')}`;
    runtimeUrl.password = randomUUID();
    await owner.query(`CREATE ROLE ${pg.escapeIdentifier(runtimeUrl.username)} LOGIN PASSWORD ${pg.escapeLiteral(runtimeUrl.password)}`);
    await applyAppRoleGrants(owner, runtimeUrl.username);
    runtime = new pg.Pool({ connectionString: runtimeUrl.href, max: 1, connectionTimeoutMillis: 10_000, statement_timeout: 15_000 });
    const db = drizzle(runtime, { schema, casing: 'snake_case' });
    // These public CatalogService methods query PostgreSQL; no live caching/analytics/email/provider service.
    const catalog = new CatalogService(db, {} as never, new AuditService(db));
    const search = async (page: number, pageSize: number) => catalogPublicPageSchema.parse(
      await catalog.search(catalogFilterSchema.parse({ page, pageSize }), 'visible', actor));
    requirePilot((await search(1, 100)).total === 0);

    stage = 'workflow-setup';
    workflow = await createVerifiedFixtureWorkflow(owner);
    const portable = createPortableObjectStager();
    const authors = new Map(plan.accounts.flatMap(a => a.role === 'manufacturer' ? [[a.ownsSyntheticBin, a.email] as const] : []));
    const expected = new Map<string, (typeof plan.profiles)[number]>();
    const makers: { actor: AuthUser; profileId: string }[] = [];
    const started = performance.now();
    for (const profile of plan.profiles.slice(0, count)) {
      stage = 'candidate-graph';
      const organizationId = (await owner.query<{ id: string }>(`insert into organizations(type,name,bin)
        values('manufacturer',$1,$2) returning id`, [profile.legalName, profile.syntheticBin])).rows[0]!.id;
      const profileId = (await owner.query<{ id: string }>('insert into manufacturer_profile(organization_id) values($1) returning id',
        [organizationId])).rows[0]!.id;
      const ownerEmail = authors.get(profile.syntheticBin);
      const graph = await seedSubmissionProfile(owner, { org: organizationId, profile: profileId }, { ownerEmail, stagePortableFile: portable.stage });
      if (ownerEmail) {
        requirePilot(graph.actor.email === ownerEmail && graph.actor.organizationId === organizationId);
        makers.push({ actor: graph.actor, profileId });
      }
      await owner.query('update main_information set legal_name=$1,name_en=$1 where id=$2', [profile.legalName, graph.rows.main_information!.id]);
      stage = 'canonical-review';
      await workflow.verify(graph);
      if (!expected.size) {
        stage = 'pre-diligence-catalog';
        requirePilot((await search(1, 100)).total === 0);
      }
      stage = 'green-diligence';
      await workflow.green(graph);
      expected.set(profileId, profile);
    }
    const seedMs = Math.round(performance.now() - started);

    stage = 'public-projection';
    const verifiedProfiles = await verifyCatalogCohort(expected, search, async profileId => {
      const company = catalogPublicCompanySchema.parse(await catalog.company(profileId, 'operator', actor));
      return company.profileId === profileId && Object.values(company.verifiedSections).every(Boolean);
    });
    requirePilot(verifiedProfiles === count);

    if (full) {
      stage = 'maker-documents';
      const sections = new ProfileSectionsService(runtime, new AuditService(db), submissionHandlers());
      requirePilot(makers.length === 4 && new Set(makers.map(m => m.actor.id)).size === 4 &&
        new Set(makers.map(m => m.actor.organizationId)).size === 4);
      for (const maker of makers) {
        const own = await sections.overview(maker.actor);
        const documents = own.sections.find(section => section.kind === 'documents');
        requirePilot(own.profileId === maker.profileId && own.profileStatus === 'verified' &&
          !own.readOnly && !own.hasPendingChanges &&
          documents?.available && documents.revisionId && !documents.readOnly);
      }
    }
    stage = 'portable-file-registry';
    const registrySql = readFileSync(new URL('../../../scripts/nfr07/portable-registry.sql', import.meta.url), 'utf8');
    const registry = (await owner.query<SyntheticObjectRow>(registrySql)).rows;
    const bundle = portable.bindRegisteredRows(registry, { buildSha: plan.buildSha, planSha256: sha256, configSha256: plan.configSha256, profileCount: count });
    const artifact = nativeArtifactPath('portable-objects');
    const fileReceipt = writePortableObjects(artifact, bundle);
    const verifiedFiles = verifyPortableObjects(artifact, fileReceipt.manifestSHA256, registry);
    requirePilot(verifiedFiles.comparedRegistry && verifiedFiles.objects === count * 7);
    writeNativeArtifact('nfr07-portable-objects.json', JSON.stringify({ ...verifiedFiles, runnerSha, planSha256: sha256,
      sourceRegistryCompared: true, databaseDumpEmitted: false, objectStorageWritten: false }) + '\n');

    stage = 'private-receipt';
    writeNativeArtifact(full ? 'nfr07-seed-full.json' : 'nfr07-seed-pilot.json', JSON.stringify({
      version: 1, kind: full ? 'nfr07-native-seed-full' : 'nfr07-native-seed-pilot',
      buildSha: plan.buildSha, runnerSha, configSha256: plan.configSha256,
      planSha256: sha256, plannedProfiles: plan.profiles.length, verifiedPublicProfiles: verifiedProfiles, seedMs,
      ...(full ? { operatorDatabaseAccounts: operatorRows.length, makerDocumentsChecked: makers.length,
        acceptanceMeasured: false, snapshotEmitted: false } : {}),
    }) + '\n');
  } catch (error) {
    throw safeFailure(stage, error);
  } finally {
    const closed = await Promise.allSettled([workflow?.close(), runtime?.end(), owner?.end()]);
    if (closed.some(result => result.status === 'rejected')) throw safeFailure('connection-cleanup', null);
  }
});
