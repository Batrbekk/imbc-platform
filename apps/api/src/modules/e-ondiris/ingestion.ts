import type pg from 'pg';
import { checkBin } from '@imbc/contracts';
import type { EOndirisCapture } from './capture.js';
import {
  E_ONDIRIS_CLEARABLE_KEY_FIELDS,
  E_ONDIRIS_ISSUE_CODES,
  eOndirisClearedKeyMatches,
  eOndirisContentHash,
  eOndirisRecordKey,
  eOndirisScopeHash,
  eOndirisValueShape,
  parseEOndirisRows,
  summarizeEOndirisIssues,
  type EOndirisFacts,
  type EOndirisNormalizedRecord,
} from './normalization.js';

export interface EOndirisSnapshot {
  id: string;
  facts: EOndirisFacts;
  contentHash: string;
  pulledAt: Date;
  isCurrent: boolean;
}
export interface EOndirisActor {
  userId: string | null;
  organizationId: string | null;
}
export type EOndirisIngestionResult =
  | {
      kind: 'accepted';
      bin: string;
      changed: { registrationNumber: string; beforeId: string | null; afterId: string }[];
      inserted: number;
      /** Records that lost a key field and stand for a current record of their registration: kept as is. */
      held?: number;
    }
  | { kind: 'replay' | 'stale' | 'conflict' | 'provenance_conflict'; bin: string };
type State = { accepted_observed_at: Date; accepted_scope_hash: string; provenance: string };

const columns = [
  'bin',
  'registration_number',
  'legal_name',
  'place_name',
  'production_address',
  'website',
  'phone',
  'email',
  'product_name',
  'production_capacity',
  'tn_ved_code',
  'kpved_code',
  'kpved_name',
  'enstru_code',
  'enstru_name',
  'in_country_value_share',
  'included_on',
  'active',
  'content_hash',
  'pulled_at',
  'is_current',
] as const;
function values(f: EOndirisFacts, hash: string, observedAt: Date): unknown[] {
  return [
    f.bin,
    f.registrationNumber,
    f.legalName,
    f.placeName,
    f.productionAddress,
    f.website,
    f.phone,
    f.email,
    f.productName,
    f.productionCapacity,
    f.tnVedCode,
    f.kpvedCode,
    f.kpvedName,
    f.enstruCode,
    f.enstruName,
    f.inCountryValueShare,
    f.includedOn,
    f.active,
    hash,
    observedAt,
    false,
  ];
}
type Stored = Record<(typeof columns)[number], unknown> & {
  id: string;
  bin: string;
  registration_number: string;
  content_hash: string;
  pulled_at: Date;
  is_current: boolean;
};
const facts = (r: Stored): EOndirisFacts => ({
  bin: r.bin,
  registrationNumber: r.registration_number,
  legalName: r.legal_name as string | null,
  placeName: r.place_name as string | null,
  productionAddress: r.production_address as string | null,
  website: r.website as string | null,
  phone: r.phone as string | null,
  email: r.email as string | null,
  productName: r.product_name as string | null,
  productionCapacity: r.production_capacity as string | null,
  tnVedCode: r.tn_ved_code as string | null,
  kpvedCode: r.kpved_code as string | null,
  kpvedName: r.kpved_name as string | null,
  enstruCode: r.enstru_code as string | null,
  enstruName: r.enstru_name as string | null,
  inCountryValueShare: r.in_country_value_share as string | null,
  includedOn:
    r.included_on instanceof Date ? r.included_on.toISOString().slice(0, 10) : (r.included_on as string | null),
  active: r.active as boolean | null,
});
const chunks = <T>(rows: readonly T[], size = 1000): T[][] => {
  const result: T[][] = [];
  for (let i = 0; i < rows.length; i += size) result.push(rows.slice(i, i + size));
  return result;
};

export class EOndirisStorageError extends Error {
  constructor(readonly databaseCode: string | null) {
    super('e-Ondiris storage transaction failed');
    this.name = 'EOndirisStorageError';
  }
}

function validateNormalized(capture: EOndirisCapture): boolean {
  if (
    typeof capture.bin !== 'string' ||
    !/^\d{12}$/.test(capture.bin) ||
    !checkBin(capture.bin).valid ||
    !['synthetic', 'recorded', 'provider'].includes(capture.provenance)
  )
    return false;
  const parsed = parseEOndirisRows(
    capture.records.map(({ facts: f }) => ({
      bin_iin: f.bin,
      registration_number: f.registrationNumber,
      company_name: f.legalName,
      region_kato: f.placeName,
      production_address: f.productionAddress,
      website: f.website,
      phone: f.phone,
      email: f.email,
      product_name: f.productName,
      production_capacity: f.productionCapacity,
      tnved_code_10: f.tnVedCode,
      kpved_code: f.kpvedCode,
      kpved_name: f.kpvedName,
      enstru_code: f.enstruCode,
      enstru_name: f.enstruName,
      dvc_percent: f.inCountryValueShare,
      registry_inclusion_date: f.includedOn,
      is_active: f.active,
    })),
    capture.bin,
  );
  return (
    parsed.kind === 'valid' &&
    parsed.skipped.length === 0 &&
    parsed.cleared.length === 0 &&
    parsed.records.length === capture.records.length &&
    eOndirisScopeHash(parsed.records) === capture.scopeHash
  );
}

/** Skipped/cleared metadata reaches the journal only as known codes, safe field names and shapes, never values. */
function validIssues(list: unknown): boolean {
  return (
    list === undefined ||
    (Array.isArray(list) &&
      list.every(
        (issue: unknown) =>
          issue !== null &&
          typeof issue === 'object' &&
          'row' in issue &&
          'field' in issue &&
          'code' in issue &&
          (issue.row === null ||
            (typeof issue.row === 'number' && Number.isSafeInteger(issue.row) && issue.row >= 0)) &&
          typeof issue.field === 'string' &&
          /^[a-z0-9_.]{1,64}$/.test(issue.field) &&
          (E_ONDIRIS_ISSUE_CODES as readonly unknown[]).includes(issue.code) &&
          (!('shape' in issue) ||
            issue.shape === undefined ||
            (typeof issue.shape === 'string' && eOndirisValueShape(issue.shape) === issue.shape)),
      ))
  );
}

/** A cleared key field is a known one and is empty in the facts. */
const validClearedKey = (r: EOndirisNormalizedRecord): boolean =>
  r.clearedKey === undefined ||
  (Array.isArray(r.clearedKey) &&
    r.clearedKey.length > 0 &&
    r.clearedKey.every(
      (field) =>
        E_ONDIRIS_CLEARABLE_KEY_FIELDS.includes(field) &&
        (field === 'tnved_code_10' ? r.facts.tnVedCode : r.facts.productName) === null,
    ));

/**
 * One accepted capture represents ALL observed rows for a BIN, never one page or one registration. Rows skipped by
 * normalization (owner decision 06.12.2026, MAN-25) are observed but not accepted: their keys are simply not in
 * `records`, and the absence rule below keeps whatever record of that key is current.
 */
export class EOndirisSnapshotStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly options: { allowSynthetic?: boolean } = {},
  ) {}

  async current(bin: string): Promise<EOndirisSnapshot[]> {
    const result = await this.pool.query<Stored>(
      'SELECT r.*, r.included_on::text AS included_on FROM e_ondiris_record r WHERE bin=$1 AND is_current ORDER BY registration_number',
      [bin],
    );
    return result.rows.map((r) => ({
      id: r.id,
      facts: facts(r),
      contentHash: r.content_hash,
      pulledAt: r.pulled_at,
      isCurrent: r.is_current,
    }));
  }

  /** Own transaction. The callback may atomically write an outbox, but ingestion never publishes or edits a profile. */
  async ingest(
    input: EOndirisCapture,
    actor: EOndirisActor = { userId: null, organizationId: null },
    accepted?: (client: pg.PoolClient, result: Extract<EOndirisIngestionResult, { kind: 'accepted' }>) => Promise<void>,
  ): Promise<EOndirisIngestionResult> {
    // The caller cannot alter a validated payload while this asynchronous transaction waits for a lock.
    const capture = structuredClone(input);
    if (capture.provenance === 'synthetic' && !this.options.allowSynthetic)
      throw new Error('Synthetic e-Ondiris capture is disabled');
    if (
      capture.provider !== 'e-ondiris' ||
      capture.coverage !== 'all_observed_bin_rows' ||
      !(capture.observedAt instanceof Date) ||
      !Number.isFinite(capture.observedAt.getTime()) ||
      capture.records.some((r) => r.facts.bin !== capture.bin || r.contentHash !== eOndirisContentHash(r.facts)) ||
      capture.scopeHash !== eOndirisScopeHash(capture.records) ||
      new Set(capture.records.map((r) => eOndirisRecordKey(r.facts))).size !== capture.records.length ||
      !validIssues(capture.skipped) ||
      !validIssues(capture.cleared) ||
      !capture.records.every(validClearedKey) ||
      !validateNormalized(capture)
    )
      throw new Error('Invalid normalized e-Ondiris capture');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Serialize a BIN including its first insert (a missing watermark has no row to lock).
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('e-ondiris:bin:' || $1, 0))", [capture.bin]);
      const state = (
        await client.query<State>('SELECT * FROM e_ondiris_sync_scope WHERE bin=$1 FOR UPDATE', [capture.bin])
      ).rows[0];
      let rejected: Exclude<EOndirisIngestionResult['kind'], 'accepted'> | null = null;
      if (state?.provenance !== undefined && state.provenance !== capture.provenance) rejected = 'provenance_conflict';
      else if (state && state.accepted_observed_at.getTime() > capture.observedAt.getTime()) rejected = 'stale';
      else if (state && state.accepted_observed_at.getTime() === capture.observedAt.getTime())
        rejected = state.accepted_scope_hash === capture.scopeHash ? 'replay' : 'conflict';
      if (rejected !== null) {
        await client.query('COMMIT');
        return { kind: rejected, bin: capture.bin };
      }
      const current = (
        await client.query<Stored>('SELECT * FROM e_ondiris_record WHERE bin=$1 AND is_current FOR UPDATE', [
          capture.bin,
        ])
      ).rows;
      // Record key (owner decision 06.12.2026): registration + TN VED + product name, as in parseEOndirisRows.
      const old = new Map(current.map((r) => [eOndirisRecordKey(facts(r)), r]));
      // Owner rule 07.12.2026: a record that lost its TN VED or name today stands for the current record of its
      // registration that agrees on the other key fields. That record stays as it is; no second line (MAN-25).
      const currentFacts = capture.records.some((r) => r.clearedKey) ? current.map(facts) : [];
      const records = capture.records.filter(
        (r) =>
          r.clearedKey === undefined ||
          old.has(eOndirisRecordKey(r.facts)) ||
          !currentFacts.some((other) => eOndirisClearedKeyMatches(r, other)),
      );
      const held = capture.records.length - records.length;
      // Parameter count stays below PostgreSQL's 65,535 limit; neither N+1 reads nor per-row writes.
      let inserted = 0;
      for (const batch of chunks(records)) {
        const params = batch.flatMap((r) => values(r.facts, r.contentHash, capture.observedAt));
        const tuples = batch
          .map((_, i) => `(${columns.map((__, j) => `$${i * columns.length + j + 1}`).join(',')})`)
          .join(',');
        const result = await client.query(
          `INSERT INTO e_ondiris_record (${columns.join(',')}) VALUES ${tuples}
          ON CONFLICT (bin, registration_number, content_hash) DO NOTHING`,
          params,
        );
        inserted += result.rowCount ?? 0;
      }
      const chosen = new Map<string, Stored>();
      for (const batch of chunks(records)) {
        const keys = batch.map((r) => ({ registration: r.facts.registrationNumber, hash: r.contentHash }));
        const selected = await client.query<Stored>(
          `SELECT r.*, r.included_on::text AS included_on FROM e_ondiris_record r JOIN
          jsonb_to_recordset($2::jsonb) AS k(registration text, hash text)
          ON r.registration_number=k.registration AND r.content_hash=k.hash WHERE r.bin=$1`,
          [capture.bin, JSON.stringify(keys)],
        );
        for (const r of selected.rows) chosen.set(JSON.stringify([r.registration_number, r.content_hash]), r);
      }
      const changed = records.flatMap((r) => {
        const next = chosen.get(JSON.stringify([r.facts.registrationNumber, r.contentHash]));
        if (!next) throw new Error('Missing immutable e-Ondiris version');
        const before = old.get(eOndirisRecordKey(r.facts));
        return before?.id === next.id
          ? []
          : [{ registrationNumber: r.facts.registrationNumber, beforeId: before?.id ?? null, afterId: next.id }];
      });
      for (const batch of chunks(changed)) {
        // Only the replaced version of the same record: sibling products under one registration stay current.
        await client.query(
          'UPDATE e_ondiris_record SET is_current=false WHERE bin=$1 AND id=ANY($2::uuid[]) AND is_current',
          [capture.bin, batch.flatMap((r) => (r.beforeId === null ? [] : [r.beforeId]))],
        );
        await client.query('UPDATE e_ondiris_record SET is_current=true WHERE id=ANY($1::uuid[])', [
          batch.map((r) => r.afterId),
        ]);
      }
      // Missing records are retained. No completeness/absence inference, deletion, or invented inactive state.
      // This also covers a row skipped today (MAN-25): its key keeps the current record until a valid row replaces it.
      await client.query(
        `INSERT INTO e_ondiris_sync_scope(bin, accepted_observed_at, accepted_scope_hash, provenance) VALUES($1,$2,$3,$4)
        ON CONFLICT(bin) DO UPDATE SET accepted_observed_at=EXCLUDED.accepted_observed_at, accepted_scope_hash=EXCLUDED.accepted_scope_hash`,
        [capture.bin, capture.observedAt, capture.scopeHash, capture.provenance],
      );
      await client.query(
        `INSERT INTO audit_entries(user_id, organization_id, action, object_type, object_id, diff)
        VALUES($1,$2,'e_ondiris.scope.accepted','e_ondiris_sync_scope',$3,$4::jsonb)`,
        [
          actor.userId,
          actor.organizationId,
          capture.bin,
          JSON.stringify({
            actor: actor.userId ? 'user' : 'system',
            provider: 'e-ondiris',
            provenance: capture.provenance,
            before: state
              ? { observedAt: state.accepted_observed_at.toISOString(), scopeHash: state.accepted_scope_hash }
              : null,
            after: { observedAt: capture.observedAt.toISOString(), scopeHash: capture.scopeHash },
            changed,
            inserted,
            // Codes and shapes only (MAN-25): which rows were skipped and which fields emptied, never their values.
            ...(capture.skipped?.length
              ? {
                  skippedRows: summarizeEOndirisIssues(capture.skipped).rows,
                  skippedReasons: summarizeEOndirisIssues(capture.skipped).reasons,
                }
              : {}),
            ...(capture.cleared?.length
              ? {
                  clearedFields: capture.cleared.length,
                  clearedReasons: summarizeEOndirisIssues(capture.cleared).reasons,
                }
              : {}),
            ...(held > 0 ? { held } : {}),
          }),
        ],
      );
      const result: Extract<EOndirisIngestionResult, { kind: 'accepted' }> = {
        kind: 'accepted',
        bin: capture.bin,
        changed,
        inserted,
        ...(held > 0 ? { held } : {}),
      };
      if (accepted) await accepted(client, result);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      // PostgreSQL error DETAIL can contain a business row. Never attach the raw error/cause.
      const code =
        error !== null &&
        typeof error === 'object' &&
        'code' in error &&
        typeof error.code === 'string' &&
        /^[A-Z0-9]{5}$/.test(error.code)
          ? error.code
          : null;
      throw new EOndirisStorageError(code);
    } finally {
      client.release();
    }
  }
}
