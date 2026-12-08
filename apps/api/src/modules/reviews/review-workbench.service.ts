import { previewPrimaryContact } from '../profiles/preview-primary-contact.js';
import {
  SECTION_KINDS,
  reviewFieldTargets,
  manufacturerPreviewSchema,
  reviewWorkbenchSchema,
  reviewObservationSchema,
  reviewSectionReadSchema,
  reviewSectionDecisionInputSchema,
  reviewSectionDecisionResultSchema,
  reviewSubmitResultSchema,
  type SectionKind,
  type ReviewWorkbench,
  type ReviewObservation,
  type ReviewSectionRead,
  type ReviewSectionDecisionResult,
  type ReviewSubmitResult,
  type ProfileTier,
} from '@imbc/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { isUuid, notFound } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { parseOrThrow, ProblemException } from '../../common/problem.js';
import { parseResponse } from '../../common/response.js';
import type { Database } from '../../database/database.module.js';
import type { AuthUser } from '../auth/auth.types.js';
import {
  ProfileReviewService,
  profileReviewEvidence,
  type LockedProfileReview,
  type ReviewEvidence,
} from '../profiles/profile-review.service.js';
import { readCatalogSection } from '../catalog/catalog-company-projector.js';
import { manufacturerRegistrationInstalled } from '../profiles/organization-source-name.js';
import { PROFILE_SECTION_HANDLERS, type SectionHandler } from '../profiles/section-handler.js';

const decisionDto = (item: ReviewEvidence | undefined) =>
  item?.decisionId && item.outcome && item.decidedAt
    ? {
        id: item.decisionId,
        outcome: item.outcome,
        comment: item.comment,
        ...(item.fieldRemarks?.length ? {fieldRemarks:item.fieldRemarks} : {}),
        decidedAt: new Date(item.decidedAt).toISOString(),
      }
    : null;
const requireOpened = (graph: LockedProfileReview) => {
  if (graph.assignment.submissionMode !== 'verified_changes' && graph.profile.status !== 'under_review')
    throw new ProblemException(409, 'review_not_opened', 'Сначала откройте рассмотрение.');
};

@Injectable()
export class ReviewWorkbenchService {
  private readonly handlers = new Map<SectionKind, SectionHandler>();
  constructor(
    private readonly review: ProfileReviewService,
    private readonly audit: AuditService,
    @Inject(PROFILE_SECTION_HANDLERS) handlers: readonly SectionHandler[],
  ) {
    for (const handler of handlers) {
      if (!SECTION_KINDS.includes(handler.kind) || this.handlers.has(handler.kind))
        throw new Error('Invalid review section handler registry');
      this.handlers.set(handler.kind, handler);
    }
    if (this.handlers.size !== SECTION_KINDS.length) throw new Error('Review requires all seven section handlers');
  }

  read(actor: AuthUser, assignmentId: string, ip: string | null = null): Promise<ReviewWorkbench> {
    return this.review.inspect(actor, assignmentId, (tx, graph) => this.workbench(tx, graph), {
      authorizationAction: 'profile.read',
      route: 'v1/reviews/assignments/:id',
      ip,
    });
  }
  open(actor: AuthUser, assignmentId: string, ip: string | null = null): Promise<ReviewWorkbench> {
    return this.review.inspect(
      actor,
      assignmentId,
      async (tx, graph) => {
        const before = {
          status: graph.profile.status,
          assignmentId: graph.assignment.id,
          expertId: graph.assignment.expertId,
        };
        const status = graph.assignment.submissionMode === 'verified_changes' ? 'verified' : 'under_review';
        if (graph.profile.status !== status) {
          await tx.execute(sql`update manufacturer_profile set status=${status}::profile_status,updated_at=clock_timestamp()
          where id=${graph.profile.id} and organization_id=${graph.profile.organizationId}`);
          graph.profile.status = status;
        }
        await this.audit.record(
          {
            userId: actor.id,
            organizationId: graph.profile.organizationId,
            action: 'review.open',
            objectType: 'review_assignment',
            objectId: assignmentId,
            diff: { before, after: { ...before, status } },
            ip,
          },
          tx,
        );
        return this.workbench(tx, graph);
      },
      { authorizationAction: 'profile.read', route: 'v1/reviews/assignments/:id/open', ip },
    );
  }
  section(
    actor: AuthUser,
    assignmentId: string,
    rawKind: string,
    ip: string | null = null,
    preview = false,
  ): Promise<ReviewSectionRead> {
    if (!isUuid(assignmentId) || !SECTION_KINDS.includes(rawKind as SectionKind)) throw notFound();
    const kind = rawKind as SectionKind;
    return this.review.inspect(
      actor,
      assignmentId,
      async (tx, graph) => {
        if (!preview) requireOpened(graph);
        return this.sectionRead(tx, graph, kind, (await this.workbench(tx, graph)).sections);
      },
      { authorizationAction: 'profile.read', route: 'v1/reviews/assignments/:id/sections/:kind', ip },
    );
  }
  /** REV-02, REV-03: чужая или закрытая проверка — только просмотр, для любого SME. */
  view(actor: AuthUser, assignmentId: string, ip: string | null = null): Promise<ReviewObservation> {
    return this.review.observe(actor, assignmentId, (tx, graph) => this.observation(tx, graph), {
      route: 'v1/reviews/assignments/:id/view',
      ip,
    });
  }
  viewSection(actor: AuthUser, assignmentId: string, rawKind: string, ip: string | null = null): Promise<ReviewSectionRead> {
    if (!isUuid(assignmentId) || !SECTION_KINDS.includes(rawKind as SectionKind)) throw notFound();
    const kind = rawKind as SectionKind;
    return this.review.observe(
      actor,
      assignmentId,
      async (tx, graph) => this.sectionRead(tx, graph, kind, (await this.observation(tx, graph)).sections),
      { route: 'v1/reviews/assignments/:id/view/sections/:kind', ip },
    );
  }
  private async sectionRead(tx: Database, graph: LockedProfileReview, kind: SectionKind, metadata: ReviewWorkbench['sections']) {
        const mapped = graph.map.find((section) => section.kind === kind)!;
        const handler = this.handlers.get(kind)!;
        const version = async (revisionId: string) => {
          const data = parseResponse(
            handler.readSchema,
            await handler.read(tx, {
              profileId: graph.profile.id,
              organizationId: graph.profile.organizationId,
              sectionId: mapped.sectionId,
              revisionId,
            }),
            'раздел рассмотрения',
          );
          const references =
            kind === 'contacts'
              ? {
                  selectedContactRoles: (
                    await tx.execute(sql`
        select e.id,e.code,jsonb_build_object('en',names.value->>'en','ru',names.value->>'ru','kk',names.value->>'kk') as names,
          e.retired_at is not null as retired
        from dictionary_entry e join dictionary d on d.id=e.dictionary_id and d.code='contact_role'
        left join lateral (select jsonb_object_agg(language,name) as value from dictionary_entry_translation
          where dictionary_entry_id=e.id) names on true
        where e.id in (select role_id from contact where section_revision_id=${revisionId} and organization_id=${graph.profile.organizationId})
        order by e.code,e.id`)
                  ).rows,
                }
              : {};
          return { revisionId, data, ...references };
        };
        // The open review owns the locked profile and its exact submitted map. A working draft
        // or a previous rejection is never a publication baseline.
        const approved = graph.sections.find((s) => s.id === mapped.sectionId)?.verifiedRevisionId;
        const accepted =
          graph.assignment.submissionMode === 'verified_changes' && approved && approved !== mapped.revisionId
            ? await version(approved)
            : null;
        const candidate = await version(mapped.revisionId);
        return parseResponse(
          reviewSectionReadSchema,
          { ...metadata.find((section) => section.kind === kind)!, ...candidate, accepted },
          'раздел рассмотрения',
        );
  }
  operatorPreview(actor: AuthUser, assignmentId: string, ip: string | null = null) {
    return this.review.inspect(
      actor,
      assignmentId,
      async (tx, graph) => {
        const [org] = (
          await tx.execute<{ name: string; bin: string | null }>(
            sql`select name,bin from organizations where id=${graph.profile.organizationId}`,
          )
        ).rows;
        const sections: Record<string, unknown> = {};
        let primaryContact: Awaited<ReturnType<typeof previewPrimaryContact>> = null;
        for (const s of graph.map) {
          if (s.kind === 'contacts') primaryContact = await previewPrimaryContact(tx, graph.profile.organizationId, s.revisionId);
          sections[s.kind] = await readCatalogSection(
            tx,
            {
              profileId: graph.profile.id,
              organizationId: graph.profile.organizationId,
              sectionId: s.sectionId,
              revisionId: s.revisionId,
            },
            s.kind,
            true,
          );
        }
        return parseResponse(
          manufacturerPreviewSchema,
          {
            accountId: actor.id,
            organizationId: graph.profile.organizationId,
            profileId: graph.profile.id,
            organizationName: org!.name,
            bin: org!.bin,
            published: false,
            primaryContact,
            sections,
          },
          'предпросмотр поданного профиля',
        );
      },
      { authorizationAction: 'profile.read', route: 'v1/reviews/assignments/:id/operator-preview', ip },
    );
  }
  async decideSection(
    actor: AuthUser,
    assignmentId: string,
    body: unknown,
    ip: string | null = null,
  ): Promise<ReviewSectionDecisionResult> {
    const input = parseOrThrow(reviewSectionDecisionInputSchema, body);
    return parseResponse(
      reviewSectionDecisionResultSchema,
      await this.review.decideSection(actor, assignmentId, input, {
        authorizationAction: 'profile.verify',
        route: 'v1/reviews/assignments/:id/section-decision',
        ip,
        beforeMutation: async (tx, _actor, graph) => {
          requireOpened(graph);
          if(!input.fieldRemarks?.length)return;
          const mapped=graph.map.find(s=>s.revisionId===input.sectionRevisionId && s.reviewRequired);
          if(!mapped)throw notFound();
          const editable=await this.handlers.get(mapped.kind)!.editable(tx,{profileId:graph.profile.id,organizationId:graph.profile.organizationId,sectionId:mapped.sectionId,revisionId:mapped.revisionId});
          const allowed=new Set(reviewFieldTargets(mapped.kind,editable).map(f=>f.path));
          if(input.fieldRemarks.some(note=>!allowed.has(note.path))) throw new ProblemException(400,'validation','Недопустимое поле замечания.');
        },
      }),
      'решение по разделу',
    );
  }
  async submitResult(actor: AuthUser, assignmentId: string, ip: string | null = null, tier?: ProfileTier): Promise<ReviewSubmitResult> {
    return parseResponse(
      reviewSubmitResultSchema,
      await this.review.submitResult(actor, assignmentId, {
        authorizationAction: 'profile.verify',
        route: 'v1/reviews/assignments/:id/submit-result',
        ip,
        beforeMutation: async (_tx, _actor, graph) => requireOpened(graph),
      }, tier),
      'результат рассмотрения',
    );
  }

  private async workbench(tx: Database, graph: LockedProfileReview): Promise<ReviewWorkbench> {
    const assignment = (
      await tx.execute(sql`
      select id,expert_id as "expertId",to_char(received_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "receivedAt",
        to_char(assigned_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "assignedAt"
      from review_assignment where id=${graph.assignment.id} and profile_id=${graph.profile.id} and organization_id=${graph.profile.organizationId}`)
    ).rows[0];
    return parseResponse(reviewWorkbenchSchema, { ...(await this.body(tx, graph)), assignment }, 'рабочее рассмотрение');
  }
  /** Просмотр чужой или закрытой проверки: назначенный, даты и решения; отправить результат по нему нельзя. */
  private async observation(tx: Database, graph: LockedProfileReview): Promise<ReviewObservation> {
    const ts = (column: string) => sql`to_char(${sql.identifier('a')}.${sql.identifier(column)} at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
    const assignment = (
      await tx.execute(sql`
      select a.id,a.expert_id as "expertId",nullif(u.full_name,'') as "expertName",${ts('received_at')} as "receivedAt",
        ${ts('assigned_at')} as "assignedAt",${ts('closed_at')} as "closedAt"
      from review_assignment a left join user_accounts u on u.id=a.expert_id
      where a.id=${graph.assignment.id} and a.profile_id=${graph.profile.id} and a.organization_id=${graph.profile.organizationId}`)
    ).rows[0];
    return parseResponse(
      reviewObservationSchema,
      { ...(await this.body(tx, graph)), canSubmitResult: false, assignment },
      'просмотр рассмотрения',
    );
  }
  private async body(tx: Database, graph: LockedProfileReview) {
    const facts = await profileReviewEvidence(tx, graph);
    const rows = (
      await tx.execute<{ id: string; state: string; completeness: string }>(sql`
      select id,state,completeness_percent as completeness from section_revision
      where id=any(${sql.param(graph.map.map((section) => section.revisionId))}::uuid[])
      and organization_id=${graph.profile.organizationId}`)
    ).rows;
    const organizationName = (
      await tx.execute<{ name: string }>(sql`select name from organizations where id=${graph.profile.organizationId}`)
    ).rows[0]!.name;
    // MAN-01 (06.12.2026), section «Out of scope»: IMBC checks the applicant by calling the contacts — the phone and the
    // «How did you hear about us?» answer of the application, for IMBC only (never operators or observers).
    // NFR-06: before migration 0130 there is no application phone; the answer is read anyway.
    const registration = (
      (await manufacturerRegistrationInstalled(tx))
        ? await tx.execute<{ phone: string | null; heardAboutUs: string | null }>(sql`
            select r.phone,p.heard_about_us as "heardAboutUs" from manufacturer_profile p
            left join manufacturer_registration r on r.organization_id=p.organization_id
            where p.id=${graph.profile.id} and p.organization_id=${graph.profile.organizationId}`)
        : await tx.execute<{ phone: string | null; heardAboutUs: string | null }>(sql`
            select null::text as phone,p.heard_about_us as "heardAboutUs" from manufacturer_profile p
            where p.id=${graph.profile.id} and p.organization_id=${graph.profile.organizationId}`)
    ).rows[0] ?? { phone: null, heardAboutUs: null };
    return {
        profileId: graph.profile.id,
        organizationName,
        registration: { phone: registration.phone, heardAboutUs: registration.heardAboutUs },
        profileStatus: graph.profile.status,
        hasPendingChanges: graph.assignment.submissionMode === 'verified_changes',
        sections: SECTION_KINDS.map((kind) => {
          const mapped = graph.map.find((section) => section.kind === kind)!;
          const row = rows.find((revision) => revision.id === mapped.revisionId)!;
          const evidence = facts.filter((fact) => fact.revisionId === mapped.revisionId);
          return {
            kind,
            revisionId: mapped.revisionId,
            revisionState: row.state,
            reviewRequired: mapped.reviewRequired,
            retainedDecisionId: mapped.retainedDecisionId,
            completenessPct: Number(row.completeness),
            decision: decisionDto(evidence.find((fact) => fact.subject.kind === 'section')),
            items: evidence
              .filter((fact) => fact.subject.kind !== 'section')
              .map((fact) => ({
                subject: fact.subject,
                stableIdentityId: fact.stableIdentityId,
                fileObjectId: fact.fileObjectId,
                label: fact.label,
                decision: decisionDto(fact),
              })),
          };
        }),
        canSubmitResult:
          facts.every((fact) => fact.subject.kind === 'file' || fact.outcome !== null) &&
          graph.map.every((mapped) => {
            const evidence = facts.filter((fact) => fact.revisionId === mapped.revisionId);
            const section = evidence.find((fact) => fact.subject.kind === 'section');
            if (!section?.decisionId || (!mapped.reviewRequired && section.decisionId !== mapped.retainedDecisionId))
              return false;
            return (
              section.outcome !== 'verified' ||
              evidence.every((fact) =>
                fact.subject.kind === 'section'
                  ? true
                  : fact.subject.kind === 'file'
                    ? fact.outcome !== 'rejected'
                    : fact.outcome === 'verified',
              )
            );
          }),
    };
  }
}
