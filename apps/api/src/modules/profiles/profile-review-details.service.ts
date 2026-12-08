import { reviewFieldTargets, reviewFieldSpec, type SectionKind, profileOwnReviewDetailsSchema, SECTION_KINDS, type ProfileOwnReviewDetails } from '@imbc/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { AuditService } from '../../common/audit.service.js';
import { parseResponse } from '../../common/response.js';
import { PG_POOL } from '../../database/database.module.js';
import { reviewAssignment } from '../../database/schema/index.js';
import type { AuthUser } from '../auth/auth.types.js';
import { runOwnProfileAction } from './own-profile-action.js';
import { profileSubmissionRevisions, selectedCandidateRevisionId } from './profile-candidate.js';
import { profileReviewEvidence, type ReviewEvidence } from './profile-review.service.js';

import { PROFILE_SECTION_HANDLERS, type SectionHandler } from './section-handler.js';
import { isDeepStrictEqual } from 'node:util';

export function correctedFields(kind: SectionKind, before: unknown, after: unknown, paths: string[]) {
  const old = reviewFieldTargets(kind,before), next = reviewFieldTargets(kind,after);
  const value = (root:unknown,path:string) => path.split('.').reduce<unknown>((v,k)=>v && typeof v==='object' ? (v as Record<string,unknown>)[k] : undefined,root);
  return paths.filter(path=>{
    const a=old.find(t=>t.path===path), b=next.find(t=>t.path===path);
    if(!a || !b || isDeepStrictEqual(value(before,a.formPath), value(after,b.formPath))) return false;
    if(a.rowIndex!==undefined && reviewFieldSpec[kind].group?.identity==='ordinal') {
      // No durable row id: only attribute the edit if the unchanged sibling fields uniquely identify this row.
      const [group,,field]=path.split('.');
      const rows=value(before,group!), current=value(after,group!);
      if(!Array.isArray(rows)||!Array.isArray(current)||rows.length!==current.length)return false;
      const rest=(row:Record<string,unknown>)=>Object.fromEntries(Object.entries(row).filter(([k])=>k!==field));
      const ref=rest(rows[a.rowIndex]);
      if(!Object.values(ref).some(v=>v!=null && v!=='' && typeof v!=='boolean') || !isDeepStrictEqual(ref,rest(current[b.rowIndex!])))return false;
      if(rows.filter(r=>isDeepStrictEqual(ref,rest(r))).length!==1 || current.filter(r=>isDeepStrictEqual(ref,rest(r))).length!==1)return false;
    }
    return true;
  });
}

const decisionDto = (item: ReviewEvidence | undefined) =>
  item?.decisionId && item.outcome && item.decidedAt
    ? {
        id: item.decisionId,
        outcome: item.outcome,
        comment: item.comment,
        decidedAt: new Date(item.decidedAt).toISOString(),
      }
    : null;

/** Own producer comments use the exact last Send graph; working copies only provide comparison labels. */
@Injectable()
export class ProfileReviewDetailsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
    @Optional() @Inject(PROFILE_SECTION_HANDLERS) private readonly handlers: readonly SectionHandler[] = [],
  ) {}
  async read(actor: AuthUser, ip: string | null = null): Promise<ProfileOwnReviewDetails> {
    return runOwnProfileAction(
      this.pool,
      this.audit,
      actor,
      { action: 'profile.read', route: '/api/v1/profiles/own/review', ip },
      async (tx, _queueDb, { profile, sections }) => {
        const [assignment] = await tx
          .select()
          .from(reviewAssignment)
          .where(sql`profile_id=${profile.id} and organization_id=${profile.organizationId}`)
          .orderBy(sql`assignment_order desc`)
          .limit(1);
        const map = assignment
          ? await profileSubmissionRevisions(tx, {
              assignmentId: assignment.id,
              profileId: profile.id,
              organizationId: profile.organizationId,
            })
          : [];
        const facts = map.length ? await profileReviewEvidence(tx, { profile, map }) : [];
        return parseResponse(
          profileOwnReviewDetailsSchema,
          {
            profileId: profile.id,
            assignment: assignment
              ? {
                  id: assignment.id,
                  receivedAt: assignment.receivedAt.toISOString(),
                  closedAt: assignment.closedAt?.toISOString() ?? null,
                  expertId: assignment.expertId,
                }
              : null,
            sections: await Promise.all(SECTION_KINDS.map(async (kind) => {
              const section = sections.find((item) => item.kind === kind)!;
              const mapped = map.find((item) => item.kind === kind);
              const currentRevisionId = selectedCandidateRevisionId(section);
              const reviewedRevisionId = mapped?.revisionId ?? null;
              const evidence = facts.filter((item) => item.kind === kind && item.revisionId === reviewedRevisionId);
              const handler=this.handlers.find(h=>h.kind===kind);
              const rejected=evidence.find(e=>e.subject.kind==='section' && e.outcome==='rejected');
              let correctedFieldPaths:string[]=[];
              if(handler && assignment?.closedAt && reviewedRevisionId && currentRevisionId && currentRevisionId!==reviewedRevisionId && rejected?.fieldRemarks?.length) {
                const ctx={profileId:profile.id,organizationId:profile.organizationId,sectionId:section.id};
                const before=await handler.editable(tx,{...ctx,revisionId:reviewedRevisionId});
                const after=await handler.editable(tx,{...ctx,revisionId:currentRevisionId});
                correctedFieldPaths=correctedFields(kind,before,after,rejected.fieldRemarks.map(n=>n.path));
              }
              return {
                ...(correctedFieldPaths.length ? {correctedFieldPaths}:{}),
                kind,
                currentRevisionId,
                reviewedRevisionId,
                reviewRequired: mapped?.reviewRequired ?? null,
                appliesToCurrentRevision: reviewedRevisionId !== null && reviewedRevisionId === currentRevisionId,
                decision: (() => {
                  const fact=evidence.find(item=>item.subject.kind==='section');
                  const d=decisionDto(fact);
                  if(!d || !fact?.fieldRemarks?.length)return d;
                  // A draft SME decision and its generated summary are not feedback yet.
                  return assignment?.closedAt ? {...d,fieldRemarks:fact.fieldRemarks}:null;
                })(),
                items: evidence
                  .filter(
                    (item) =>
                      item.subject.kind !== 'section' && (item.subject.kind !== 'file' || item.decisionId !== null),
                  )
                  .map((item) => ({
                    subject: item.subject,
                    stableIdentityId: item.stableIdentityId,
                    fileObjectId: item.fileObjectId,
                    label: item.label,
                    decision: decisionDto(item),
                  })),
              };
            })),
          },
          'замечания к своей рассмотренной версии',
        );
      },
    );
  }
}
