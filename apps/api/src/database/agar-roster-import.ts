/** Owner-operated AGAR roster import. Nothing from the web app or worker invokes it. */
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseString } from '@fast-csv/parse';
import { AGAR_PROGRAM_STATUSES } from '@imbc/contracts';
import pg from 'pg';

const maxBytes = 4 * 1024 * 1024,
  maxRows = 20_000;
type Entry = { row: number; bin: string; year: number; status: string; source: string };
class Validation extends Error {
  readonly reason: string;
  readonly row?: number;
  constructor(reason: string, row?: number) {
    super(reason);
    this.reason = reason;
    this.row = row;
  }
}

export async function readRoster(bytes: Buffer): Promise<Entry[]> {
  if (bytes.length === 0 || bytes.length > maxBytes) throw new Validation('file_size');
  let contents: string;
  try {
    contents = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Validation('invalid_utf8');
  }
  const rows: Entry[] = [],
    seen = new Set<string>();
  let physicalLine = 0,
    hasHeader = false;
  const validHeader = (fields: string[]) =>
    fields.length === 4 &&
    ['bin,year,status,source', 'бин,год,статус,источник'].includes(
      fields.map((value) => value.trim().toLowerCase()).join(','),
    );
  async function fieldsOnLine(line: string, delimiter: string) {
    try {
      for await (const fields of parseString(line, {
        headers: false,
        ignoreEmpty: true,
        trim: true,
        delimiter,
      }) as AsyncIterable<string[]>)
        return fields;
      return [];
    } catch {
      throw new Validation('invalid_csv', physicalLine);
    }
  }
  // OPR-04: no roster field permits embedded line breaks. Parse each physical line independently
  // so a malformed quote in a later row cannot discard the parser's earlier buffered records.
  for (const [record] of contents.matchAll(/[^\r\n]*(?:\r\n|\n|\r|$)/g)) {
    physicalLine++;
    const line = record.replace(/(?:\r\n|\n|\r)$/, '');
    if (!line.trim()) continue;
    if (!hasHeader && line.includes(';')) {
      let candidate: string[] = [];
      try {
        candidate = await fieldsOnLine(line, ';');
      } catch {
        /* A comma-delimited field may contain semicolons. */
      }
      if (validHeader(candidate)) throw new Validation('use_comma_delimiter', physicalLine);
    }
    const fields = await fieldsOnLine(line, ',');
    if (!fields.length) continue;
    if (!hasHeader) {
      if (!validHeader(fields)) throw new Validation('invalid_header', physicalLine);
      hasHeader = true;
      continue;
    }
    const [bin, year, status, source] = fields;
    if (
      rows.length === maxRows ||
      fields.length !== 4 ||
      !bin ||
      !/^\d{12}$/.test(bin) ||
      !year ||
      !/^[2-9]\d{3}$/.test(year) ||
      !status ||
      !AGAR_PROGRAM_STATUSES.some((value) => value === status) ||
      !source ||
      source.length > 512 ||
      /[\u0000-\u001f\u007f]/.test(source)
    )
      throw new Validation('invalid_row', physicalLine);
    const key = year + ':' + bin;
    if (seen.has(key)) throw new Validation('duplicate_bin_year', physicalLine);
    seen.add(key);
    rows.push({ row: physicalLine, bin, year: Number(year), status, source });
  }
  if (!rows.length) throw new Validation('no_rows');
  return rows;
}

// Match against the same published projection as the portal, including withdrawal checks. A draft
// or withdrawn BIN cannot be distinguished from a missing BIN in the report.
const matchInput = `
  select i.*, m.profile_id, r.status as previous_status, r.source_reference as previous_source,
    case when m.profile_id is null then 'unmatched' when r.profile_id is null then 'inserted'
         when (r.status,r.source_reference) is distinct from (i.status,i.source) then 'updated'
         else 'unchanged' end as change
  from jsonb_to_recordset($1::jsonb) i(row int, bin text, year smallint, status text, source text)
  left join lateral (select c.profile_id from public.catalog_visible c
    where c.bin=i.bin and public.catalog_projection_current(c.profile_id)) m on true
  left join public.agar_program_participant r on r.program_year=i.year and r.profile_id=m.profile_id
`;
type Result = {
  inserted: number;
  updated: number;
  unchanged: number;
  unmatched: { row: number; bin: string; year: number }[];
};
async function importRoster(client: pg.Client, rows: Entry[], digest: string, apply: boolean) {
  const input = JSON.stringify(rows);
  await client.query('begin isolation level serializable ' + (apply ? 'read write' : 'read only'));
  try {
    await client.query('set local search_path = pg_catalog, public, pg_temp');
    await client.query("set local lock_timeout='5s'");
    await client.query("set local statement_timeout='60s'");
    const identity = await client.query<{ owner: boolean }>(`select current_user=pg_get_userbyid(d.datdba)
      and pg_has_role(current_user,c.relowner,'USAGE') as owner
      from pg_database d cross join pg_class c where d.datname=current_database()
        and c.oid='public.agar_program_participant'::regclass`);
    if (!identity.rows[0]?.owner) throw new Validation('database_owner_required');
    if (apply) await client.query('lock table public.agar_program_participant in share row exclusive mode nowait');
    const plan = (
      await client.query<Result>(
        `with matched as (${matchInput})
      select count(*) filter(where change='inserted')::int as inserted,
             count(*) filter(where change='updated')::int as updated,
             count(*) filter(where change='unchanged')::int as unchanged,
             coalesce(jsonb_agg(jsonb_build_object('row',row,'bin',bin,'year',year) order by row)
               filter(where change='unmatched'),'[]'::jsonb) as unmatched from matched`,
        [input],
      )
    ).rows[0]!;
    // OP-01 / OPR-04: report absent visible participants only for years represented in the file.
    // If a profile has no current publication, do not expose its BIN or claim it is absent.
    const reconciliation = apply
      ? {}
      : (
          await client.query<{
            missingFromFile: { year: number; bin: string; status: string }[];
            unverifiable: { year: number; count: number }[];
          }>(
            `
      with input as materialized (select bin,year from jsonb_to_recordset($1::jsonb) i(bin text,year smallint)),
      existing as materialized (
        select r.program_year as year, c.bin, r.status
        from public.agar_program_participant r left join public.catalog_visible c
          on c.profile_id=r.profile_id and public.catalog_projection_current(c.profile_id)
        where r.program_year in (select year from input)
      )
      select coalesce((select jsonb_agg(jsonb_build_object('year',e.year,'bin',e.bin,'status',e.status) order by e.year,e.bin)
        from existing e where e.bin is not null and not exists (select 1 from input i where i.year=e.year and i.bin=e.bin)), '[]'::jsonb) as "missingFromFile",
        coalesce((select jsonb_agg(jsonb_build_object('year',h.year,'count',h.n) order by h.year)
          from (select year,count(*)::int as n from existing where bin is null group by year) h), '[]'::jsonb) as unverifiable`,
            [input],
          )
        ).rows[0]!;
    const safe = plan.unmatched.length === 0;
    if (apply && safe && (plan.inserted || plan.updated)) {
      const changes = await client.query(
        `with matched as materialized (${matchInput}),
        changed as (insert into public.agar_program_participant as target (profile_id,program_year,status,source_reference)
          select profile_id,year,status,source from matched where change in ('inserted','updated') order by year,profile_id
          on conflict (program_year,profile_id) do update set status=excluded.status,source_reference=excluded.source_reference,updated_at=now()
          where (target.status,target.source_reference) is distinct from (excluded.status,excluded.source_reference)
          returning profile_id,program_year)
        insert into public.audit_entries(action,object_type,object_id,outcome,diff)
          select 'agar.program_roster.imported','agar_program_participant',m.year::text||':'||m.profile_id::text,'ok',
            jsonb_build_object('operation',m.change,'before',case when m.change='updated' then
              jsonb_build_object('status',m.previous_status,'sourceSha256',encode(sha256(convert_to(m.previous_source,'UTF8')),'hex')) end,
              'after',jsonb_build_object('status',m.status,'sourceSha256',encode(sha256(convert_to(m.source,'UTF8')),'hex')),'inputSha256',$2::text,
              'databaseRole',current_user,'sessionRole',session_user)
          from matched m join changed c on c.profile_id=m.profile_id and c.program_year=m.year`,
        [input, digest],
      );
      if (changes.rowCount !== plan.inserted + plan.updated) throw new Validation('concurrent_import_retry');
    }
    await client.query(safe && apply ? 'commit' : 'rollback');
    return { applied: apply && safe, ...plan, ...reconciliation };
  } catch (error) {
    await client.query('rollback');
    // OPR-04: a conflicting owner run must be retried from a new transaction and fresh plan.
    if (apply && error instanceof Error && 'code' in error && ['55P03', '40001', '40P01'].includes(String(error.code)))
      throw new Validation('concurrent_import_retry');
    throw error;
  }
}

async function run(argv: string[]) {
  if (
    argv.length !== 4 ||
    !['--check', '--apply'].includes(argv[0]!) ||
    argv[1] !== '--database' ||
    !/^[A-Za-z_][A-Za-z0-9_-]{0,62}$/.test(argv[2]!)
  )
    throw new Validation('usage: --check|--apply --database NAME file.csv');
  const f = await open(argv[3]!, 'r');
  let bytes: Buffer;
  try {
    const stat = await f.stat();
    if (!stat.isFile() || stat.size > maxBytes) throw new Validation('file_size');
    bytes = await f.readFile();
  } finally {
    await f.close();
  }
  const rows = await readRoster(bytes);
  const client = new pg.Client({
    database: argv[2]!,
    application_name: 'imbc-agar-owner-import',
    connectionTimeoutMillis: 10000,
  });
  try {
    await client.connect();
    const report = await importRoster(
      client,
      rows,
      createHash('sha256').update(bytes).digest('hex'),
      argv[0] === '--apply',
    );
    console.log(JSON.stringify(report));
    if (report.unmatched.length) process.exitCode = 2;
  } finally {
    await client.end();
  }
}
// OPR-04: Node may resolve the entry module while leaving the invoked symlink in argv[1].
// Older supported runtimes have no import.meta.main. Comparing real paths also honors --preserve-symlinks-main.
function isCliEntry(path: string | undefined): boolean {
  if (!path) return false;
  try {
    return realpathSync(path) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  } // A library caller may have no filesystem entry (for example, node -).
}
if (isCliEntry(process.argv[1])) {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major === undefined || minor === undefined || major < 22 || (major === 22 && minor < 12)) {
    console.log(JSON.stringify({ applied: false, error: 'unsupported_node_version', required: '>=22.12' }));
    process.exitCode = 2;
  } else
    run(process.argv.slice(2)).catch((err: unknown) => {
      // Driver errors can include connection details and user-supplied text. Never print them.
      const code =
        typeof err === 'object' && err !== null && 'code' in err && /^[A-Z0-9]{5}$/.test(String(err.code))
          ? String(err.code)
          : undefined;
      console.log(
        JSON.stringify({
          applied: false,
          error: err instanceof Validation ? err.reason : 'operation_failed',
          row: err instanceof Validation ? err.row : undefined,
          code,
        }),
      );
      process.exitCode = 2;
    });
}
