import { checkBin } from '@imbc/contracts';
import { Logger } from '@nestjs/common';
import type pg from 'pg';
import { QUEUES, type EOndirisProfileReadJob } from '../../jobs/queues.js';
import {
  UnconfiguredEOndirisConnector,
  type EOndirisCapture,
  type EOndirisCaptureResult,
  type EOndirisConnector,
} from './capture.js';
import { EOndirisSnapshotStore, type EOndirisIngestionResult } from './ingestion.js';
import { eOndirisIssueReason, summarizeEOndirisIssues } from './normalization.js';
import { requestEOndirisProfileRefresh } from './profile-outbox.js';
import { EOndirisProfileRefreshService } from './profile-refresh.service.js';

export const E_ONDIRIS_QUEUES = { daily: QUEUES.eOndirisDaily, refresh: QUEUES.eOndirisProfileRefresh } as const;
export const E_ONDIRIS_DAILY_SCHEDULE = { queue: E_ONDIRIS_QUEUES.daily, cron: '0 4 * * *' } as const;
export type EOndirisFeedResult =
  | { kind: 'received'; captures: EOndirisCapture[] }
  | Extract<EOndirisCaptureResult, { kind: 'unavailable' | 'quarantined' }>;
/**
 * Either one fully assembled feed (`pull`) or a per-BIN walk (`walk`): registry-front has no "changed since"
 * delta, so the daily copy walks the platform's manufacturer BINs, one complete capture per BIN (EXT-02).
 */
export interface EOndirisFeedConnector {
  configured: boolean;
  pull?(signal?: AbortSignal): Promise<EOndirisFeedResult>;
  walk?(signal?: AbortSignal): AsyncIterable<EOndirisCaptureResult>;
}

/** Operational counters only: no BIN, row, company name or contact (pg-boss output and logs). */
export interface EOndirisDailyResult {
  state: 'disabled' | 'unavailable' | 'quarantined' | 'processed';
  accepted: number;
  rejected: number;
  /** Per-BIN walk only. */
  bins?: number;
  changed?: number;
  quarantined?: number;
  unavailable?: number;
  failed?: number;
  /** Per-BIN walk: how many BINs were quarantined per `field/code` (codes only, never values; MAN-25). */
  quarantineReasons?: Record<string, number>;
  /** Per-BIN walk: rows skipped in BINs that were read (owner decision 06.12.2026), and rows per `field/code`. */
  skippedRows?: number;
  skippedReasons?: Record<string, number>;
  /** Per-BIN walk: optional fields emptied in kept rows (owner rule 07.12.2026), and fields per `field/code`. */
  clearedFields?: number;
  clearedReasons?: Record<string, number>;
  /** Per-BIN walk: records that lost a key field and stand for a current record, which stays as it is. */
  held?: number;
}

const addReasons = (into: Record<string, number>, from: Record<string, number>) => {
  for (const [reason, n] of Object.entries(from)) into[reason] = (into[reason] ?? 0) + n;
};
const nonEmpty = <K extends string>(key: K, reasons: Record<string, number>) =>
  (Object.keys(reasons).length > 0 ? { [key]: reasons } : {}) as Partial<Record<K, Record<string, number>>>;

/**
 * Manufacturer BINs of the platform, as the module reads them elsewhere (organization BIN joined to its profile).
 * A deleted organization or an archived profile is not read. Invalid BINs never reach the connector.
 */
export async function eOndirisManufacturerBins(pool: pg.Pool): Promise<string[]> {
  const { rows } = await pool.query<{ bin: string }>(
    `SELECT DISTINCT o.bin FROM organizations o JOIN manufacturer_profile p ON p.organization_id=o.id
    WHERE o.type='manufacturer' AND o.bin ~ '^[0-9]{12}$'
      AND NOT EXISTS (SELECT 1 FROM admin_organization_deletion x WHERE x.organization_id=o.id)
      AND NOT EXISTS (SELECT 1 FROM admin_registry_state r WHERE r.profile_id=p.id AND r.archived)
    ORDER BY o.bin`,
  );
  return rows.map((row) => row.bin).filter((bin) => checkBin(bin).valid);
}

/**
 * Daily walk over registry-front (EXT-02): sequential, one complete capture per BIN; a failed BIN yields
 * `unavailable` and the walk continues. Pace and retries live in the shared connector.
 */
export class EOndirisRegistryFeed implements EOndirisFeedConnector {
  readonly configured = true;
  constructor(
    private readonly connector: EOndirisConnector,
    private readonly bins: () => Promise<string[]>,
  ) {}

  async *walk(signal?: AbortSignal): AsyncIterable<EOndirisCaptureResult> {
    for (const bin of await this.bins()) {
      if (signal?.aborted) return;
      try {
        yield await this.connector.pull(bin, signal);
      } catch {
        yield { kind: 'unavailable', reason: 'transport_error' };
      }
    }
  }
}

/** Daily pull: the profile reads again only when the pull changed that BIN (MAN-25). */
async function requestRefreshWhenChanged(
  client: pg.PoolClient,
  result: Extract<EOndirisIngestionResult, { kind: 'accepted' }>,
): Promise<void> {
  if (result.changed.length > 0) await requestEOndirisProfileRefresh(client, result);
}

interface PendingProfileRefresh {
  bin: string;
  requested_observed_at: string;
  requested_scope_hash: string;
  last_attempt_at: string | null;
}

/** There is no approved upstream access/coverage/observation protocol. Never report an empty successful daily copy. */
export class DisabledEOndirisFeedConnector implements EOndirisFeedConnector {
  readonly configured = false;
  async pull(): Promise<EOndirisFeedResult> {
    return { kind: 'unavailable', reason: 'access_not_configured' };
  }
}

/** Workers return only operational counts/status; no raw source body or manufacturer contacts in pg-boss output. */
export class EOndirisWorker {
  private readonly logger = new Logger('EOndirisWorker');

  constructor(
    private readonly pool: pg.Pool,
    private readonly connector: EOndirisFeedConnector,
    private readonly store: EOndirisSnapshotStore,
    private readonly profiles: EOndirisProfileRefreshService,
    /** Single-BIN read when a profile is created (MAN-25); off by default, like the daily feed. */
    private readonly reader: EOndirisConnector = new UnconfiguredEOndirisConnector(),
  ) {}

  async daily(signal?: AbortSignal): Promise<EOndirisDailyResult> {
    if (!this.connector.configured) return { state: 'disabled', accepted: 0, rejected: 0 };
    if (this.connector.walk) return this.walk(this.connector.walk.bind(this.connector), signal);
    if (!this.connector.pull) return { state: 'disabled', accepted: 0, rejected: 0 };
    let feed: EOndirisFeedResult;
    try {
      feed = await this.connector.pull(signal);
    } catch {
      return { state: 'unavailable', accepted: 0, rejected: 0 };
    }
    if (feed.kind !== 'received') return { state: feed.kind, accepted: 0, rejected: 0 };
    // One assembled feed has one scope per BIN; never accept independent pages at the same observation time.
    if (new Set(feed.captures.map((capture) => capture.bin)).size !== feed.captures.length)
      return { state: 'quarantined', accepted: 0, rejected: 0 };
    let accepted = 0,
      rejected = 0;
    for (const capture of [...feed.captures].sort((a, b) => a.bin.localeCompare(b.bin, 'en'))) {
      const result = await this.store.ingest(capture, undefined, requestEOndirisProfileRefresh);
      if (result.kind === 'accepted') accepted++;
      else rejected++;
    }
    return { state: 'processed', accepted, rejected };
  }

  /** One capture per BIN, ingested as soon as it is read; one BIN's failure never stops the others (EXT-02). */
  private async walk(
    walk: (signal?: AbortSignal) => AsyncIterable<EOndirisCaptureResult>,
    signal?: AbortSignal,
  ): Promise<EOndirisDailyResult> {
    const counts = {
      bins: 0,
      accepted: 0,
      changed: 0,
      rejected: 0,
      quarantined: 0,
      unavailable: 0,
      failed: 0,
      skippedRows: 0,
      clearedFields: 0,
      held: 0,
    };
    const quarantineReasons: Record<string, number> = {};
    const skippedReasons: Record<string, number> = {};
    const clearedReasons: Record<string, number> = {};
    try {
      for await (const result of walk(signal)) {
        counts.bins++;
        if (result.kind === 'quarantined') {
          counts.quarantined++;
          for (const reason of new Set(result.issues.map(eOndirisIssueReason)))
            quarantineReasons[reason] = (quarantineReasons[reason] ?? 0) + 1;
        } else if (result.kind === 'unavailable') counts.unavailable++;
        else {
          // Rows were skipped/fields emptied in what was read, whatever ingestion then decides (MAN-25).
          const skipped = summarizeEOndirisIssues(result.capture.skipped ?? []);
          counts.skippedRows += skipped.rows;
          addReasons(skippedReasons, skipped.reasons);
          counts.clearedFields += result.capture.cleared?.length ?? 0;
          addReasons(clearedReasons, summarizeEOndirisIssues(result.capture.cleared ?? []).reasons);
          try {
            const ingested = await this.store.ingest(result.capture, undefined, requestRefreshWhenChanged);
            if (ingested.kind !== 'accepted') counts.rejected++;
            else {
              counts.accepted++;
              if (ingested.changed.length > 0) counts.changed++;
              counts.held += ingested.held ?? 0;
            }
          } catch {
            // EOndirisStorageError carries only SQLSTATE; nothing of the row is logged or returned.
            counts.failed++;
          }
        }
      }
    } catch {
      // The BIN list itself could not be read: nothing was observed, nothing is a finding (MAN-25).
      this.logger.warn('e-Ondiris daily copy: manufacturer BIN list unavailable');
      return { state: 'unavailable', ...counts };
    }
    const state = counts.bins > 0 && counts.unavailable === counts.bins ? 'unavailable' : 'processed';
    const json = (key: string, reasons: Record<string, number>) =>
      Object.keys(reasons).length > 0 ? ` ${key}=${JSON.stringify(reasons)}` : '';
    // One line per run: counters, reason codes and value shapes only; never a BIN, a value or a name.
    this.logger.log(
      `e-Ondiris daily copy: ${state}, bins=${counts.bins} accepted=${counts.accepted} changed=${counts.changed} ` +
        `rejected=${counts.rejected} quarantined=${counts.quarantined} unavailable=${counts.unavailable} failed=${counts.failed} ` +
        `skippedRows=${counts.skippedRows} clearedFields=${counts.clearedFields} held=${counts.held}` +
        json('reasons', quarantineReasons) +
        json('skippedReasons', skippedReasons) +
        json('clearedReasons', clearedReasons),
    );
    return {
      state,
      ...counts,
      ...nonEmpty('quarantineReasons', quarantineReasons),
      ...nonEmpty('skippedReasons', skippedReasons),
      ...nonEmpty('clearedReasons', clearedReasons),
    };
  }

  /**
   * MAN-25: "reads … when the profile is created". One registry read for the new profile's BIN, applied to the
   * profile through the existing outbox (`e_ondiris_profile_refresh`). The job carries only the profile id.
   * A transport failure throws a bare error so pg-boss retries; the daily walk covers the BIN anyway.
   */
  async readProfile({ profileId }: EOndirisProfileReadJob): Promise<{ state: string }> {
    if (typeof profileId !== 'string' || !/^[0-9a-f-]{36}$/i.test(profileId)) return { state: 'skipped' };
    const { rows } = await this.pool.query<{ bin: string | null; organization_id: string }>(
      `SELECT o.bin,p.organization_id FROM manufacturer_profile p
      JOIN organizations o ON o.id=p.organization_id AND o.type='manufacturer' WHERE p.id=$1`,
      [profileId],
    );
    const target = rows[0];
    if (!target?.bin || !/^\d{12}$/.test(target.bin) || !checkBin(target.bin).valid) return { state: 'skipped' };
    const result = await this.reader.pull(target.bin);
    if (result.kind === 'unavailable') {
      if (result.reason === 'access_not_configured') return { state: 'disabled' };
      throw new Error(`e-Ondiris profile read unavailable (${result.reason})`);
    }
    if (result.kind === 'quarantined') return { state: 'quarantined' };
    const ingested = await this.store.ingest(
      result.capture,
      { userId: null, organizationId: target.organization_id },
      // A new profile needs the copy even when the BIN's facts did not change since the last daily pull.
      requestEOndirisProfileRefresh,
    );
    // A concurrent daily pull may already hold a newer observation of an unchanged BIN (stale/replay): the new
    // profile still needs that accepted copy, so ask the outbox for it from the accepted scope.
    if (ingested.kind === 'replay' || ingested.kind === 'stale') await this.requestFromAcceptedScope(target.bin);
    return { state: ingested.kind };
  }

  private async requestFromAcceptedScope(bin: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO e_ondiris_profile_refresh(bin,requested_observed_at,requested_scope_hash)
      SELECT bin,accepted_observed_at,accepted_scope_hash FROM e_ondiris_sync_scope WHERE bin=$1
      ON CONFLICT(bin) DO UPDATE SET requested_observed_at=EXCLUDED.requested_observed_at,
        requested_scope_hash=EXCLUDED.requested_scope_hash,state='pending',last_attempt_at=NULL`,
      [bin],
    );
  }

  /** Recovery scan for the transactional outbox. Duplicate workers are safe under profile/BIN serialization. */
  async refreshPending(
    limit = 25,
  ): Promise<{ processed: number; deferred: number; ambiguous: number; failed: number }> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('Invalid source refresh batch size');
    const { rows } = await this.pool.query<PendingProfileRefresh>(
      `SELECT bin,requested_observed_at::text,requested_scope_hash,last_attempt_at::text FROM e_ondiris_profile_refresh
      WHERE state IN ('pending','deferred','ambiguous') AND (last_attempt_at IS NULL OR last_attempt_at<now()-interval '30 seconds')
      ORDER BY e_ondiris_profile_refresh.last_attempt_at ASC NULLS FIRST,bin LIMIT $1`,
      [limit],
    );
    let processed = 0,
      deferred = 0,
      ambiguous = 0,
      failed = 0;
    for (const request of rows) {
      try {
        const result = await this.profiles.applyBin(request.bin);
        if (result.kind === 'deferred') deferred++;
        else if (result.kind === 'ambiguous') ambiguous++;
        else processed++;
      } catch {
        // applyBin rolls back the entire COW transaction. A blocked file or one bad BIN must
        // not interrupt unrelated profiles. No error body, source contact or storage key is emitted.
        failed++;
        await this.retryFailedRequest(request);
      }
    }
    return { processed, deferred, ambiguous, failed };
  }

  /** Stamp only the selected request; a newer source capture or another completed attempt wins. */
  private async retryFailedRequest(request: PendingProfileRefresh): Promise<void> {
    let client: pg.PoolClient | undefined;
    let discard = false;
    try {
      client = await this.pool.connect();
      await client.query('BEGIN');
      await client.query("SET LOCAL lock_timeout='2s'");
      await client.query("SET LOCAL statement_timeout='5s'");
      await client.query(
        `UPDATE e_ondiris_profile_refresh
        SET state='deferred',attempt_count=attempt_count+1,last_attempt_at=now()
        WHERE bin=$1 AND requested_observed_at=$2 AND requested_scope_hash=$3
          AND last_attempt_at IS NOT DISTINCT FROM $4::timestamptz
          AND state IN ('pending','deferred','ambiguous')`,
        [request.bin, request.requested_observed_at, request.requested_scope_hash, request.last_attempt_at],
      );
      await client.query('COMMIT');
    } catch {
      // A failed retry stamp leaves the original request retryable. It never acknowledges
      // applied source facts or cancels the remaining batch when the database recovers.
      if (client) {
        try {
          await client.query('ROLLBACK');
        } catch {
          discard = true;
        }
      }
    } finally {
      client?.release(discard);
    }
  }
}
