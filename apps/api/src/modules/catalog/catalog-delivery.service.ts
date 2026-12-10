import type { CatalogSelectionCapabilities } from './catalog-internal-query.js';
import { projectionCacheInstalledSql, projectionGuard } from './projection-guard.js';
import { privateWorkTenant } from './catalog-private-work.js';
import { assertOverviewFiltersAllowed } from './catalog-overview.js';
import {catalogAuthorityStream} from './catalog-authority-stream.js';
import { Inject, Injectable } from '@nestjs/common';
import type { CatalogFilter, CatalogProductMatch, Locale } from '@imbc/contracts';
import { sql, and } from 'drizzle-orm';
import { DB,type Database } from '../../database/database.module.js';
import { AuditService } from '../../common/audit.service.js';
import { ProblemException } from '../../common/problem.js';
import { catalogSnapshot } from './catalog-reader.js';
import type { AuthUser } from '../auth/auth.types.js';
import { CatalogService } from './catalog.service.js';
import { readCatalogExportRows, type CatalogExportWorkBudget } from './catalog-export-facts.js';
import { certificateToday } from '../profiles/certificates.handler.js';
import { catalogCsv,catalogXlsx } from './catalog-export.js';
import { catalogCompanyPdf } from './catalog-pdf.js';
import { OBJECT_STORAGE,type ObjectStorage } from '../files/object-storage.js';
import { ENV,type Env } from '../../config/env.js';
@Injectable()
export class CatalogDeliveryService{
 constructor(@Inject(DB)private readonly db:Database,private readonly audit:AuditService,private readonly catalog:CatalogService,
   @Inject(OBJECT_STORAGE)private readonly storage:ObjectStorage,@Inject(ENV)private readonly env:Env){}
 async pdf(actor:AuthUser,profileId:string,head=false){return catalogSnapshot(this.db,this.audit,actor,'catalog.search','/v1/catalog/companies/:profileId/pdf',async tx=>{
   const company=await this.catalog.publicCompany(tx,profileId,actor.role,actor);
   const locale=actor.locale==='en'||actor.locale==='kk'?actor.locale:'ru';
   const body=await catalogCompanyPdf(company,locale);
   // Generated PDFs have no file version; audit the authorized profile after rendering and before delivery.
   if(!head)await this.audit.record({userId:actor.id,organizationId:actor.organizationId,action:'file.downloaded',
     objectType:'manufacturer_profile',objectId:profileId},tx);
   return {body,filename:`IMBC-${company.bin.replace(/\D/g,'')}-${locale}.pdf`,mediaType:'application/pdf'};
 });}
 async prepareExport(tx:Database,actor:AuthUser,filters:CatalogFilter,scope:'all'|'visible',groupAndType:CatalogProductMatch,budget?:CatalogExportWorkBudget,lang?:Locale){
   const policy=await (await import('../../common/policy.js')).policyForTransaction(tx);
   if(policy.can(actor.role,'catalog.search','a_register')!==scope||(scope==='all'&&!policy.can(actor.role,'profile.read','b_manufacturer')))throw new ProblemException(403,'forbidden','Нет прав на это действие');
   // REV-04: «Статус профиля» в выгрузке — только у ролей IMBC со всеми профилями (scope `all`).
   // «Проверка Adata» (delta v1.4): разовая выгрузка каталога повторяет его выборку; плановая и рабочее место выгрузок
   // этот ключ не принимают по своим схемам.
   assertOverviewFiltersAllowed(filters,!!policy.can(actor.role,'tier.read_products','a_register'),undefined,undefined,scope==='all',true,
     !!policy.can(actor.role,'imbc_assessment.filter','a_register'));
   const selection = filters.register === 'published' ? 'visible' : scope;
   // Subscription upgrades and processing share the same database. Determine the available projection
   // inside this authority snapshot; neither an empty selection table nor revoked privileges are a fallback.
   const snapshot=(await tx.execute<CatalogSelectionCapabilities & { now: Date }>(sql`
     select current_timestamp as now, to_regclass('public.profile_tier_selection') is not null as "manualTier",
       to_regclass('public.admin_registry_state') is not null as "registryArchive", ${projectionCacheInstalledSql} as "projectionCache"`)).rows[0]!;
   const conditions=this.catalog.buildConditions(filters,selection==='all'?'internal':'public',groupAndType,privateWorkTenant(filters,actor,policy),snapshot.manualTier,snapshot.projectionCache);
   if(selection==='visible')conditions.push(projectionGuard(sql`catalog_visible.profile_id`,snapshot.projectionCache));
   const where=conditions.length?and(...conditions)!:sql`true`;
   const result=await readCatalogExportRows(tx,selection,where,certificateToday(new Date(snapshot.now)),{
     focal:!!policy.can(actor.role,'focal_point.read','b_manufacturer'),tier3:!!policy.can(actor.role,'tier.read_products','a_register'),
   },budget,snapshot,lang);
   return {...result,snapshotTime:new Date(snapshot.now).toISOString(),selectionBasis:selection==='all'?'internal_matched_profiles_verified_products':'visible_verified_products'};
 }
 async preview(actor:AuthUser,filters:CatalogFilter){return catalogSnapshot(this.db,this.audit,actor,'catalog.export','/v1/catalog/exports/preview',async(tx,auth)=>{
   const prepared=await this.prepareExport(tx,actor,filters,auth!.scope==='all'?'all':'visible','same-product');
   return {contractVersion:2,rowCount:prepared.rows.length,profileCount:prepared.eligibleIds.length,snapshotTime:prepared.snapshotTime,selectionBasis:prepared.selectionBasis};
 });}
 /** DBML1682: one-off output is streamed, not persisted. The authority snapshot remains owned until response consumption ends. */
 export(actor:AuthUser,filters:CatalogFilter,format:'csv'|'xlsx',signal?:AbortSignal,lang?:Locale){return catalogAuthorityStream(this.db,this.audit,actor,'catalog.export','/v1/catalog/exports',async(tx,auth)=>{
   const prepared=await this.prepareExport(tx,actor,filters,auth.scope==='all'?'all':'visible','same-product',undefined,lang);
   await this.audit.record({userId:actor.id,organizationId:actor.organizationId,action:'catalog.export',objectType:'catalog',diff:{format,filters,contractVersion:2,
     rowCount:prepared.rows.length,profileCount:prepared.eligibleIds.length,snapshotTime:prepared.snapshotTime,selectionBasis:prepared.selectionBasis}},tx);
   return {body:format==='csv'?catalogCsv(prepared.rows,lang):await catalogXlsx(prepared.rows,{snapshotTime:prepared.snapshotTime,filters},lang),
     filename:`manufacturers-${prepared.snapshotTime.slice(0,10)}.${format}`,mediaType:format==='csv'?'text/csv; charset=utf-8':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
     rowCount:prepared.rows.length,profileCount:prepared.eligibleIds.length,snapshotTime:prepared.snapshotTime,selectionBasis:prepared.selectionBasis,contractVersion:2 as const};
 },signal);}
}
