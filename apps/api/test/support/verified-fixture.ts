import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { sql, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { PgBoss } from 'pg-boss';
import { AuditService } from '../../src/common/audit.service.js';
import type { Database } from '../../src/database/database.module.js';
import * as s from '../../src/database/schema/index.js';
import { QUEUES } from '../../src/jobs/queues.js';
import type { AuthUser } from '../../src/modules/auth/auth.types.js';
import { rebuildVerifiedCatalogProjection } from '../../src/modules/due-diligence/catalog-projection.js';
import { DiligenceService } from '../../src/modules/due-diligence/diligence.service.js';
import { profileCandidateRevisions, profileSubmissionRevisions } from '../../src/modules/profiles/profile-candidate.js';
import { ProfileReviewService, profileReviewEvidence } from '../../src/modules/profiles/profile-review.service.js';
import { ProfileSubmitService } from '../../src/modules/profiles/profile-submit.service.js';
import { SiteSurveyService } from '../../src/modules/site-survey/site-survey.service.js';
import { SiteSurveyPublicationService } from '../../src/modules/site-survey/site-survey-publication.service.js';
import { completeRequiredSinceOwnerRule, seedSubmissionProfile, submissionHandlers } from './profile-submit.js';

type Fixture = Awaited<ReturnType<typeof seedSubmissionProfile>>;

/** Query fixtures acquire real canonical revision/decision/DD proof; this helper does not forge verification. */
export async function createVerifiedFixtureWorkflow(pool: pg.Pool, bossConnectionString = process.env.TEST_DATABASE_URL) {
  // A post-notification policy matrix contains actions the archived pre-freshness evaluator
  // cannot validate. Use the contemporary workflow from this boundary. Earlier recovery
  // snapshots still use the actual original submit/review, never manufactured verification.
  const db = drizzle(pool, { schema: s, casing: 'snake_case' }) as Database;
  const shape = await pool.query<{ current: boolean; exactProjection: boolean }>(`
    select to_regprocedure('public.portal_notice_standard_publish()') is not null as current,
           to_regprocedure('public.catalog_projection_current(uuid)') is not null as "exactProjection"
  `);
  if (!shape.rows[0]!.current) {
    const { createPreFreshnessFixtureWorkflow } = await import('./pre-freshness-verified-fixture.js');
    // Only the historical seed operations use the older model. Consumers joining their own
    // release modules get the normal current Drizzle handle for this same pool.
    const legacy = await createPreFreshnessFixtureWorkflow(pool);
    if (!shape.rows[0]!.exactProjection) return { ...legacy, db };
    // 0040 made the exact verified section graph part of catalog visibility. The original
    // submit/review and DD still establish the facts; publish those facts through the real
    // catalog writer, which rechecks the pointers and decisions before exposing any row.
    return {
      ...legacy,
      db,
      async green(g: Fixture) {
        await legacy.green(g);
        await db.transaction(async (tx) => {
          const visible = await rebuildVerifiedCatalogProjection(
            tx, { profileId: g.profile, organizationId: g.org }, undefined, 'projection_only',
          );
          if (!visible) throw new Error('Verified fixture did not produce a current catalog projection');
        });
      },
    };
  }

  const imbc = (await db.select().from(s.organizations).where(eq(s.organizations.type, 'imbc')))[0]!;
  const [account] = await db
    .insert(s.userAccounts)
    .values({
      organizationId: imbc.id,
      role: 'expert',
      state: 'active',
      email: `${randomUUID()}@verified-fixture.local`,
    })
    .returning();
  const expert: AuthUser = {
    id: account!.id,
    organizationId: imbc.id,
    organizationType: 'imbc',
    role: 'expert',
    email: account!.email,
    fullName: null,
    locale: 'en',
  };
  // Jobs must commit in the same database as the fixture's domain transactions (also for isolated case copies).
  const boss = new PgBoss({
    connectionString: bossConnectionString,
    schema: 'pgboss_auth_test',
    supervise: false,
    schedule: false,
  });
  await boss.start();
  await boss.createQueue(QUEUES.notify);
  const audit = new AuditService(db);
  const submit = new ProfileSubmitService(pool, audit, boss, submissionHandlers());
  const review = new ProfileReviewService(pool, audit, boss);
  const diligence = new DiligenceService(pool, audit);
  const surveys = new SiteSurveyService(pool, audit, new SiteSurveyPublicationService());
  async function verify(g: Fixture) {
    // Профиль со старой схемы заполняет новые обязательные поля до отправки, как это сделал бы производитель.
    await completeRequiredSinceOwnerRule(pool, g.org);
    const candidates = await profileCandidateRevisions(db, { profileId: g.profile, organizationId: g.org });
    const revisions = await db.select().from(s.sectionRevision).where(eq(s.sectionRevision.organizationId, g.org));
    const sent = await submit.submit(g.actor, {
      operationKey: randomUUID(),
      accuracyConfirmed: true,
      expectedSections: candidates.map((c) => ({
        kind: c.kind,
        revisionId: c.revisionId!,
        editVersion: revisions.find((r) => r.id === c.revisionId)!.editVersion,
      })),
    });
    await review.take(expert, sent.assignmentId);
    const profile = (await db.select().from(s.manufacturerProfile).where(eq(s.manufacturerProfile.id, g.profile)))[0]!;
    const map = await profileSubmissionRevisions(db, {
      assignmentId: sent.assignmentId,
      profileId: g.profile,
      organizationId: g.org,
    });
    const facts = await profileReviewEvidence(db, { profile, map });
    const requiresReview = new Set(sent.sections.filter((section) => section.reviewRequired).map((section) => section.revisionId));
    for (const fact of facts.filter((f) => requiresReview.has(f.revisionId) && f.subject.kind !== 'file' && f.subject.kind !== 'section'))
      await review.decide(expert, sent.assignmentId, { subject: fact.subject, outcome: 'verified', comment: null });
    for (const fact of facts.filter((f) => requiresReview.has(f.revisionId) && f.subject.kind === 'section'))
      await review.decide(expert, sent.assignmentId, { subject: fact.subject, outcome: 'verified', comment: null });
    await review.submitResult(expert, sent.assignmentId);
  }
  async function green(g: Fixture, result: 'green' | 'red' = 'green') {
    const current = await diligence.read({ actor: expert }, g.profile);
    await diligence.override({ actor: expert }, g.profile, {
      result,
      comment: null,
      reportFileId: null,
      expectedUpdatedAt: current.record?.updatedAt ?? null,
    });
  }
  async function addSurvey(g: Fixture, expiresOn: string | null = null, visitStartedOn = '2020-01-01') {
    // Scanned fixture metadata proves the query boundary; bytes/scanner behavior has its own real HTTP suites.
    const [file] = await db
      .insert(s.fileObject)
      .values({ organizationId: g.org, purpose: 'site_survey_report', dataClass: 'c_imbc' })
      .returning();
    await db.insert(s.fileVersion).values({
      fileObjectId: file!.id,
      versionNumber: 1,
      originalName: 'signed.pdf',
      byteSize: 1,
      declaredMediaType: 'application/pdf',
      detectedMediaType: 'application/pdf',
      checksum: 'fixture',
      storageKey: randomUUID(),
      storageVerifiedAt: sql`now()`,
      uploadedBy: expert.id,
    });
    return surveys.create(
      expert,
      g.profile,
      {
        visitStartedOn,
        visitEndedOn: null,
        result: 'yes',
        expiresOn,
        comment: null,
        reportFileId: file!.id,
      },
      randomUUID(),
    );
  }
  /** OPR-01: a red result takes the profile out of the catalogue projection. */
  const red = (g: Fixture) => green(g, 'red');
  return { db, expert, boss, verify, green, red, addSurvey, close: () => boss.stop() };
}
