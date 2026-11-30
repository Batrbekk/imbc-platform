import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import {
  loadPrototypeSnapshot,
  reconcilePrototypeSnapshot,
  reconciliationCsv,
  snapshotSha256,
} from './modules/adata/prototype-snapshot-loader.js';
import { parsePrototypeSnapshot, prototypeSnapshotErrorCount } from './modules/adata/prototype-snapshot.js';

const USAGE = 'Expected: parse SNAPSHOT | reconcile SNAPSHOT CSV_OUT | load SNAPSHOT CSV_OUT (load and reconcile need DATABASE_URL)';

/**
 * Operator runbook CLI for the analyst's Adata snapshot of 27.11.2026 (IMBC-07, MIG-09/10). Never calls Adata.
 * Output is numbers only: the snapshot holds personal data (directors, founders, beneficiaries). Values go only to
 * the CSV path the operator passes.
 */
export async function adataSnapshotCli(args: string[]) {
  const [command, file, csv] = args;
  if (!command || !file || !['parse', 'reconcile', 'load'].includes(command) || args.length !== (command === 'parse' ? 2 : 3))
    throw new Error(USAGE);
  const input = await readFile(file);
  const parsed = parsePrototypeSnapshot(input);
  const errors = prototypeSnapshotErrorCount(parsed.stats);
  const result: Record<string, unknown> = { snapshotSha256: snapshotSha256(input), parse: { ...parsed.stats, errorCount: errors } };
  if (command === 'parse') return result;
  // A partial parse is not loaded: fix the input first. Nothing is written.
  if (errors) throw new Error('Snapshot has parse errors; nothing written');
  if (!process.env.DATABASE_URL) throw new Error(USAGE);
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    // Against the analyst's draft (origin='migration'), so the comparison does not depend on the load order.
    const reconciliation = await reconcilePrototypeSnapshot(pool, parsed.reports);
    await writeFile(csv!, reconciliationCsv(reconciliation.rows), { mode: 0o600 });
    result.reconciliation = reconciliation.summary;
    if (command === 'load') result.load = await loadPrototypeSnapshot(pool, parsed.reports, result.snapshotSha256 as string);
    return result;
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    console.log(JSON.stringify(await adataSnapshotCli(process.argv.slice(2)), null, 1));
  } catch (error) {
    // Source values and connection details are withheld; only our own fixed messages are printed.
    const own = error instanceof Error && (error.message === USAGE || error.message.startsWith('Snapshot has parse errors'));
    console.error(own ? error.message : 'Adata snapshot command failed. Source data and connection details withheld.');
    process.exitCode = 1;
  }
}
