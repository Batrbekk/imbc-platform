// Offline rehearsal for the actual one-time initial import. Never connects to a DB or invokes apply.
import { createHash } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
import { createReadStream } from 'node:fs';
const [kind, workbook, plans, issueFile] = process.argv.slice(2);
if (!['manufacturer', 'lps'].includes(kind) || !workbook || !plans || process.argv.length > 6) {
  console.error(
    'Usage: node scripts/import/check-source-plans.mjs manufacturer|lps original.xlsx row_plans.jsonl [private-issues.jsonl]',
  );
  process.exit(2);
}
const root = process.env.IMBC_PREFLIGHT_API_DIST
  ? pathToFileURL(resolve(process.env.IMBC_PREFLIGHT_API_DIST) + '/')
  : new URL('../../apps/api/dist/', import.meta.url);
const { readInitialWorkbook } = await import(new URL('modules/initial-import/workbook.js', root));
const { rowPlanSchema, validateRowPlan, validateResolvedRows } = await import(
  new URL('modules/initial-import/import-plan.js', root)
);
const bounded = async (file, limit) => {
  const x = await stat(file);
  if (!x.isFile() || x.size > limit) throw Error('input_size');
};
const contextFor = (code, raw, plan) => {
  if (code === 'migration_nonempty_column_omitted')
    return plan.columnDecisions
      .filter(
        (d) =>
          d.disposition === 'empty' &&
          raw.cells.some(
            (c) => c.address === d.column + raw.row && c.value !== null && c.value !== undefined && c.value !== '',
          ),
      )
      .map((d) => d.column + raw.row)
      .join(';');
  if (code === 'migration_unresolved_outcome')
    return plan.columnDecisions
      .filter((d) => d.disposition === 'unresolved')
      .map((d) => d.column + raw.row)
      .join(';');
  if (code === 'migration_kind_scope') return 'request.plan.' + (kind === 'lps' ? 'lps' : 'manufacturer');
  return undefined;
};
const counts = {},
  issues = [],
  outcomes = { imported: 0, flagged: 0, rejected: 0 };
const issue = (row, code, path) => {
  counts[code] = (counts[code] ?? 0) + 1;
  issues.push({ row, code, ...(path ? { path } : {}) });
};
let result;
try {
  await bounded(workbook, 16 * 1024 * 1024);
  await bounded(plans, 64 * 1024 * 1024);
  const source = await readInitialWorkbook(await readFile(workbook), kind),
    raw = new Map(source.rows.map((x) => [x.row, x])),
    seen = new Set(),
    good = [],
    hash = createHash('sha256');
  const stream = createReadStream(plans);
  stream.on('data', (x) => hash.update(x));
  let n = 0,
    declaredBinsDifferent = 0,
    expectedSupersession = 0;
  const id = '00000000-0000-4000-8000-000000000001'; // validateResolvedRows only uses source content, never identity material.
  for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    if (++n > 2000) throw Error('row_limit');
    let envelope;
    try {
      envelope = JSON.parse(line);
    } catch {
      issue(null, 'json_syntax');
      continue;
    }
    const row = envelope?.excelRow,
      sourceRow = raw.get(row);
    if (!Number.isSafeInteger(row) || !sourceRow) {
      issue(Number.isSafeInteger(row) ? row : null, 'source_row_missing');
      continue;
    }
    if (seen.has(row)) {
      issue(row, 'duplicate_plan');
      continue;
    }
    seen.add(row);
    const req = envelope?.request;
    if (
      !req ||
      Object.keys(req).sort().join(',') !== 'plan,supersedesId' ||
      (req.supersedesId !== null && !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(req.supersedesId))
    ) {
      issue(row, 'resolution_envelope');
      continue;
    }
    if (req.supersedesId) expectedSupersession++;
    if (kind === 'manufacturer' && 'bin' in envelope && envelope.bin !== sourceRow.bin) declaredBinsDifferent++;
    const parsed = rowPlanSchema.safeParse(req.plan);
    if (!parsed.success) {
      for (const i of parsed.error.issues)
        issue(row, 'plan_' + i.code, i.path.map((p) => (typeof p === 'number' ? '[]' : p)).join('.'));
      continue;
    }
    outcomes[parsed.data.outcome]++;
    try {
      validateRowPlan(kind, sourceRow, parsed.data);
    } catch (e) {
      issue(row, e.code ?? 'row_invalid', contextFor(e.code, sourceRow, parsed.data));
      continue;
    }
    good.push({ id, raw: sourceRow, row, resolutionId: id, plan: parsed.data });
  }
  for (const row of raw.keys()) if (!seen.has(row)) issue(row, 'missing_plan');
  let complete = issues.length === 0;
  if (good.length) {
    try {
      validateResolvedRows(kind, good);
    } catch (e) {
      // Attribute cross-row disagreements using the same canonical validator. Do not expose the business keys.
      const grouped = new Map();
      for (const v of good) {
        const keys =
          v.plan.outcome === 'rejected'
            ? []
            : kind === 'manufacturer'
              ? [v.plan.manufacturer.company.bin]
              : Array.from(new Set(v.plan.lps.map((x) => x.companyKey)));
        for (const k of keys) {
          if (!grouped.has(k)) grouped.set(k, []);
          grouped.get(k).push(v);
        }
      }
      let located = false;
      for (const group of grouped.values())
        if (group.length > 1) {
          try {
            validateResolvedRows(kind, group);
          } catch (groupError) {
            located = true;
            const numbers = group.map((v) => v.row).sort((a, b) => a - b);
            issue(null, groupError.code ?? 'batch_invalid', 'excelRows:' + numbers.join(';'));
          }
        }
      if (!located) issue(null, e.code ?? 'batch_invalid');
      complete = false;
    }
  }
  result = {
    kind,
    sourceSha256: source.sha256,
    plansSha256: hash.digest('hex'),
    sourceRows: raw.size,
    planRows: n,
    individuallyValid: good.length,
    uniqueRowsSeen: seen.size,
    outcomes,
    declaredBinsDifferent,
    expectedSupersession,
    issuesByCode: counts,
    rowsWithIssues: new Set(issues.filter((x) => x.row !== null).map((x) => x.row)).size,
    complete,
    mode: 'offline_no_writes',
  };
  if (issueFile)
    await writeFile(issueFile, issues.map((x) => JSON.stringify(x)).join('\n') + (issues.length ? '\n' : ''), {
      flag: 'wx',
      mode: 0o600,
    });
  if (!complete) process.exitCode = 1;
} catch (error) {
  result = {
    kind,
    error: /^(row_limit|input_size|migration_source_invalid)$/.test(error.code ?? error.message)
      ? (error.code ?? error.message)
      : 'preflight_failed',
    mode: 'offline_no_writes',
  };
  process.exitCode = 2;
}
console.log(JSON.stringify(result));
