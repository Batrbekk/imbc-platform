import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { verifyNativeCohort } from './native-cohort.js';
import { closeNativePool, trackNativePool } from './native-peer-drain.js';

/** Give the real posting transactions, competing workers and pg-boss one fresh physical database per test.
 * The template is the already migrated, otherwise unused database of this *disposable SMTP cohort*.
 * No environment URL is changed; other native suites continue using their guarded database.
 */
export async function openSurveyNoticeCase(template: pg.Pool, role: string, applicationName: string) {
  const cohort = await verifyNativeCohort(template, true);
  if (cohort.mode !== 'smtp' || cohort.database !== 'imbc_auth_test')
    throw new Error('A disposable SMTP cohort is required for a survey case');
  const database = 'survey_case_' + randomUUID().replaceAll('-', '');
  const dest = pg.escapeIdentifier(database), source = pg.escapeIdentifier(cohort.database);
  const marker = 'imbc-native-survey:' + cohort.nonce + ':' + database;
  await template.query(`CREATE DATABASE ${dest} TEMPLATE ${source}`);
  await template.query(`COMMENT ON DATABASE ${dest} IS ${pg.escapeLiteral(marker)}`);
  const url = new URL(cohort.connectionString);
  url.pathname = '/' + database;
  const connectionString = url.toString();
  const pool = trackNativePool(new pg.Pool({ connectionString, max: 5, application_name: 'survey-notice-fixture' }));
  const appPool = trackNativePool(new pg.Pool({
    connectionString, options: `-c role=${role}`, max: 12, application_name: applicationName,
  }));

  async function close() {
    await Promise.all([closeNativePool(pool), closeNativePool(appPool)]);
    await verifyNativeCohort(template, true);
    const owned = await template.query(
      `select 1 from pg_database where datname=$1 and pg_get_userbyid(datdba)=current_user
        and shobj_description(oid,'pg_database')=$2`, [database, marker],
    );
    if (owned.rowCount !== 1) throw new Error('Refusing to remove an unrecognized survey database');
    // Do not force other connections out. The test must stop pg-boss and close both of its pools.
    await template.query(`DROP DATABASE ${dest}`);
  }
  return { pool, appPool, connectionString, close };
}
