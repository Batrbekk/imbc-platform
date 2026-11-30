import { lpsEvidenceQuerySchema, lpsOperatorEvidencePageSchema, lpsOperatorProjectSchema, lpsProjectQuerySchema, lpsProjectOverviewQuerySchema, lpsProjectOverviewSchema, lpsProjectSchema, lpsProjectListSchema, type LpsProjectOverviewQuery, lpsOperatorDashboardQuerySchema, lpsOperatorDashboardSchema, lpsOperatorEntrySchema, lpsOperatorListSchema, lpsOperatorQuerySchema, lpsUuidSchema, type LpsOperatorFilters } from '@imbc/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { actorTransaction, notFound } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { policyForTransaction } from '../../common/policy.js';
import { ProblemException } from '../../common/problem.js';
import { PG_POOL, type Database } from '../../database/database.module.js';
import type { AuthUser } from '../auth/auth.types.js';
import { LPS_AUDIT_ROUTES, type LpsAuditRoute } from './lps-audit-routes.js';
import { lpsOperatorCounts, lpsOperatorPage, lpsOperatorReferences, publicOperatorReference } from './lps-operator-query.js';
import { readLpsPortfolio, readLpsProjectDetails, readLpsProjectOverview, readLpsProjects } from './lps-projects-read.js';
import { listLpsEvidence } from './lps-evidence.js';
import { readLpsOperatorEntries } from './lps-operator-read.js';

type Context={actor:AuthUser;ip:string|null};
/** Кто читает реестр проектов (OP-04): оператор, директор IMBC, эксперт IMBC, который ведёт проекты (SME, прототип `localization`), и администратор IMBC (ADM-03). */
export type LpsProjectReader='operator'|'director'|'expert'|'administrator';
class OperatorScopeDenied extends ProblemException { constructor(){super(403,'forbidden','Нет прав на операторский реестр LPS');} }
const logger=new Logger('LpsOperator');
@Injectable()
export class LpsOperatorService {
  constructor(@Inject(PG_POOL) private readonly pool:pg.Pool,private readonly audit:AuditService){}
  private async run<T>(c:Context,action:'lps.read'|'lps.dashboard',route:LpsAuditRoute,work:(tx:Database)=>Promise<T>,reader:LpsProjectReader='operator'){
    try{return await actorTransaction(this.pool,this.audit,c.actor,{action,route,ip:c.ip},async tx=>{
      const actor=(await tx.execute<{role:string;organizationId:string;type:string}>(sql`select a.role,a.organization_id "organizationId",o.type
        from user_accounts a join organizations o on o.id=a.organization_id where a.id=${c.actor.id} and a.state='active' for share of o`)).rows[0];
      if(!actor||actor.role!==reader||actor.role!==c.actor.role||actor.organizationId!==c.actor.organizationId||actor.type!==(reader==='operator'?'operator':'imbc')||c.actor.organizationType!==actor.type) throw new OperatorScopeDenied();
      if((await policyForTransaction(tx)).can(reader,action,'g_lps')!=='all')throw new OperatorScopeDenied();
      await tx.execute(sql`select pg_advisory_xact_lock_shared(2146711107,3)`);
      await tx.execute(sql`select pg_advisory_xact_lock_shared(2146711110,0)`);
      return work(tx);
    });}catch(error){
      if(error instanceof OperatorScopeDenied)try{await this.audit.record({userId:c.actor.id,organizationId:c.actor.organizationId,action,objectType:'route',objectId:route,outcome:'denied',ip:c.ip});}catch{logger.warn('LPS operator denial audit unavailable');}
      throw error;
    }
  }
  private async filterReferences(tx:Database,filters:LpsOperatorFilters & Partial<LpsProjectOverviewQuery>){
    const expected=new Map<string,string>();
    for(const [values,dictionary] of [[filters.statusIds,'lps_status'],[filters.commodityGroupIds,'commodity_group'],[filters.regionIds,'region'],[filters.commodityTypeIds??[],'commodity_type']] as const)
      for(const id of values)if(id!=='unknown'){
        if(expected.has(id)&&expected.get(id)!==dictionary)throw new ProblemException(400,'validation','Недопустимый фильтр');
        expected.set(id,dictionary);
      }
    if(!expected.size)return;
    const rows=(await tx.execute<{id:string;dictionary:string}>(sql`select e.id,d.code dictionary from dictionary_entry e join dictionary d on d.id=e.dictionary_id where e.id=any(${sql.param([...expected.keys()])}::uuid[])`)).rows;
    if(rows.length!==expected.size||rows.some(row=>expected.get(row.id)!==row.dictionary))throw new ProblemException(400,'validation','Недопустимый фильтр');
  }
  list(c:Context,rawQuery:unknown){const query=lpsOperatorQuerySchema.parse(rawQuery);return this.run(c,'lps.read',LPS_AUDIT_ROUTES.operatorEntries,async tx=>{
    await this.filterReferences(tx,query);const page=await lpsOperatorPage(tx,query),graph=await readLpsOperatorEntries(tx,page.ids,query.locale);
    return lpsOperatorListSchema.parse({total:page.total,offset:query.offset,limit:query.limit,items:page.ids.map(id=>graph.get(id))});
  });}
  entry(c:Context,rawId:unknown,locale='kk'){const id=lpsUuidSchema.parse(rawId);return this.run(c,'lps.read',LPS_AUDIT_ROUTES.operatorEntry,async tx=>{
    const row=(await readLpsOperatorEntries(tx,[id],locale)).get(id);if(!row)throw notFound();return lpsOperatorEntrySchema.parse(row);
  });}
  dashboard(c:Context,rawQuery:unknown){const {locale,...filters}=lpsOperatorDashboardQuerySchema.parse(rawQuery);return this.run(c,'lps.dashboard',LPS_AUDIT_ROUTES.operatorDashboard,async tx=>{
    await this.filterReferences(tx,filters);return this.dashboardData(tx,filters,locale);
  });}
  private async dashboardData(tx:Database,filters:LpsOperatorFilters & Partial<LpsProjectOverviewQuery>,locale:string){const counts=await lpsOperatorCounts(tx,filters),refs=await lpsOperatorReferences(tx,[...new Set(counts.flatMap(row=>row.id?[row.id]:[]))],locale);
    const buckets=(kind:'status'|'group'|'region')=>counts.filter(row=>row.kind===kind).map(row=>({reference:row.id?publicOperatorReference(refs.get(row.id)!):null,count:row.count})).sort((a,b)=>{
      if(!a.reference)return b.reference?1:0;if(!b.reference)return -1;
      return refs.get(a.reference.id)!.referenceOrder-refs.get(b.reference.id)!.referenceOrder;
    });
    return lpsOperatorDashboardSchema.parse({totalEntries:counts.find(row=>row.kind==='total')!.count,totalCompanies:counts.find(row=>row.kind==='company')!.count,statuses:buckets('status'),commodityGroups:buckets('group'),regions:buckets('region')});
   }

  private async canLinkCatalog(tx: Database,reader:LpsProjectReader) {
    const scope = (await policyForTransaction(tx)).can(reader, 'catalog.search', 'a_register');
    return scope === 'all' || scope === 'visible';
  }
  projects(c:Context,rawQuery:unknown,reader:LpsProjectReader='operator') {
    const query=lpsProjectQuerySchema.parse(rawQuery);
    return this.run(c,'lps.read',{operator:LPS_AUDIT_ROUTES.operatorProjects,director:LPS_AUDIT_ROUTES.directorProjects,expert:LPS_AUDIT_ROUTES.expertProjects,administrator:LPS_AUDIT_ROUTES.administratorProjects}[reader],async tx=>{
      await this.filterReferences(tx,query);
      const page=await lpsOperatorPage(tx,query),graph=await readLpsProjects(tx,page.ids,query.locale,await this.canLinkCatalog(tx,reader));
      return lpsProjectListSchema.parse({total:page.total,offset:query.offset,limit:query.limit,items:page.ids.map(id=>graph.get(id))});
    },reader);
  }
  project(c:Context,rawId:unknown,locale='kk',reader:LpsProjectReader='operator') {
    const id=lpsUuidSchema.parse(rawId);
    return this.run(c,'lps.read',{operator:LPS_AUDIT_ROUTES.operatorProject,director:LPS_AUDIT_ROUTES.directorProject,expert:LPS_AUDIT_ROUTES.expertProject,administrator:LPS_AUDIT_ROUTES.administratorProject}[reader],async tx=>{
      const row=(await readLpsProjects(tx,[id],locale,await this.canLinkCatalog(tx,reader))).get(id);
      if(!row)throw notFound();
      // Owner decision 30.11.2026 (delta v1.4, instead of LPS-09): the operator's card carries every field of the record;
      // IMBC staff read the same record through the staff register.
      if(reader==='operator'){const details=await readLpsProjectDetails(tx,id,locale);if(!details)throw notFound();return lpsOperatorProjectSchema.parse({...row,details});}
      return lpsProjectSchema.parse(row);
    },reader);
  }
  /** The project's attachments for the operator: original source rows and the accepted import plan, read only. */
  projectEvidence(c:Context,rawId:unknown,rawQuery:unknown) {
    const id=lpsUuidSchema.parse(rawId),query=lpsEvidenceQuerySchema.parse(rawQuery);
    return this.run(c,'lps.read',LPS_AUDIT_ROUTES.operatorProjectEvidence,async tx=>{
      const page=await listLpsEvidence(tx,this.audit,c,id,query);
      return lpsOperatorEvidencePageSchema.parse({...page,items:page.items.map(({currentResolution:_imbc,...row})=>row)});
    });
  }
  projectOverview(c:Context,rawQuery:unknown,reader:LpsProjectReader='operator') {
    const query=lpsProjectOverviewQuerySchema.parse(rawQuery);
    return this.run(c,'lps.dashboard',{operator:LPS_AUDIT_ROUTES.operatorProjectOverview,director:LPS_AUDIT_ROUTES.directorProjectOverview,expert:LPS_AUDIT_ROUTES.expertProjectOverview,administrator:LPS_AUDIT_ROUTES.administratorProjectOverview}[reader],async tx=>{
      await this.filterReferences(tx,query);
      const counts=await this.dashboardData(tx,{...query,statusIds:[],potentials:[]},query.locale);
      const portfolio=await readLpsPortfolio(tx,query,reader);
      return lpsProjectOverviewSchema.parse({...counts,...await readLpsProjectOverview(tx,query),...(portfolio?{portfolio}:{})});
    },reader);
  }
}
