import { agarCdpProductOptionsQuerySchema,agarCdpProductOptionsSchema } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import { parseOrThrow } from '../../common/problem.js';
import { parseResponse } from '../../common/response.js';
import type { Database } from '../../database/database.module.js';
import { profileCandidateRevisionSql } from '../profiles/profile-candidate.js';
import { agarNotFound,type AgarScope } from './agar-cdp-scope.js';

/** One statement snapshot: current canonical choices plus retained AGAR navigation,
 * with exact selected metadata independently of the first page or notes contexts. */
export async function agarProductOptions(tx:Database,scope:AgarScope,query:unknown){
 const page=parseOrThrow(agarCdpProductOptionsQuerySchema,query);
 const result=(await tx.execute<{sectionRevisionId:string|null;items:unknown[];total:number}>(sql`
  with current_revision as (
   select r.id from profile_section s join section_revision r on r.id=${profileCandidateRevisionSql('s')}
    and r.profile_section_id=s.id and r.organization_id=s.organization_id
   where s.kind='products' and s.profile_id=${scope.profileId} and s.organization_id=${scope.organizationId}
  ),canonical as (
   select l.id,l.identity_id,l.name_en,l.name_ru,r.id as revision_id,r.revision_number,
    r.id=(select id from current_revision) as is_current
   from product_line_identity i join product_line l on l.identity_id=i.id and l.organization_id=i.organization_id
   join section_revision r on r.id=l.section_revision_id and r.organization_id=l.organization_id
   join profile_section s on s.id=r.profile_section_id and s.organization_id=r.organization_id and s.kind='products'
   where i.profile_id=${scope.profileId} and i.organization_id=${scope.organizationId} and s.profile_id=${scope.profileId}
  ),records as (
   select id,product_line_identity_id from agar_cdp_record where profile_id=${scope.profileId} and organization_id=${scope.organizationId}
  ),membership as (
   ${page.ids===null?sql`select identity_id as id from canonical where is_current union select product_line_identity_id from records`
    :sql`select i.id from product_line_identity i where i.profile_id=${scope.profileId} and i.organization_id=${scope.organizationId}
      and i.id=any(${sql.param(page.ids)}::uuid[]) and (exists(select 1 from canonical c where c.identity_id=i.id)
        or exists(select 1 from records a where a.product_line_identity_id=i.id))`}
  ),page as (select id from membership order by id limit ${page.limit} offset ${page.offset}),described as (
   select p.id,c.name_en,c.name_ru,c.revision_id,coalesce(c.is_current,false) as is_current,a.id as record_id,
    case when c.is_current then 'current' when c.revision_id is not null then 'retained' else 'unavailable' end as descriptor_source
   from page p left join lateral(select * from canonical c where c.identity_id=p.id
    order by c.is_current desc nulls last,c.revision_number desc,c.id desc limit 1)c on true
   left join records a on a.product_line_identity_id=p.id
  )select (select id from current_revision) as "sectionRevisionId",(select count(*)::int from membership) as total,
   coalesce((select jsonb_agg(jsonb_build_object('productLineIdentityId',id,'nameEn',name_en,'nameRu',name_ru,
    'sectionRevisionId',revision_id,'isCurrent',is_current,'descriptorSource',descriptor_source,'recordId',record_id) order by id)
    from described),'[]'::jsonb) as items`)).rows[0]!;
 if(page.ids!==null&&result.total!==page.ids.length)throw agarNotFound();
 return parseResponse(agarCdpProductOptionsSchema,{profileId:scope.profileId,organizationId:scope.organizationId,...result,
  offset:page.offset,limit:page.limit},'продукты AGAR/CDP');
}
