import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { z } from 'zod';
import { AuditService } from './common/audit.service.js';
import * as schema from './database/schema/index.js';
import type { AuthUser } from './modules/auth/auth.types.js';
import { InitialImportService } from './modules/initial-import/initial-import.service.js';
import { PdfMappingService } from './modules/initial-import/pdf-mapping.service.js';
import type { SourceKind } from './modules/initial-import/workbook.js';

/** Operator runbook CLI, never a recurring import endpoint. Secrets and source rows are not printed. */
export async function initialMigrationCli(args: string[]) {
  const [command, actorId, kindOrBatch, file] = args;
  if (!command || !z.uuid().safeParse(actorId).success || !process.env.DATABASE_URL)
    throw new Error('Expected DATABASE_URL and stage|apply|dry-run ACTOR_ID KIND_OR_BATCH [SOURCE_OR_PINS_FILE]');
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    const actor = (
      await pool.query<AuthUser>(
        `select a.id,a.email,a.full_name as "fullName",a.role,a.organization_id as "organizationId",o.type as "organizationType",a.locale
   from user_accounts a join organizations o on o.id=a.organization_id where a.id=$1 and a.state='active'`,
        [actorId],
      )
    ).rows[0];
    if (!actor) throw new Error('Current active migration actor required');
    const imports = new InitialImportService(pool, new AuditService(drizzle(pool, { schema, casing: 'snake_case' })));
    if (command === 'stage' && file && ['manufacturer', 'lps'].includes(kindOrBatch ?? '') && args.length === 4) {
      const result = await imports.stage(actor, kindOrBatch as SourceKind, basename(file), await readFile(file));
      return result;
    }
    if (command === 'dry-run' && kindOrBatch && args.length === 3) return await imports.dryRun(actor, kindOrBatch);
    if (command === 'stage-pdf-map' && kindOrBatch && file && args.length === 4)
      return await new PdfMappingService(imports).stage(actor, kindOrBatch, basename(file), await readFile(file));
    if (command === 'apply' && kindOrBatch && file && args.length === 4) {
      const pins = z
        .strictObject({
          sourceSha256: z.string().regex(/^[0-9a-f]{64}$/),
          sealId: z.uuid(),
          acceptanceId: z.uuid(),
          manifestSha256: z.string().regex(/^[0-9a-f]{64}$/),
        })
        .parse(JSON.parse(await readFile(file, 'utf8')));
      return await imports.apply(actor, kindOrBatch, pins);
    }
    throw new Error('Invalid initial migration command');
  } finally {
    await pool.end();
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    console.log(JSON.stringify(await initialMigrationCli(process.argv.slice(2))));
  } catch {
    console.error(
      'Initial migration refused or failed. Inspect restricted audit and row review; source data and connection details withheld.',
    );
    process.exitCode = 1;
  }
}
