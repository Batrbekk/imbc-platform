import { previewPrimaryContact } from './preview-primary-contact.js';
import { manufacturerPortalSchema, manufacturerPreviewSchema, type ProfileTier } from '@imbc/contracts';
import { Controller, Get, Inject, Injectable, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { sql } from 'drizzle-orm';
import { readCatalogSection } from '../catalog/catalog-company-projector.js';
import type { Request } from 'express';
import type pg from 'pg';
import { auditIp } from '../../common/audit-ip.js';
import { AuditService } from '../../common/audit.service.js';
import { parseResponse } from '../../common/response.js';
import { PG_POOL } from '../../database/database.module.js';
import { Auth, Can } from '../auth/guards.js';
import type { AuthContext, AuthUser } from '../auth/auth.types.js';
import { siteSurveyedPredicate } from '../site-survey/survey-state.js';
import { effectiveTier, selectedTierSql } from './profile-tier.js';
import { runOwnProfileAction } from './own-profile-action.js';
import { selectedCandidateRevisionId } from './profile-candidate.js';

@Injectable()
export class ManufacturerPortalService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
  ) {}
  read(actor: AuthUser, ip: string | null) {
    return runOwnProfileAction(
      this.pool,
      this.audit,
      actor,
      { action: 'profile.read', route: '/api/v1/profiles/own/portal', ip },
      async (tx, _queue, { profile: p, sections }) => {
        const certSection = sections.find((s) => s.kind === 'certificates');
        const cert = certSection ? selectedCandidateRevisionId(certSection) : null;
        const verified = p.status === 'verified' && p.verifiedAt !== null;
        const [r] = (
          await tx.execute<{
            name: string;
            bin: string | null;
            lifecycle: string;
            visible: boolean;
            currentNda: boolean;
            surveyed: boolean;
            selectedTier: ProfileTier | null;
            agarProgramme: unknown;
            lastConfirmedAt: string | null;
            asOfDate: string;
            submittedAt: string | Date | null;
            certificates: unknown;
            remarks: unknown;
            history: unknown;
          }>(sql`
        with assignments as materialized (select a.* from public.review_assignment a where a.profile_id=${p.id} and a.organization_id=${p.organizationId}),
        last_review as (select * from assignments where close_reason='review_result' order by assignment_order desc limit 1),
        reports as (select a.id,a.closed_at,exists(select 1 from public.review_assignment_section m join public.section_revision r
          on r.id=m.section_revision_id and r.organization_id=m.organization_id and r.profile_section_id=m.profile_section_id
          where m.review_assignment_id=a.id and m.organization_id=a.organization_id and r.state='rejected') as rejected
          from assignments a where a.close_reason='review_result'),
        events as (select received_at as at,'submitted' as kind from assignments union all
          select closed_at,case when rejected then 'returned' else 'published' end from reports union all
          select ${p.registeredAt.toISOString()}::timestamptz,'registered')
        select o.name,o.bin,public.manufacturer_portal_lifecycle(${p.id},o.id) as lifecycle,
          -- IMBC-11, REV-07: what operators actually see — the catalogue projection, not the review status.
          (exists(select 1 from public.catalog_visible c where c.profile_id=${p.id} and c.organization_id=o.id)
            and public.catalog_projection_current(${p.id})) as visible,
          (current_timestamp at time zone 'Asia/Almaty')::date::text as "asOfDate",
          exists(select 1 from public.nda_version v join public.account_nda_acceptance a on a.nda_version_id=v.id
            where v.is_current and v.body ~ '[^[:space:]]' and a.user_account_id=${actor.id} and a.organization_id=o.id and
              (exists(select 1 from public.nda_acceptance n where n.account_nda_acceptance_id=a.id and n.profile_id=${p.id} and n.organization_id=o.id and n.nda_version_id=v.id)
              or exists(select 1 from public.nda_acceptance_bridge b where b.account_nda_acceptance_id=a.id and b.profile_id=${p.id} and b.organization_id=o.id and b.nda_version_id=v.id))) as "currentNda",
          ${siteSurveyedPredicate(p.id, p.organizationId)} as surveyed,${selectedTierSql(sql`${p.id}`)} as "selectedTier",
          (select max(received_at) from assignments) as "submittedAt",
          (select jsonb_build_object('year',a.program_year,'status',a.status) from public.agar_program_participant a where a.profile_id=${p.id} and a.program_year<=extract(year from current_timestamp at time zone 'Asia/Almaty') order by a.program_year desc limit 1) as "agarProgramme",
          (select to_char(max(c.confirmed_at) at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') from public.update_confirmation c where c.profile_id=${p.id} and c.organization_id=o.id and c.kind='quarter') as "lastConfirmedAt",
          (select coalesce(jsonb_agg(jsonb_build_object('id',c.identity_id,'label',coalesce(nullif(c.custom_type_name,''),d.code,c.number),'expiresOn',c.expires_on) order by c.expires_on nulls last,c.identity_id),'[]') from public.certificate c
            left join public.dictionary_entry d on d.id=c.certificate_type_id
            where c.organization_id=o.id and c.section_revision_id=${cert}::uuid and not c.not_held and c.file_object_id is not null) as certificates,
          (select coalesce(jsonb_agg(jsonb_build_object('kind',s.kind,'comment',d.comment) order by s.kind),'[]')
            from last_review a join public.review_assignment_section m on m.review_assignment_id=a.id and m.organization_id=a.organization_id
            join public.profile_section s on s.id=m.profile_section_id and s.organization_id=m.organization_id and s.profile_id=a.profile_id
            join public.section_revision r on r.id=m.section_revision_id and r.profile_section_id=s.id and r.organization_id=a.organization_id
            left join lateral(select d.comment from public.review_decision d where d.review_assignment_id=a.id and d.section_revision_id=r.id and d.organization_id=a.organization_id order by d.decision_order desc limit 1)d on true
            where r.state='rejected') as remarks,
          (select coalesce(jsonb_agg(jsonb_build_object('kind',e.kind,'at',to_char(e.at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) order by e.at desc,e.kind),'[]')
            from (select * from events order by at desc,kind limit 5)e) as history
        from public.organizations o where o.id=${p.organizationId}`)
        ).rows;
        return parseResponse(
          manufacturerPortalSchema,
          {
            accountId: actor.id,
            organizationId: p.organizationId,
            profileId: p.id,
            organizationName: r!.name,
            bin: r!.bin,
            lifecycle: r!.lifecycle,
            published: verified,
            visibleToOperators: verified && r!.visible,
            expanded: ['verified', 'pending_changes'].includes(r!.lifecycle),
            currentNdaAccepted: r!.currentNda,
            tier: verified ? effectiveTier(r!.selectedTier, r!.surveyed) : null,
            surveyed: verified && r!.surveyed,
            updatedAt: p.updatedAt.toISOString(),
            submittedAt: r!.submittedAt ? new Date(r!.submittedAt).toISOString() : null,
            verifiedAt: p.verifiedAt?.toISOString() ?? null,
            agarProgramme: verified ? r!.agarProgramme : null,
            lastConfirmedAt: r!.lastConfirmedAt,
            asOfDate: r!.asOfDate,
            certificates: r!.certificates,
            remarks: r!.remarks,
            history: r!.history,
          },
          'кабинет производителя',
        );
      },
    );
  }
  preview(actor: AuthUser, ip: string | null) {
    return runOwnProfileAction(
      this.pool,
      this.audit,
      actor,
      { action: 'profile.read', route: '/api/v1/profiles/own/portal/preview', ip },
      async (tx, _queue, { profile: p, sections }) => {
        const published = p.status === 'verified' && p.verifiedAt !== null;
        const result: Record<string, unknown> = {};
        let primaryContact: Awaited<ReturnType<typeof previewPrimaryContact>> = null;
        for (const section of sections) {
          // A returned or pending edit must never appear in "as operators see it".
          const revisionId = published ? section.verifiedRevisionId : selectedCandidateRevisionId(section);
          if (!revisionId) continue;
          if (section.kind === 'contacts') primaryContact = await previewPrimaryContact(tx, p.organizationId, revisionId);
          result[section.kind] = await readCatalogSection(
            tx,
            {
              profileId: p.id,
              organizationId: p.organizationId,
              sectionId: section.id,
              revisionId,
              ...(published ? { verifiedReview: true as const } : {}),
            },
            section.kind,
            published || (section.kind !== 'documents' && section.kind !== 'certificates'),
          );
        }
        const [org] = (
          await tx.execute<{ name: string; bin: string | null; works: number | null }>(
            // OPR-19/20: the same public counter as the catalogue card (confirmed marks only), after publication.
            sql`select name,bin,case when ${published} and exists (select 1 from public.catalog_visible c where c.profile_id=${p.id} and c.organization_id=${p.organizationId}) and public.catalog_projection_current(${p.id}) then works_with_major_count(${p.id}) end as works
              from public.organizations where id=${p.organizationId}`,
          )
        ).rows;
        return parseResponse(
          manufacturerPreviewSchema,
          {
            accountId: actor.id,
            organizationId: p.organizationId,
            profileId: p.id,
            published,
            organizationName: org!.name,
            bin: org!.bin,
            sections: result,
            primaryContact,
            worksWithCount: org!.works === null ? null : Number(org!.works),
          },
          'предпросмотр собственного профиля',
        );
      },
    );
  }
}

@ApiTags('profiles')
@Controller('v1/profiles/own')
export class ManufacturerPortalController {
  constructor(private readonly portal: ManufacturerPortalService) {}
  @Can('profile.read')
  @Get('portal')
  read(@Auth() auth: AuthContext, @Req() req: Request) {
    return this.portal.read(auth.user, auditIp(req));
  }
  @Can('profile.read')
  @Get('portal/preview')
  preview(@Auth() auth: AuthContext, @Req() req: Request) {
    return this.portal.preview(auth.user, auditIp(req));
  }
}
