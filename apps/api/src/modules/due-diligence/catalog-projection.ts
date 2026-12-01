import { catalogCompanyNames } from '../catalog/catalog-company-name.js';
import { COMMODITY_GROUPS, SECTION_KINDS, type SectionKind } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import { MainInformationHandler } from '../profiles/main-information.handler.js';
import { ContactsHandler } from '../profiles/contacts.handler.js';
import { PersonnelHandler } from '../profiles/personnel.handler.js';
import { ProductsHandler } from '../profiles/products.handler.js';
import { ProductionHandler } from '../profiles/production.handler.js';
import { CertificatesHandler } from '../profiles/certificates.handler.js';
import { DocumentsHandler } from '../profiles/documents.handler.js';
import { validateProfileRevisionGraph, type ExactProfileRevisionMap } from '../profiles/profile-publication-graph.js';
import { reconcileSiteSurveyPublication } from '../site-survey/survey-publication-state.js';
import { loadSiteSurveyState } from '../site-survey/survey-state.js';
import type { SurveyPublicationObservation } from '../site-survey/survey-operation.js';
import { catalogV2Available, readCatalogVerifiedSections } from '../catalog/catalog-company-projector.js';
import { clearCatalogTier3Products, rebuildCatalogTier3Products } from '../agar-cdp/agar-cdp-tier3.js';

type Scope = { profileId: string; organizationId: string };
type Pointer = { kind: SectionKind; sectionId: string; revisionId: string; state: string };
const unique = (items: (string | null | undefined)[]) => [...new Set(items.filter((s): s is string => Boolean(s)))];

/**
 * A real projection writer, shared by review publication and DD replacement. Caller owns the profile
 * NO KEY UPDATE lock. Only seven exact verified revisions are read: neither working/frozen candidates
 * nor latest EO/Adata values can enter catalog search, page, exports or pull API.
 */
export async function rebuildVerifiedCatalogProjection(
  tx: Database,
  scope: Scope,
  surveyObservation?: SurveyPublicationObservation,
  mode: 'publication' | 'projection_only' = 'publication',
): Promise<boolean> {
  // Survey generations are independent of DD visibility, including a hidden profile's deferred notice.
  const survey = mode === 'projection_only'
    ? await loadSiteSurveyState(tx, scope)
    : await reconcileSiteSurveyPublication(tx, scope, surveyObservation);
  const profile = (
    await tx.execute<{
      status: string;
      result: string | null;
      verifiedAt: string | null;
      updateStatus: string;
      pendingChanges: boolean;
      bin: string;
      organizationName: string;
      checkedOn: string | null;
      enhancedDone: boolean;
      profileRegisteredAt: string;
    }>(sql`
    select p.registered_at as "profileRegisteredAt",p.status,d.result,to_char(p.verified_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "verifiedAt",
      coalesce(p.update_status,'active') as "updateStatus",p.has_pending_changes as "pendingChanges",o.bin,o.name as "organizationName",
      d.checked_on::text as "checkedOn",coalesce(d.enhanced='done',false) as "enhancedDone"
    from manufacturer_profile p join organizations o on o.id=p.organization_id
    left join due_diligence_record d on d.profile_id=p.id and d.organization_id=p.organization_id
    where p.id=${scope.profileId} and p.organization_id=${scope.organizationId}`)
  ).rows[0];
  const hide = async () => {
    await clearCatalogTier3Products(tx, scope);
    await tx.execute(sql`delete from catalog_visible where profile_id=${scope.profileId}`);
    return false;
  };
  if (
    !profile ||
    profile.status !== 'verified' ||
    !['green', 'amber'].includes(profile.result ?? '') ||
    !profile.verifiedAt
  )
    return hide();
  const pointers = (
    await tx.execute<Pointer>(sql`
    select s.kind,s.id as "sectionId",r.id as "revisionId",r.state
    from profile_section s join section_revision r on r.id=s.verified_revision_id
      and r.profile_section_id=s.id and r.organization_id=s.organization_id
    where s.profile_id=${scope.profileId} and s.organization_id=${scope.organizationId}
    order by s.kind for share of s,r`)
  ).rows;
  if (
    pointers.length !== SECTION_KINDS.length ||
    new Set(pointers.map((p) => p.kind)).size !== SECTION_KINDS.length ||
    pointers.some((p) => p.state !== 'verified')
  )
    return hide();
  const revisions = Object.fromEntries(pointers.map((p) => [p.kind, p.revisionId])) as ExactProfileRevisionMap;
  if (!(await validateProfileRevisionGraph(tx, { ...scope, revisions })).valid) return hide();
  const context = (kind: SectionKind) => ({
    ...scope,
    sectionId: pointers.find((p) => p.kind === kind)!.sectionId,
    revisionId: revisions[kind],
  });
  // Reads are deliberately sequential on a single SQL connection, with the revision pins held throughout.
  const main = await new MainInformationHandler().read(tx, context('main_information'));
  const contacts = await new ContactsHandler().read(tx, context('contacts'));
  const personnel = await new PersonnelHandler().read(tx, context('personnel'));
  const products = await new ProductsHandler().read(tx, context('products'));
  const production = await new ProductionHandler().read(tx, context('production'));
  const certificates = await new CertificatesHandler().read(tx, context('certificates'));
  const documents = await new DocumentsHandler().read(tx, context('documents'));
  // A retained pre37 migration fixture has no explicit boolean cooperation model.
  // Its unresolved legacy marks do not become fabricated confirmed cooperation.
  const hasCooperation = (await tx.execute<{ exists: boolean }>(sql`select to_regclass('public.works_with_mark') is not null as exists`)).rows[0]!.exists;
  const flags = hasCooperation
    ? (await tx.execute<{ worksWithCount: number }>(sql`select works_with_major_count(${scope.profileId}) as "worksWithCount"`)).rows[0]!
    : { worksWithCount: 0 };
  const focal = contacts.contacts.find((c) => c.isFocalPoint);
  // Delta v1.4: short display names and the short legal form (ТОО, АО…); the search keeps the full names too.
  const {nameRu,nameEn,legalForm,nameNormalized:normalizedNames} = catalogCompanyNames(profile.bin,profile.organizationName,
    main.legalInformation.legalName,main.legalInformation.alternativeName,main.legalInformation.legalForm);
  const mainTnved = products.lines.find((line) => line.tnVedCode?.trim())?.tnVedCode ?? null;
  const region = main.selectedRegions[0]?.code ?? '';
  const publicCertificates = certificates.certificates.filter((c) => c.status === 'verified' || c.status === 'expired');
  const typeFor = (id: string) =>
    publicCertificates.find((c) => c.identityId === id)?.certificateType?.code ??
    certificates.editable.certificates.find((c) => c.identityId === id)?.customTypeName;
  const certificateTypes = unique(publicCertificates.map((c) => typeFor(c.identityId)));
  const certificateDates = Object.fromEntries(
    certificateTypes.map((type) => {
      const applicable = certificates.editable.certificates.filter(
        (c) => publicCertificates.some((p) => p.identityId === c.identityId) && typeFor(c.identityId) === type,
      );
      const dates = applicable.flatMap((c) => (c.expiresOn ? [c.expiresOn] : [])).sort();
      return [type, applicable.some((c) => c.expiresOn === null) ? null : (dates.at(-1) ?? null)];
    }),
  );
  const commodityGroups = unique(products.selectedReferences.commodityTypes.map((t) => t.group?.code)).filter(
    (g): g is (typeof COMMODITY_GROUPS)[number] => COMMODITY_GROUPS.includes(g as (typeof COMMODITY_GROUPS)[number]),
  );
  const headcount = personnel.totalHeadcount;
  if (await catalogV2Available(tx)) {
    const sections = await readCatalogVerifiedSections(tx, Object.fromEntries(SECTION_KINDS.map(kind=>[kind,context(kind)])) as Record<SectionKind, ReturnType<typeof context>>);
    const regions = unique(sections.main_information.sites.map(site=>site.regionCode)).sort();
    const held = sections.certificates.certificates.filter(c=>c.verified&&!c.notHeld);
    const types = unique(held.map(c=>c.certificateType?.code??c.customTypeName));
    const dates = Object.fromEntries(types.map(type=>{
      const rows=held.filter(c=>(c.certificateType?.code??c.customTypeName)===type);
      return [type,rows.some(c=>c.expiresOn===null)?null:rows.map(c=>c.expiresOn!).sort().at(-1)??null];
    }));
    const safeCard = {companyPhone:main.editable.companyPhone,companyEmail:main.editable.contactEmail,
      focalPoint:focal&&focal.fullName&&focal.position&&focal.email&&focal.phone?{fullName:focal.fullName,position:focal.position,email:focal.email,phone:focal.phone}:null,
      diligence:{checkedOn:profile.checkedOn,enhancedDone:profile.enhancedDone},siteSurveySummary:survey.summary,
      profileRegisteredAt:new Date(profile.profileRegisteredAt).toISOString(),legalName:main.legalInformation.legalName,
      suppliedNameEn:main.legalInformation.alternativeName,verifiedRevisionIds:revisions,verifiedSections:sections};
    const header={bin:profile.bin,name_en:nameEn,name_ru:nameRu,name_normalized:normalizedNames,legal_form:legalForm,region:regions[0]??'',
      commodity_groups:commodityGroups,commodity_types:unique(products.selectedReferences.commodityTypes.map(t=>t.code)),
      tnved_codes:unique(products.lines.map(p=>p.tnVedCode)),kpved_codes:unique(products.lines.flatMap(p=>p.kpved.map(k=>k.code))),
      oked_codes:unique(main.legalInformation.oked.map(o=>o.code)),certificate_types:types,certificates_valid_until:dates,
      main_tnved:products.lines.find(p=>p.tnVedCode?.trim())?.tnVedCode??null,headcount_total:headcount,
      site_surveyed:survey.summary.siteSurveyed,unified_register:main.registry.registered===true,update_status:profile.updateStatus,
      pending_changes:profile.pendingChanges,verified_at:profile.verifiedAt,card:safeCard};
    await tx.execute(sql`select catalog_replace_projection(${scope.profileId},${scope.organizationId},${JSON.stringify(header)}::jsonb,
      ${JSON.stringify(revisions)}::jsonb,${JSON.stringify(regions)}::jsonb)`);
    await rebuildCatalogTier3Products(tx,scope,revisions);
    return true;
  }
  const card = {
    companyPhone: main.editable.companyPhone,
    companyEmail: main.editable.contactEmail,
    focalPoint:
      focal && focal.fullName && focal.position && focal.email && focal.phone
        ? { fullName: focal.fullName, position: focal.position, email: focal.email, phone: focal.phone }
        : null,
    diligence: { checkedOn: profile.checkedOn, enhancedDone: profile.enhancedDone },
    siteSurveySummary: survey.summary,
    verifiedRevisionIds: revisions,
    // Explicit allow-list excludes Main login identity and Class C connector state/evidence.
    verifiedSections: {
      main_information: {
        bin: main.bin,
        editable: main.editable,
        selectedRegions: main.selectedRegions,
        legalInformation: main.legalInformation,
        registry: main.registry,
      },
      contacts: { contacts: contacts.contacts.filter((c) => !c.isFocalPoint) },
      personnel,
      products,
      production,
      certificates,
      documents,
    },
  };
  await tx.execute(sql`
    insert into catalog_visible(profile_id,organization_id,bin,name_en,name_ru,name_normalized,region,
      commodity_groups,commodity_types,tnved_codes,kpved_codes,oked_codes,certificate_types,certificates_valid_until,
      main_tnved,headcount_total,site_surveyed,unified_register,works_with_count,update_status,pending_changes,verified_at,card,refreshed_at)
    values (${scope.profileId},${scope.organizationId},${profile.bin},${nameEn},${nameRu},${normalizedNames},${region},
      ${sql.param(commodityGroups)}::commodity_group[],${sql.param(unique(products.selectedReferences.commodityTypes.map((t) => t.code)))}::text[],
      ${sql.param(unique(products.lines.map((p) => p.tnVedCode)))}::text[],${sql.param(unique(products.lines.flatMap((p) => p.kpved.map((k) => k.code))))}::text[],
      ${sql.param(unique(main.legalInformation.oked.map((o) => o.code)))}::text[],${sql.param(certificateTypes)}::text[],${JSON.stringify(certificateDates)}::jsonb,
      ${mainTnved},${headcount},${survey.summary.siteSurveyed},${main.registry.registered === true},${flags.worksWithCount},
      ${profile.updateStatus}::update_status,${profile.pendingChanges},${profile.verifiedAt}::timestamptz,${JSON.stringify(card)}::jsonb,clock_timestamp())
    on conflict(profile_id) do update set organization_id=excluded.organization_id,bin=excluded.bin,name_en=excluded.name_en,
      name_ru=excluded.name_ru,name_normalized=excluded.name_normalized,region=excluded.region,commodity_groups=excluded.commodity_groups,
      commodity_types=excluded.commodity_types,tnved_codes=excluded.tnved_codes,kpved_codes=excluded.kpved_codes,oked_codes=excluded.oked_codes,
      certificate_types=excluded.certificate_types,certificates_valid_until=excluded.certificates_valid_until,main_tnved=excluded.main_tnved,
      headcount_total=excluded.headcount_total,site_surveyed=excluded.site_surveyed,unified_register=excluded.unified_register,
      works_with_count=excluded.works_with_count,update_status=excluded.update_status,pending_changes=excluded.pending_changes,
      verified_at=excluded.verified_at,card=excluded.card,refreshed_at=excluded.refreshed_at`);
  await rebuildCatalogTier3Products(tx, scope, revisions);
  return true;
}
