import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { applyImportEnrichment, planImportEnrichment } from './modules/initial-import/import-enrichment.js';
import { applyImportRetype, planImportRetype } from './modules/initial-import/commodity-retype.js';
import { applyLpsRegions, planLpsRegions } from './modules/initial-import/lps-region-fill.js';

export const IMPORT_ENRICH_MODES = ['plan', 'apply'] as const;
export type ImportEnrichMode = (typeof IMPORT_ENRICH_MODES)[number];
export const IMPORT_ENRICH_USAGE =
  'Expected: plan | apply | retype plan | retype apply | lps-regions plan | lps-regions apply (DATABASE_URL required)';
/** Further one-off fixes of the same import, each with its own plan and apply. */
export const IMPORT_ENRICH_SUBCOMMANDS = ['retype', 'lps-regions'] as const;
export type ImportEnrichSubcommand = (typeof IMPORT_ENRICH_SUBCOMMANDS)[number];
export type ImportEnrichCommand = { command: 'enrich' | ImportEnrichSubcommand; mode: ImportEnrichMode };

/** Exactly one mode; nothing else is accepted, so a typo never reaches the database. */
export function parseImportEnrichMode(args: readonly string[]): ImportEnrichMode {
  const [mode] = args;
  if (args.length !== 1 || !(IMPORT_ENRICH_MODES as readonly string[]).includes(mode!))
    throw new Error(IMPORT_ENRICH_USAGE);
  return mode as ImportEnrichMode;
}

/**
 * `plan|apply` — region and group (import-enrichment.ts); `retype plan|apply` — the analyst's workbook commodity types
 * instead of the provisional «Other (Group X)» (commodity-retype.ts); `lps-regions plan|apply` — the region of the
 * imported LPS projects from the workbook's Region column (lps-region-fill.ts). Anything else is refused.
 */
export function parseImportEnrichCommand(args: readonly string[]): ImportEnrichCommand {
  const [first, ...rest] = args;
  if ((IMPORT_ENRICH_SUBCOMMANDS as readonly string[]).includes(first!))
    return { command: first as ImportEnrichSubcommand, mode: parseImportEnrichMode(rest) };
  return { command: 'enrich', mode: parseImportEnrichMode(args) };
}

/**
 * One-off stand command (MIG-09/10, MAN-11, MAN-23, owner's decision of 01.12.2026): fill the region and the commodity
 * group A–E of the test-published initial-import profiles from the analyst's workbook rows and the Adata legal address
 * already in the database. `plan` only reads. Output is numbers only: no BIN, name, address or value. No mail,
 * notification, queue job or news item is created (modules/initial-import/import-enrichment.ts).
 */
export async function importEnrichCli(args: readonly string[], env: NodeJS.ProcessEnv = process.env) {
  const { command, mode } = parseImportEnrichCommand(args);
  if (!env.DATABASE_URL) throw new Error(IMPORT_ENRICH_USAGE);
  const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 2 });
  try {
    if (command === 'retype') return mode === 'plan' ? await planImportRetype(pool) : await applyImportRetype(pool);
    if (command === 'lps-regions') return mode === 'plan' ? await planLpsRegions(pool) : await applyLpsRegions(pool);
    return mode === 'plan' ? await planImportEnrichment(pool) : await applyImportEnrichment(pool);
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    console.log(JSON.stringify(await importEnrichCli(process.argv.slice(2)), null, 1));
  } catch (error) {
    // Profile data and connection details are withheld; only our own fixed message is printed.
    console.error(
      error instanceof Error && error.message === IMPORT_ENRICH_USAGE
        ? error.message
        : 'Import enrichment command failed. Profile data and connection details withheld.',
    );
    process.exitCode = 1;
  }
}
