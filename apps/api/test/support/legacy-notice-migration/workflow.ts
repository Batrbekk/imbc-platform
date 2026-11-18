import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import type pg from 'pg';
import { AuditService } from './apps/api/src/common/audit.service.js';
import type { Database } from './apps/api/src/database/database.module.js';
import * as schema from './apps/api/src/database/schema/index.js';
import type { AuthUser } from './apps/api/src/modules/auth/auth.types.js';
import { SiteSurveyService } from './apps/api/src/modules/site-survey/site-survey.service.js';
import { SiteSurveyPublicationService } from './apps/api/src/modules/site-survey/site-survey-publication.service.js';
import { siteSurveyRecordViewSchema } from './packages/contracts/src/site-survey.js';

/** Actual pinned Main41 writer and v1 contracts on schema29/30. No scanner, mail or worker is started. */
export async function createLegacyNoticeWorkflow(pool: pg.Pool) {
  const db = drizzle(pool, { schema, casing: 'snake_case' }) as Database;
  const imbc = (await db.select().from(schema.organizations).where(eq(schema.organizations.type, 'imbc')))[0]!;
  const [account] = await db.insert(schema.userAccounts).values({
    organizationId: imbc.id, role: 'expert', state: 'active', email: `${randomUUID()}@legacy-notice.local`,
  }).returning();
  const expert: AuthUser = {
    id: account!.id, organizationId: imbc.id, organizationType: 'imbc', role: 'expert',
    email: account!.email, fullName: null, locale: 'en',
  };
  const surveys = new SiteSurveyService(pool, new AuditService(db), new SiteSurveyPublicationService());
  return {
    async addSurvey(g: { profile: string; org: string }) {
      const [file] = await db.insert(schema.fileObject).values({
        organizationId: g.org, purpose: 'site_survey_report', dataClass: 'c_imbc',
      }).returning();
      await db.insert(schema.fileVersion).values({
        fileObjectId: file!.id, versionNumber: 1, originalName: 'signed.pdf', byteSize: 1,
        declaredMediaType: 'application/pdf', detectedMediaType: 'application/pdf', checksum: 'fixture',
        storageKey: randomUUID(), scanState: 'passed', uploadedBy: expert.id,
      });
      return siteSurveyRecordViewSchema.parse(await surveys.create(expert, g.profile, {
        visitStartedOn: '2020-01-01', visitEndedOn: null, result: 'yes', expiresOn: null,
        comment: null, reportFileId: file!.id,
      }, randomUUID()));
    },
    async close() { /* No worker, PgBoss process or provider is started by this historical writer. */ },
  };
}
