import { isDeepStrictEqual } from 'node:util';
import {
  ADATA_DILIGENCE_SCHEMA_SHA256,
  ADATA_PROTOTYPE_SNAPSHOT_SCHEMA_SHA256,
  PREVIOUS_ADATA_DILIGENCE_SCHEMA_SHA256,
  PRE_ADDRESS_ADATA_SCHEMA_SHA256, PRE_ADDRESS_PROTOTYPE_SHA256,
  InvalidAdataDiligenceData,
  normalizeAdataCompanyInfo,
} from './adata-normalizer.js';
import { DILIGENCE_CATALOG_VERSION, diligenceDefinition } from './catalog.js';
import { evaluatePreAddressDiligence, evaluateLegacyAdataDiligence, evaluateReceivedDiligence, type DiligenceEvidence, type DiligenceEvaluation, type DiligenceResult } from './scoring.js';

export type DiligenceSourceReceiptState = 'received' | 'no_answer' | 'unavailable' | 'modules_not_connected' | 'not_configured' | 'quota_exhausted' | 'malformed';
/** A separate immutable Class C packet. The worker stores Main prefill separately, never the raw report. */
export interface DiligenceSourceReceipt {
  state: DiligenceSourceReceiptState;
  evidence: readonly DiligenceEvidence[];
  automaticResult: DiligenceResult | null;
  schemaVersion: string;
  schemaSha256: string;
  isTestData: boolean;
}
export function unavailableDiligenceReceipt(state: Exclude<DiligenceSourceReceiptState, 'received'>, isTestData: boolean): DiligenceSourceReceipt {
  if (typeof isTestData !== 'boolean') throw new InvalidAdataDiligenceData('invalid_context');
  return { state, evidence: [], automaticResult: null, schemaVersion: DILIGENCE_CATALOG_VERSION, schemaSha256: ADATA_DILIGENCE_SCHEMA_SHA256, isTestData };
}
export function normalizedDiligenceReceipt(data: unknown, options: { bin: string; companyName: string; isTestData: boolean }): DiligenceSourceReceipt {
  try {
    const normalized = normalizeAdataCompanyInfo(data, options);
    return {
      state: normalized.evaluation === null ? 'no_answer' : 'received',
      evidence: normalized.evidence,
      automaticResult: normalized.evaluation?.automaticResult ?? null,
      schemaVersion: DILIGENCE_CATALOG_VERSION,
      schemaSha256: normalized.schemaSha256,
      isTestData: normalized.isTestData,
    };
  } catch (error) {
    if (error instanceof InvalidAdataDiligenceData) return unavailableDiligenceReceipt('malformed', options.isTestData);
    throw error;
  }
}

/** Repair only what the old rate-76 receipt actually contains; never reconstruct missing source fields. */
function currentAdataEvidence(evidence: readonly DiligenceEvidence[]): DiligenceEvidence[] {
  return evidence.flatMap(line => {
    if (line.catalogId === 'company_enterprise.14') return []; // Rate 76 did not establish suspension.
    if (line.catalogId !== 'company_enterprise.02' && line.catalogId !== 'company_enterprise.03') return [line];
    const period = line.period === 'first half of the source current year' ? 'first half (year unconfirmed)'
      : line.period === 'second half of the source current year' ? 'second half (year unconfirmed)' : undefined;
    const labels = period ? { period, checkName: `${diligenceDefinition(line.catalogId)!.title} — ${period}` } : {};
    if (line.kind === 'boolean' && line.value === false) {
      const { value: _value, recordedValue: _recordedValue, ...context } = line;
      return [{ ...context, ...labels, kind: 'no_answer' }];
    }
    return [{ ...line, ...labels }];
  });
}

/** Validate the stored evaluation with its source version, then derive the current marks from that same evidence. */
export function replayDiligenceSourceEvaluation(
  schemaSha256: string,
  evidence: readonly DiligenceEvidence[],
  stored: DiligenceEvaluation,
): { evaluation: DiligenceEvaluation | null; reclassified: boolean } {
  const legacy = schemaSha256 === PREVIOUS_ADATA_DILIGENCE_SCHEMA_SHA256;
  // The 27.11.2026 prototype snapshot is scored by the current rules, exactly like a current receipt.
  const preAddress = schemaSha256 === PRE_ADDRESS_ADATA_SCHEMA_SHA256 || schemaSha256 === PRE_ADDRESS_PROTOTYPE_SHA256;
  if (!legacy && !preAddress && schemaSha256 !== ADATA_DILIGENCE_SCHEMA_SHA256 && schemaSha256 !== ADATA_PROTOTYPE_SNAPSHOT_SCHEMA_SHA256)
    throw new Error('Unknown diligence source schema');
  const original = legacy ? evaluateLegacyAdataDiligence(evidence) : preAddress ? evaluatePreAddressDiligence(evidence) : evaluateReceivedDiligence(evidence);
  if (!original.checks.some(check => check.mark !== 'no_answer'))
    throw new Error('Received diligence snapshot has no answered checks');
  if (!isDeepStrictEqual(original, stored)) throw new Error('Stored diligence evaluation mismatch');
  if (!legacy && !preAddress) return { evaluation: original, reclassified: false };

  const current = evaluateReceivedDiligence(legacy ? currentAdataEvidence(evidence) : evidence);
  const evaluation = current.checks.some(check => check.mark !== 'no_answer') ? current : null;
  return { evaluation, reclassified: !isDeepStrictEqual(original, evaluation) };
}
