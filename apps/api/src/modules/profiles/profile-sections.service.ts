import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  agarVerifiedProductChoicesSchema,
  certificatesWriteSchema,
  productsWriteSchema,
  displayCompleteness,
  ownProductsSchema,
  ownSectionsOverviewSchema,
  type ProfileFileHistory,
  profileFreshnessReviewSchema,
  profileCompleteness,
  SECTION_KINDS,
  sectionCompleteness,
  sectionReadSchema,
  type AgarVerifiedProductChoiceQuery,
  type OwnSectionsOverview,
  type SectionKind,
  type SectionOverview,
  type SectionRead,
  type SectionSaveInput,
} from '@imbc/contracts';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type pg from 'pg';
import { z, ZodError } from 'zod';
import { actorTransaction } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { ProblemException } from '../../common/problem.js';
import { parseResponse } from '../../common/response.js';
import { PG_POOL, type Database } from '../../database/database.module.js';
import { databaseErrorSummary } from '../../database/pg-errors.js';
import { manufacturerProfile, profileSection, sectionRevision } from '../../database/schema/index.js';
import type { AuthUser } from '../auth/auth.types.js';
import {
  ownProfile,
  OwnProfileDenied,
  ownRevisions,
  ownSections,
  profileIsLocked,
  selectedRevision,
  type StoredProfile,
  type StoredRevision,
  type StoredSection,
} from './profile-store.js';
import { copyRevisionContent, revisionContent } from './revision-copy.js';
import { PROFILE_SECTION_HANDLERS, type SectionContext, type SectionHandler } from './section-handler.js';
import { profileLocked, sectionFieldError, sectionChanged, sectionUnavailable, sectionValidationError } from './section-errors.js';
import { syncProfileCertificateSchedules } from '../freshness/freshness-hooks.js';
import { readProfileFileHistory, retainProfileFiles } from './profile-file-history.js';

interface OwnGraph {
  profile: StoredProfile;
  sections: StoredSection[];
  revisions: StoredRevision[];
}

/** MAN-40, DATA-01: one own-profile transaction covers normalized content, completeness, and full-value history. */
@Injectable()
export class ProfileSectionsService {
  private readonly logger = new Logger('ProfileSections');
  private readonly handlers = new Map<SectionKind, SectionHandler>();

  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
    @Optional() @Inject(PROFILE_SECTION_HANDLERS) handlers: readonly SectionHandler[] = [],
  ) {
    for (const handler of handlers) {
      if (!SECTION_KINDS.includes(handler.kind) || this.handlers.has(handler.kind))
        throw new Error('Invalid profile section handler registry');
      this.handlers.set(handler.kind, handler);
    }
  }

  async overview(actor: AuthUser, ip: string | null = null): Promise<OwnSectionsOverview> {
    return this.run(actor, 'profile.read', '/api/v1/profiles/own/sections', ip, async (tx, graph) => {
      await this.prepareInitialSources(tx, graph);
      return this.overviewIn(tx, graph);
    });
  }

  async read(actor: AuthUser, rawKind: string, ip: string | null = null): Promise<SectionRead<unknown>> {
    const kind = this.kind(rawKind);
    return this.run(actor, 'profile.read', '/api/v1/profiles/own/sections/:kind', ip, async (tx, graph) => {
      await this.prepareInitialSources(tx, graph);
      return this.readIn(tx, graph, kind);
    });
  }

  /** UPD-05: a draft does not replace the accepted revision shown for confirmation. */
  async readVerified(actor: AuthUser, rawKind: string, ip: string | null = null) {
    const kind = this.kind(rawKind);
    return this.run(actor, 'profile.read', '/api/v1/profiles/own/sections/:kind/verified', ip, async (tx, graph) => {
      if (graph.profile.status !== 'verified') throw sectionUnavailable();
      const section = await this.readIn(tx, graph, kind, 'verified');
      const { rows } = await tx.execute<{ generation: string }>(
        sql`select quarterly_view(${graph.profile.id}::uuid)->>'generation' as generation`,
      );
      return parseResponse(profileFreshnessReviewSchema, {
        accountId: actor.id, organizationId: graph.profile.organizationId, profileId: graph.profile.id,
        generation: rows[0]?.generation, section,
      }, 'верифицированный раздел своего профиля');
    });
  }

  /** IMBC-25: show only the verified own product facts needed to choose which line to request. */
  async readAgarProductChoices(actor: AuthUser, expected: AgarVerifiedProductChoiceQuery, ip: string | null = null) {
    return this.run(actor, 'profile.read', '/api/v1/profiles/own/sections/products/verified/agar-choices', ip, async (tx, graph) => {
      const eligibility = await tx.execute<{ allowed: boolean }>(sql`select
        public.manufacturer_portal_lifecycle(${graph.profile.id}::uuid,${graph.profile.organizationId}::uuid)
        in ('verified','pending_changes') as allowed`);
      if (!eligibility.rows[0]?.allowed) throw sectionUnavailable();
      const main = this.revision(graph, graph.sections.find(({ kind }) => kind === 'main_information'), 'verified');
      if (!main) throw sectionUnavailable();
      const section = parseResponse(ownProductsSchema, await this.readIn(tx, graph, 'products', 'verified'), 'own verified AGAR choices');
      if (!section.available) throw sectionUnavailable();
      const sites = new Map(section.data.relatedChoices?.sites.map((site) => [site.identityId, site]));
      const { expectedProfileId, ...reviewer } = expected;
      return parseResponse(agarVerifiedProductChoicesSchema, {
        reviewer, profileId: expectedProfileId, revisionId: section.revisionId, mainRevisionId: main.id,
        items: section.data.lines.map(({ identityId, nameEn, nameRu, tnVedCode, productionSiteIdentityId }) => {
          const site = sites.get(productionSiteIdentityId ?? '');
          return { productLineIdentityId: identityId, nameEn, nameRu, tnVedCode,
            site: site ? { city: site.city, address: site.address } : null };
        }),
      }, 'own AGAR product choices');
    }, expected);
  }

  async fileHistory(
    actor: AuthUser,
    rawKind: string,
    pagination: { offset: number; limit: number },
    ip: string | null = null,
  ): Promise<ProfileFileHistory> {
    const kind = this.kind(rawKind);
    return this.run(
      actor,
      'profile.read',
      '/api/v1/profiles/own/sections/:kind/files/history',
      ip,
      async (tx, graph) => {
        const section = graph.sections.find((item) => item.kind === kind);
        if (!section) throw sectionUnavailable();
        return readProfileFileHistory(tx, {
          profileId: graph.profile.id,
          sectionId: section.id,
          organizationId: graph.profile.organizationId,
          ...pagination,
        });
      },
    );
  }

  async editorChoices(actor: AuthUser, rawKind: string, ip: string | null = null, includeProductChoices = false): Promise<unknown> {
    const kind = this.kind(rawKind);
    return this.run(actor, 'profile.edit', '/api/v1/profiles/own/sections/:kind/choices', ip, async (tx, graph) => {
      await this.prepareInitialSources(tx, graph);
      if (profileIsLocked(graph.profile, graph.sections)) throw profileLocked();
      const handler = this.handlers.get(kind);
      const section = graph.sections.find((item) => item.kind === kind);
      const revision = section ? selectedRevision(section, graph.revisions) : null;
      if (!handler?.editorChoices || !handler.editorChoicesSchema || !section || !revision) throw sectionUnavailable();
      return parseResponse(
        handler.editorChoicesSchema,
        await handler.editorChoices(tx, { ...this.context(graph.profile, section, revision), ...(includeProductChoices ? { includeProductChoices: true as const } : {}) }),
        'варианты для редактирования раздела',
      );
    });
  }

  async save(
    actor: AuthUser,
    rawKind: string,
    input: SectionSaveInput<unknown>,
    ip: string | null = null,
  ): Promise<SectionRead<unknown>> {
    const kind = this.kind(rawKind);
    return this.run(actor, 'profile.edit', '/api/v1/profiles/own/sections/:kind', ip, async (tx, graph) => {
      // A cold pre-pin editor must reload with the materialized version, never reinterpret its NULL values.
      await this.prepareInitialSources(tx, graph);
      if (profileIsLocked(graph.profile, graph.sections)) throw profileLocked();
      if (kind !== 'certificates') {
        await this.saveIn(tx, graph, kind, input, actor, ip);
      } else {
        const { productLinkEdits, certificates } = certificatesWriteSchema.parse(input.data);
        if (!productLinkEdits) {
          await this.saveIn(tx, graph, kind, { ...input, data: { certificates } }, actor, ip);
        } else {
          // Links belong to products, not certificates. Both writes take the same own-profile
          // lock and use normal copy-on-write, audit, completeness and optimistic concurrency.
          const productSection = graph.sections.find(s => s.kind === 'products');
          const productRevision = productSection && selectedRevision(productSection, graph.revisions);
          const productsHandler = this.handlers.get('products');
          if (!productSection || !productRevision || !productsHandler) throw sectionUnavailable();
          if (productRevision.id !== productLinkEdits.revisionId || productRevision.editVersion !== productLinkEdits.editVersion)
            throw sectionChanged();
          const products = productsWriteSchema.parse(await productsHandler.editable(tx, this.context(graph.profile, productSection, productRevision)));
          const ownProducts = new Set(products.products.map(row => row.identityId));
          const targetCerts = new Map(certificates.map(row => [row.identityId,row]));
          const changes = new Map(productLinkEdits.changes.map(({ certificateId, productIds }) => [certificateId, new Set(productIds)]));
          const detaching = new Set<string>();
          const additions = new Map<string,string[]>();
          for (const [id, selected] of changes) {
            const cert = targetCerts.get(id);
            if ([...selected].some(productId => !ownProducts.has(productId))) throw sectionFieldError('productLinkEdits','product_invalid');
            if (selected.size && (!cert || cert.group !== 'product' || cert.notHeld || !cert.fileId))
              throw sectionFieldError('productLinkEdits','certificate_invalid');
            if (!selected.size) detaching.add(id);
            for (const productId of selected) {
              const ids = additions.get(productId) ?? []; ids.push(id); additions.set(productId,ids);
            }
          }
          const updated = products.products.map(row => {
            const retained = row.certificateIdentityIds.filter(id => !changes.has(id));
            return { ...row, certificateIdentityIds: [...retained, ...(additions.get(row.identityId) ?? [])].sort() };
          });
          await this.saveIn(tx, graph, kind, { ...input, data: { certificates } }, actor, ip, detaching);
          await this.saveIn(tx, graph, 'products', { editVersion: productRevision.editVersion, data: { ...products, products: updated } }, actor, ip);
        }
      }
      return this.readIn(tx, graph, kind);
    });
  }

  /** Caller owns a single actor transaction and has locked the own profile. */
  private async saveIn(tx: Database, graph: OwnGraph, kind: SectionKind, input: SectionSaveInput<unknown>,
    actor: AuthUser, ip: string | null, detachingCertificates?: ReadonlySet<string>): Promise<void> {
    const handler = this.handlers.get(kind);
    const section = graph.sections.find((row) => row.kind === kind);
    if (!handler || !section) throw sectionUnavailable();
    const current = selectedRevision(section, graph.revisions);
    if (!current) throw sectionUnavailable();
    if (input.editVersion !== current.editVersion) throw sectionChanged();
    const parsed = handler.parse(input.data);
    const context = this.context(graph.profile, section, current);
    const editable = await handler.editable(tx, context);
    const normalized = handler.preserveOmitted?.(parsed, editable) ?? parsed;
    // Normalized no-op preserves history, except an explicit clear of unsaved first-read source prefills.
    if (isDeepStrictEqual(normalized, editable)) {
      const hasUnsavedPrefill = (await handler.hasUnsavedPrefill?.(tx, context)) ?? false;
      if (!hasUnsavedPrefill) return;
    }

    const before = await revisionContent(tx, kind, current.id, graph.profile.organizationId);
    await retainProfileFiles(tx, context, current.editVersion, actor.id);
    const working =
      current.state === 'working' ? current : await this.copyWorking(tx, graph, section, current, actor.id);
    const workingContext = this.context(graph.profile, section, working);
    await handler.save(tx, { ...workingContext, detachingCertificates }, normalized);
    await retainProfileFiles(tx, workingContext, current.editVersion + 1, actor.id);
    const completeness = sectionCompleteness(await handler.mandatoryInputs(tx, workingContext));
    const savedAt = new Date();
    const [saved] = await tx
      .update(sectionRevision)
      .set({
        editVersion: current.editVersion + 1,
        savedAt,
        authorId: actor.id,
        completenessPct: String(completeness.percent),
      })
      .where(
        and(eq(sectionRevision.id, working.id), eq(sectionRevision.organizationId, graph.profile.organizationId)),
      )
      .returning();
    if (!saved) throw new Error('Saved profile revision is missing');
    await tx
      .update(profileSection)
      .set({ workingRevisionId: saved.id, completenessPct: String(completeness.percent), updatedAt: savedAt })
      .where(and(eq(profileSection.id, section.id), eq(profileSection.organizationId, graph.profile.organizationId)));
    section.workingRevisionId = saved.id;
    section.completenessPct = String(completeness.percent);
    graph.revisions = graph.revisions.filter((revision) => revision.id !== saved.id).concat(saved);

    // MAN-45, R1 compatibility: Save creates unsent work, leaving the legacy review-queue flag unchanged.
    const overview = await this.overviewIn(tx, graph);
    await tx
      .update(manufacturerProfile)
      .set({
        completenessPercent: String(overview.completenessPct),
        // R1 reads the legacy whole-percent column; new clients use the exact numeric value.
        completenessPct: displayCompleteness(overview.completenessPct),
        updatedAt: savedAt,
      })
      .where(eq(manufacturerProfile.id, graph.profile.id));
    if (kind==='certificates') await syncProfileCertificateSchedules(tx,{profileId:graph.profile.id,organizationId:graph.profile.organizationId},actor.id);
    const after = await revisionContent(tx, kind, saved.id, graph.profile.organizationId);
    await this.audit.record(
      {
        userId: actor.id,
        organizationId: graph.profile.organizationId,
        action: 'profile.section.save',
        objectType: 'profile_section',
        objectId: section.id,
        ip,
        diff: {
          operationId: randomUUID(),
          kind,
          sourceRevisionId: current.id,
          targetRevisionId: saved.id,
          before: { editVersion: current.editVersion, content: before },
          after: { editVersion: saved.editVersion, content: after },
        },
      },
      tx,
    );
  }

  private kind(rawKind: string): SectionKind {
    const result = z.enum(SECTION_KINDS).safeParse(rawKind);
    if (!result.success) throw new ProblemException(404, 'not_found', 'Раздел не найден.');
    return result.data;
  }

  /** MAN-06: pin what a first editor actually sees, before completeness/metadata are returned. */
  private async prepareInitialSources(tx: Database, graph: OwnGraph): Promise<void> {
    if (
      graph.profile.status !== 'draft' ||
      graph.profile.migrated ||
      graph.profile.source !== 'manual' ||
      profileIsLocked(graph.profile, graph.sections) ||
      graph.sections.some((section) => section.pendingRevisionId !== null)
    )
      return;
    // Separate fresh lookup after every section lock wait, including all-retained assignments.
    const assignment = await tx.execute(
      sql`select id from review_assignment where profile_id=${graph.profile.id} and organization_id=${graph.profile.organizationId} and closed_at is null`,
    );
    if (assignment.rows.length) return;
    let materialized = false;
    for (const section of graph.sections) {
      const handler = this.handlers.get(section.kind);
      const revision = selectedRevision(section, graph.revisions);
      if (
        !handler?.prepareInitialSource ||
        !revision ||
        revision.state !== 'working' ||
        revision.editVersion !== 0 ||
        revision.savedAt !== null ||
        revision.revisionNumber !== 1
      )
        continue;
      const context = this.context(graph.profile, section, revision);
      const before = await revisionContent(tx, section.kind, revision.id, graph.profile.organizationId);
      if (!(await handler.prepareInitialSource(tx, context))) continue;
      materialized = true;
      const completeness = sectionCompleteness(await handler.mandatoryInputs(tx, context));
      const savedAt = new Date();
      const [saved] = await tx
        .update(sectionRevision)
        .set({
          editVersion: revision.editVersion + 1,
          savedAt,
          origin: 'source_refresh',
          completenessPct: String(completeness.percent),
        })
        .where(
          and(eq(sectionRevision.id, revision.id), eq(sectionRevision.organizationId, graph.profile.organizationId)),
        )
        .returning();
      if (!saved) throw new Error('Initial source revision is missing');
      await tx
        .update(profileSection)
        .set({ completenessPct: String(completeness.percent), updatedAt: savedAt })
        .where(and(eq(profileSection.id, section.id), eq(profileSection.organizationId, graph.profile.organizationId)));
      section.completenessPct = String(completeness.percent);
      graph.revisions = graph.revisions.filter((row) => row.id !== saved.id).concat(saved);
      const after = await revisionContent(tx, section.kind, saved.id, graph.profile.organizationId);
      await this.audit.record(
        {
          organizationId: graph.profile.organizationId,
          action: 'profile.source.initial',
          objectType: 'profile_section',
          objectId: section.id,
          diff: {
            operationId: randomUUID(),
            kind: section.kind,
            sourceRevisionId: revision.id,
            targetRevisionId: saved.id,
            before: { editVersion: revision.editVersion, content: before },
            after: { editVersion: saved.editVersion, content: after },
          },
        },
        tx,
      );
    }
    if (!materialized) return;
    const overview = await this.overviewIn(tx, graph);
    await tx
      .update(manufacturerProfile)
      .set({
        completenessPercent: String(overview.completenessPct),
        completenessPct: displayCompleteness(overview.completenessPct),
      })
      .where(eq(manufacturerProfile.id, graph.profile.id));
  }

  private context(profile: StoredProfile, section: StoredSection, revision: StoredRevision): SectionContext {
    return {
      profileId: profile.id,
      organizationId: profile.organizationId,
      sectionId: section.id,
      revisionId: revision.id,
    };
  }

  private revision(graph: OwnGraph, section: StoredSection | undefined, mode: 'selected' | 'verified') {
    if (!section) return null;
    if (mode === 'selected') return selectedRevision(section, graph.revisions);
    return graph.revisions.find(row =>
      row.id === section.verifiedRevisionId && row.profileSectionId === section.id && row.state === 'verified',
    ) ?? null;
  }

  private async metadata(tx: Database, graph: OwnGraph, kind: SectionKind, mode: 'selected' | 'verified' = 'selected'): Promise<SectionOverview> {
    const section = graph.sections.find((row) => row.kind === kind);
    const revision = this.revision(graph, section, mode);
    const handler = this.handlers.get(kind);
    const available = Boolean(handler && section && revision);
    const completeness = available
      ? sectionCompleteness(await handler!.mandatoryInputs(tx, this.context(graph.profile, section!, revision!)))
      : { percent: 0, missing: [{ path: '', code: 'section_unavailable' }] };
    if (revision?.state === 'superseded') throw new Error('Selected profile revision is superseded');
    return {
      kind,
      available,
      profileStatus: graph.profile.status,
      revisionId: revision?.id ?? null,
      revisionState: revision?.state ?? null,
      revisionOrigin: revision?.origin ?? null,
      editVersion: revision?.editVersion ?? 0,
      savedAt: revision?.savedAt?.toISOString() ?? null,
      readOnly: mode === 'verified' || !available || profileIsLocked(graph.profile, graph.sections),
      hasWorkingChanges:
        graph.profile.status === 'verified' &&
        Boolean(section?.workingRevisionId) &&
        revision?.state === 'working' &&
        revision.editVersion > 0,
      completeness,
    };
  }

  private async overviewIn(tx: Database, graph: OwnGraph): Promise<OwnSectionsOverview> {
    const sections: SectionOverview[] = [];
    for (const kind of SECTION_KINDS) sections.push(await this.metadata(tx, graph, kind));
    return parseResponse(
      ownSectionsOverviewSchema,
      {
        profileId: graph.profile.id,
        profileStatus: graph.profile.status,
        readOnly: profileIsLocked(graph.profile, graph.sections),
        hasPendingChanges:
          graph.profile.status === 'verified' &&
          (graph.profile.activeAssignmentId !== null ||
            graph.sections.some((section) => section.pendingRevisionId !== null)),
        completenessPct: profileCompleteness(sections),
        sections,
      },
      'обзор разделов своего профиля',
    );
  }

  private async readIn(tx: Database, graph: OwnGraph, kind: SectionKind, mode: 'selected' | 'verified' = 'selected'): Promise<SectionRead<unknown>> {
    const section = graph.sections.find((row) => row.kind === kind);
    const revision = this.revision(graph, section, mode);
    const handler = this.handlers.get(kind);
    if (!handler || !section || !revision) throw sectionUnavailable();
    const metadata = await this.metadata(tx, graph, kind, mode);
    const context = this.context(graph.profile, section, revision);
    if (mode === 'verified') context.verifiedReview = true;
    const data = parseResponse(
      handler.readSchema,
      await handler.read(tx, context),
      'данные раздела своего профиля',
    );
    return parseResponse(sectionReadSchema(z.unknown()), { ...metadata, data }, 'раздел своего профиля');
  }

  private async copyWorking(
    tx: Database,
    graph: OwnGraph,
    section: StoredSection,
    source: StoredRevision,
    authorId: string,
  ): Promise<StoredRevision> {
    const revisionNumber =
      Math.max(
        0,
        ...graph.revisions.filter((row) => row.profileSectionId === section.id).map((row) => row.revisionNumber),
      ) + 1;
    const [working] = await tx
      .insert(sectionRevision)
      .values({
        profileSectionId: section.id,
        organizationId: graph.profile.organizationId,
        revisionNumber,
        origin: 'manufacturer',
        authorId,
        editVersion: source.editVersion,
      })
      .returning();
    if (!working) throw new Error('Working profile revision is missing');
    await copyRevisionContent(tx, section.kind, source.id, working.id, graph.profile.organizationId);
    graph.revisions.push(working);
    return working;
  }

  private async run<T>(
    actor: AuthUser,
    action: 'profile.read' | 'profile.edit',
    route: string,
    ip: string | null,
    work: (tx: Database, graph: OwnGraph) => Promise<T>,
    expected?: AgarVerifiedProductChoiceQuery,
  ): Promise<T> {
    try {
      return await actorTransaction(this.pool, this.audit, actor, { action, route, ip }, async (tx) => {
        const changed = () => new ProblemException(409, 'agar_request_account_changed',
          actor.locale === 'ru' ? 'Учётная запись или профиль изменились. Обновите страницу.' :
            actor.locale === 'en' ? 'The account or profile changed. Refresh the page.' : 'Тіркелгі немесе бейін өзгерді. Бетті жаңартыңыз.');
        if (expected && (expected.expectedAccountId !== actor.id || expected.expectedOrganizationId !== actor.organizationId))
          throw changed();
        const profile = await ownProfile(tx, actor);
        if (expected && expected.expectedProfileId !== profile.id) throw changed();
        const sections = await ownSections(tx, profile.id, profile.organizationId);
        const revisions = await ownRevisions(tx, sections, profile.organizationId);
        return work(tx, { profile, sections, revisions });
      });
    } catch (error) {
      if (error instanceof OwnProfileDenied) {
        try {
          await this.audit.record({
            userId: actor.id,
            organizationId: actor.organizationId,
            action,
            objectType: 'route',
            objectId: route,
            outcome: 'denied',
            ip,
          });
        } catch (auditError) {
          this.logger.error(
            databaseErrorSummary(auditError) ?? { name: auditError instanceof Error ? auditError.name : 'unknown' },
            'Own-profile denial audit failed',
          );
        }
      }
      if (error instanceof ZodError) throw sectionValidationError(error);
      throw error;
    }
  }
}
