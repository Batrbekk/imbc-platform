import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import {
  agarRosterErrorCode,
  applyAgarRoster,
  parseAgarStatusRules,
  planAgarRoster,
} from './modules/initial-import/agar-roster-workbook.js';
import { applyImportEnrichment, planImportEnrichment } from './modules/initial-import/import-enrichment.js';
import {
  ASSESSMENT_PICKS,
  ASSESSMENT_SCALES,
  DEFAULT_ASSESSMENT_RULES,
  applyAssessment,
  assessmentErrorCode,
  planAssessment,
  type AssessmentPick,
  type AssessmentRules,
  type AssessmentScale,
} from './modules/initial-import/imbc-assessment-workbook.js';
import { applyImportRetype, planImportRetype } from './modules/initial-import/commodity-retype.js';
import { applyLpsRegions, planLpsRegions } from './modules/initial-import/lps-region-fill.js';

export const IMPORT_ENRICH_MODES = ['plan', 'apply'] as const;
export type ImportEnrichMode = (typeof IMPORT_ENRICH_MODES)[number];
export const IMPORT_ENRICH_USAGE =
  'Expected: plan | apply | retype plan | retype apply | lps-regions plan | lps-regions apply' +
  ' | agar-roster plan|apply [--year YYYY] [--book FILE.xlsx] [--map RULES.json] [--prune]' +
  ' | assessment plan|apply [--book FILE.xlsx] [--column AA] [--scale fraction|percent] [--pick latest_visit|max|min]' +
  ' (DATABASE_URL required)';
/** Further one-off fixes of the same import, each with its own plan and apply. */
export const IMPORT_ENRICH_SUBCOMMANDS = ['retype', 'lps-regions', 'agar-roster', 'assessment'] as const;
export type ImportEnrichSubcommand = (typeof IMPORT_ENRICH_SUBCOMMANDS)[number];
/** `agar-roster` only: programme year, workbook file instead of import_row, status rules file, removal of absent rows. */
export type AgarRosterFlags = { year?: number; book?: string; map?: string; prune?: boolean };
/**
 * `assessment` only (B12 от 03.12.2026): workbook file instead of import_row and the parameters IMBC's answers change —
 * the column that is the assessment, its scale and the rule for a company with several values.
 */
export type AssessmentFlags = { book?: string; column?: string; scale?: AssessmentScale; pick?: AssessmentPick };
export type ImportEnrichCommand = {
  command: 'enrich' | ImportEnrichSubcommand;
  mode: ImportEnrichMode;
  flags?: AgarRosterFlags | AssessmentFlags;
};

/** `--book FILE`, `--column XX`, `--scale fraction|percent`, `--pick latest_visit|max|min`, each at most once. */
export function parseAssessmentFlags(args: readonly string[]): AssessmentFlags {
  const flags: AssessmentFlags = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!,
      value = args[i + 1];
    if (flag === '--book' && flags.book === undefined && value && !value.startsWith('--')) flags.book = args[++i]!;
    else if (flag === '--column' && flags.column === undefined && /^[A-Z]{1,3}$/.test(value ?? '')) flags.column = args[++i]!;
    else if (flag === '--scale' && flags.scale === undefined && (ASSESSMENT_SCALES as readonly string[]).includes(value ?? ''))
      flags.scale = args[++i] as AssessmentScale;
    else if (flag === '--pick' && flags.pick === undefined && (ASSESSMENT_PICKS as readonly string[]).includes(value ?? ''))
      flags.pick = args[++i] as AssessmentPick;
    else throw new Error(IMPORT_ENRICH_USAGE);
  }
  return flags;
}

/** `--year YYYY`, `--book FILE`, `--map FILE`, `--prune`, each at most once; anything else is refused. */
export function parseAgarRosterFlags(args: readonly string[]): AgarRosterFlags {
  const flags: AgarRosterFlags = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    if (flag === '--prune' && flags.prune === undefined) flags.prune = true;
    else if (flag === '--year' && flags.year === undefined && /^[2-9]\d{3}$/.test(args[i + 1] ?? ''))
      flags.year = Number(args[++i]);
    else if ((flag === '--book' || flag === '--map') && flags[flag.slice(2) as 'book' | 'map'] === undefined && args[i + 1] && !args[i + 1]!.startsWith('--'))
      flags[flag.slice(2) as 'book' | 'map'] = args[++i]!;
    else throw new Error(IMPORT_ENRICH_USAGE);
  }
  return flags;
}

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
 * imported LPS projects from the workbook's Region column (lps-region-fill.ts); `agar-roster plan|apply` — the AGAR/CDP
 * programme roster from column AF of the analyst's workbook (agar-roster-workbook.ts, run as the roster table owner);
 * `assessment plan|apply` — the historical IMBC assessment from column AA of the analyst's workbook
 * (imbc-assessment-workbook.ts, run as the imbc_assessment table owner). Anything else is refused.
 */
export function parseImportEnrichCommand(args: readonly string[]): ImportEnrichCommand {
  const [first, ...rest] = args;
  if (first === 'agar-roster') {
    const [mode, ...flags] = rest;
    return { command: first, mode: parseImportEnrichMode(mode === undefined ? [] : [mode]), flags: parseAgarRosterFlags(flags) };
  }
  if (first === 'assessment') {
    const [mode, ...flags] = rest;
    return { command: first, mode: parseImportEnrichMode(mode === undefined ? [] : [mode]), flags: parseAssessmentFlags(flags) };
  }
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
  const { command, mode, flags } = parseImportEnrichCommand(args);
  if (!env.DATABASE_URL) throw new Error(IMPORT_ENRICH_USAGE);
  // agar-roster and assessment: files are read before any connection, so a wrong path or rule file touches nothing.
  const agar = command === 'agar-roster' ? (flags as AgarRosterFlags | undefined) : undefined;
  const roster =
    command === 'agar-roster'
      ? {
          year: agar?.year,
          prune: agar?.prune,
          book: agar?.book ? await readFile(agar.book) : undefined,
          rules: agar?.map ? parseAgarStatusRules(JSON.parse(await readFile(agar.map, 'utf8'))) : undefined,
        }
      : undefined;
  const scored = command === 'assessment' ? (flags as AssessmentFlags | undefined) : undefined;
  const assessment =
    command === 'assessment'
      ? {
          book: scored?.book ? await readFile(scored.book) : undefined,
          rules: {
            ...DEFAULT_ASSESSMENT_RULES,
            ...(scored?.column ? { column: scored.column } : {}),
            ...(scored?.scale ? { scale: scored.scale } : {}),
            ...(scored?.pick ? { pick: scored.pick } : {}),
          } satisfies AssessmentRules,
        }
      : undefined;
  const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 2 });
  try {
    if (roster) return mode === 'plan' ? await planAgarRoster(pool, roster) : await applyAgarRoster(pool, roster);
    if (assessment) return mode === 'plan' ? await planAssessment(pool, assessment) : await applyAssessment(pool, assessment);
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
    const code = agarRosterErrorCode(error) ?? assessmentErrorCode(error);
    console.error(
      error instanceof Error && error.message === IMPORT_ENRICH_USAGE
        ? error.message
        : code
          ? `Import enrichment command refused: ${code}.`
          : 'Import enrichment command failed. Profile data and connection details withheld.',
    );
    process.exitCode = 1;
  }
}
