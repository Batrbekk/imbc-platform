import {
  catalogVerifiedSectionsSchema, productReferenceSchema, type CatalogVerifiedSections, type SectionKind, type ProfileFile,
} from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import { MainInformationHandler } from '../profiles/main-information.handler.js';
import { ContactsHandler } from '../profiles/contacts.handler.js';
import { PersonnelHandler } from '../profiles/personnel.handler.js';
import { ProductsHandler } from '../profiles/products.handler.js';
import { ProductionHandler } from '../profiles/production.handler.js';
import { CertificatesHandler, certificateToday } from '../profiles/certificates.handler.js';
import { DocumentsHandler } from '../profiles/documents.handler.js';
import { profileItemReviews } from '../profiles/profile-item-review.js';
import type { SectionContext } from '../profiles/section-handler.js';

export const catalogPublicFile = (file: ProfileFile | null) => {
  if (!file) return null;
  const { uploadedAt: _uploadedAt, ...allowed } = file;
  return allowed;
};
/** Reads any authorized exact producer revision, but serializes business fields only. */
export async function readCatalogSection(tx: Database, context: SectionContext, kind: SectionKind, publicOnly: boolean) {
  switch (kind) {
    case 'main_information': {
      const d = await new MainInformationHandler().read(tx, context);
      return { legalInformation: d.legalInformation, description: d.editable.description ?? null, logo: catalogPublicFile(d.logo ?? null), website: d.editable.website, companyPhone: d.editable.companyPhone,
        contactEmail: d.editable.contactEmail, registry: d.registry,
        regions: [...d.selectedRegions].sort((a,b)=>a.code.localeCompare(b.code)),
        sites: d.editable.sites.flatMap(s=>s.identityId?[{ ...s, identityId:s.identityId,
          regionCode: d.selectedRegions.find(r=>r.id===s.regionId)?.code ?? null }]:[]) };
    }
    case 'contacts': {
      const d = await new ContactsHandler().read(tx, context);
      if(!publicOnly)return {contacts:d.contacts};
      const roleIds=[...new Set(d.contacts.flatMap(c=>c.roleId?[c.roleId]:[]))];
      const roles=roleIds.length?(await tx.execute<{id:string;code:string;retired:boolean;names:unknown}>(sql`
        select e.id,e.code,e.retired_at is not null as retired,jsonb_build_object('en',max(t.name) filter(where t.language='en'),
          'ru',max(t.name) filter(where t.language='ru'),'kk',max(t.name) filter(where t.language='kk')) as names
        from dictionary_entry e left join dictionary_entry_translation t on t.dictionary_entry_id=e.id
        where e.id=any(${sql.param(roleIds)}::uuid[]) group by e.id`)).rows:[];
      const references=new Map(roles.map(r=>[r.id,productReferenceSchema.parse(r)]));
      return { contacts:d.contacts.filter(c=>!c.isFocalPoint).map(({isFocalPoint:_hidden,...business})=>({...business,role:business.roleId?references.get(business.roleId)??null:null})) };
    }
    case 'personnel': {
      const d=await new PersonnelHandler().read(tx,context);
      const {organisationChartIds:_charts,cvFileIds:_cvs,...counts}=d.editable;
      return {...counts,totalHeadcount:d.totalHeadcount,citizenSharePct:d.citizenSharePct??null,organisationCharts:d.organisationCharts.map(f=>catalogPublicFile(f)!),
        cvs:d.cvs.map(f=>catalogPublicFile(f)!)};
    }
    case 'products': {
      const d=await new ProductsHandler().read(tx,context);
      const exact=(await tx.execute<{id:string;share:string|null}>(sql`select identity_id as id,in_country_value_share::text as share from product_line where section_revision_id=${context.revisionId} and organization_id=${context.organizationId}`)).rows;
      const lines=d.lines.map(p=>({...p,inCountryValueShare:exact.find(r=>r.id===p.identityId)?.share??null}));
      return {lines,selectedReferences:d.selectedReferences,extract:catalogPublicFile(d.extract)};
    }
    case 'production': {
      const d=await new ProductionHandler().read(tx,context);
      const visible=new Set(d.photos.filter((f)=>f.canDownload && f.contentAvailable && (f.mediaType==='image/png'||f.mediaType==='image/jpeg')).map((f)=>f.fileId));
      const details=d.editable.photoDetails?.filter((p)=>visible.has(p.fileId) && (p.caption!==null || p.category!=='inside')) ?? [];
      return {areaSqm:d.editable.areaSqm,workshopCount:d.editable.workshopCount,utilisationPercent:d.editable.utilisationPercent,
        processes:d.selectedReferences.processes,photos:d.photos.map(f=>catalogPublicFile(f)!),...(details.length?{photoDetails:details}:{}),
        equipment:d.editable.equipment.map(({photoId,...row})=>({...row,
          type:d.selectedReferences.equipmentTypes.find(t=>t.id===row.typeId)??null,
          photo:catalogPublicFile(d.equipmentPhotos.find(file=>file?.fileId===photoId)??null)}))};
    }
    case 'certificates': {
      const d=await new CertificatesHandler().read(tx,context), reviews=await profileItemReviews(tx,context,'certificate');
      const today=(await tx.execute<{day:string}>(sql`select (current_timestamp at time zone 'Asia/Almaty')::date::text as day`)).rows[0]!.day;
      const acceptedSection=(await tx.execute<{accepted:boolean}>(sql`select profile_review_effective_section_acceptance(
        profile_review_effective_decision(${context.profileId},${context.organizationId},${context.revisionId}),${context.revisionId},${context.profileId},${context.organizationId}) as accepted`)).rows[0]?.accepted===true;
      return {certificates:d.editable.certificates.flatMap(row=>{
        const read=d.certificates.find(c=>c.identityId===row.identityId), review=reviews.get(row.identityId);
        // Availability is a capability, not the immutable SME fact. A legacy display status is not evidence.
        const verified=review?.outcome==='verified'&&(row.notHeld||
          (review.fileOutcome!=='rejected'&&(review.fileOutcome==='verified'||acceptedSection)&&read?.file?.versionId!==null&&read?.file?.versionId!==undefined));
        if(publicOnly&&!verified)return [];
        const {certificateTypeId:_type,fileId:_file,...business}=row;
        return [{...business,certificateType:read?.certificateType??null,verified,
          validity:row.notHeld?'absence' as const:!verified?'unverified' as const:
            row.expiresOn!==null&&row.expiresOn<today?'expired' as const:'valid' as const,
          file:catalogPublicFile(read?.file??null)}];
      })};
    }
    case 'documents': {
      const d=await new DocumentsHandler().read(tx,context),reviews=await profileItemReviews(tx,context,'document');
      const acceptedSection=(await tx.execute<{accepted:boolean}>(sql`select profile_review_effective_section_acceptance(profile_review_effective_decision(${context.profileId},${context.organizationId},${context.revisionId}),${context.revisionId},${context.profileId},${context.organizationId}) as accepted`)).rows[0]?.accepted===true;
      return {documents:d.editable.documents.flatMap(row=>{
        const read=d.documents.find(c=>c.identityId===row.identityId),review=reviews.get(row.identityId);
        const verified=review?.outcome==='verified'&&review.fileOutcome!=='rejected'&&(review.fileOutcome==='verified'||acceptedSection)&&!!read?.file?.versionId;
        if(publicOnly&&!verified)return [];
        return [{identityId:row.identityId,customName:row.customName,documentType:read?.documentType??null,
          verified,file:catalogPublicFile(read?.file??null)}];
      })};
    }
  }
}
export async function readCatalogVerifiedSections(tx: Database, contexts: Record<SectionKind,SectionContext>): Promise<CatalogVerifiedSections> {
  const result:Record<string,unknown>={};
  for(const kind of Object.keys(contexts) as SectionKind[])result[kind]=await readCatalogSection(tx,contexts[kind],kind,true);
  const parsed=catalogVerifiedSectionsSchema.parse(result);
  const held=new Set(parsed.certificates.certificates.filter(c=>!c.notHeld&&c.verified).map(c=>c.identityId));
  parsed.products.lines=parsed.products.lines.map(p=>({...p,certificateIdentityIds:p.certificateIdentityIds.filter(id=>held.has(id))}));
  return parsed;
}
/** Migration 0111 (delta v1.4): `catalog_visible.legal_form`. A bounded, partially migrated schema reads no form. */
export async function catalogLegalFormAvailable(tx: Database): Promise<boolean> {
  return (await tx.execute<{available:boolean}>(sql`select exists(select from pg_attribute where attrelid='public.catalog_visible'::regclass
    and attname='legal_form' and not attisdropped) as available`)).rows[0]?.available===true;
}
export async function catalogV2Available(tx: Database): Promise<boolean> {
  return (await tx.execute<{available:boolean}>(sql`select to_regclass('public.catalog_projection_section') is not null as available`)).rows[0]?.available===true;
}
