import type { CompletenessInput, SectionKind } from '@imbc/contracts';
import type { Database } from '../../database/database.module.js';
import type { z } from 'zod';

/** GEN-11: supplied by the locked own-profile lookup, never copied from an HTTP body. */
export interface SectionContext {
  profileId: string;
  organizationId: string;
  sectionId: string;
  revisionId: string;
  /** On freshness review, linked labels must come only from other verified revisions. */
  verifiedReview?: true;
  /** MAN-23 / NFR-06: the new certificate editor explicitly requests versioned product choices. */
  includeProductChoices?: true;
  /** Current product links explicitly removed by the same atomic own-profile edit (MAN-23/33). */
  detachingCertificates?: ReadonlySet<string>;
}

/** Registration order does not affect the seven-section overview (MAN-21, MAN-41). */
export const PROFILE_SECTION_HANDLERS = Symbol('PROFILE_SECTION_HANDLERS');

/**
 * MAN-40: parse returns the normalized strict write shape. editable returns that same shape,
 * so the core can identify a no-op before creating a working revision. read may additionally
 * include read-only source values. Handlers never commit their own transaction.
 */
export interface TypedSectionHandler<Write, Read> {
  readonly kind: SectionKind;
  readonly readSchema: z.ZodType<Read>;
  parse(input: unknown): Write;
  /** Expand-compatible fields may be absent in a previous editor; an explicit null still clears. */
  preserveOmitted?(input: Write, existing: Write): Write;
  editable(tx: Database, context: SectionContext): Promise<Write>;
  /** Local initial source pin only; the section core owns profile locks, metadata and complete system audit. */
  prepareInitialSource?(tx: Database, context: SectionContext): Promise<boolean>;
  /** An explicit clear of a first-read source prefill must be saved, even when persisted values are blank. */
  hasUnsavedPrefill?(tx: Database, context: SectionContext): Promise<boolean>;
  read(tx: Database, context: SectionContext): Promise<Read>;
  save(tx: Database, context: SectionContext, normalized: Write): Promise<void>;
  mandatoryInputs(tx: Database, context: SectionContext): Promise<CompletenessInput[]>;
  /** Current own-profile picker candidates, separate from an immutable section read. */
  readonly editorChoicesSchema?: z.ZodType<unknown>;
  editorChoices?(tx: Database, context: SectionContext): Promise<unknown>;
}

export type SectionHandler = TypedSectionHandler<unknown, unknown>;

/** Erases data types only at the registry boundary; parse and save always belong to one handler. */
export function defineSectionHandler<Write, Read>(handler: TypedSectionHandler<Write, Read>): SectionHandler {
  return {
    kind: handler.kind,
    readSchema: handler.readSchema,
    parse: (input) => handler.parse(input),
    preserveOmitted: handler.preserveOmitted ? (input, existing) => handler.preserveOmitted!(input as Write, existing as Write) : undefined,
    editable: (tx, context) => handler.editable(tx, context),
    prepareInitialSource: handler.prepareInitialSource
      ? (tx, context) => handler.prepareInitialSource!(tx, context)
      : undefined,
    hasUnsavedPrefill: handler.hasUnsavedPrefill ? (tx, context) => handler.hasUnsavedPrefill!(tx, context) : undefined,
    read: (tx, context) => handler.read(tx, context),
    save: (tx, context, normalized) => handler.save(tx, context, normalized as Write),
    mandatoryInputs: (tx, context) => handler.mandatoryInputs(tx, context),
    editorChoicesSchema: handler.editorChoicesSchema,
    editorChoices: handler.editorChoices ? (tx, context) => handler.editorChoices!(tx, context) : undefined,
  };
}
