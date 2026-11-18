import 'reflect-metadata';
import { pathToFileURL } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { databaseErrorSummary } from '../database/pg-errors.js';
import * as schema from '../database/schema/index.js';
import { reconcileFilePublications } from '../modules/site-survey/file-publication-reconciliation.service.js';

/** Reconcile current projections after file transfer/final migration, without starting queues or mail. */
export async function runFilePublicationReconciliation(): Promise<void> {
  const connectionString = process.env.FILE_PUBLICATION_DATABASE_URL;
  if (!connectionString) throw new Error('FILE_PUBLICATION_DATABASE_URL is required');
  const pool = new pg.Pool({ connectionString, max: 2, application_name: 'imbc-file-publication-reconciliation' });
  try {
    const result = await reconcileFilePublications(drizzle(pool, { schema, casing: 'snake_case' }));
    process.stdout.write(`${JSON.stringify({ status: 'ok', ...result })}\n`);
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void runFilePublicationReconciliation().catch((error: unknown) => {
    process.stderr.write(
      `${JSON.stringify({ status: 'fail', error: databaseErrorSummary(error) ?? { name: error instanceof Error ? error.name : 'Error' } })}\n`,
    );
    process.exitCode = 1;
  });
}
