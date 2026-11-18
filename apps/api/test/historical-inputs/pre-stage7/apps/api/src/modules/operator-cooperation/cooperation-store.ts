import {sql} from 'drizzle-orm';
import {cooperationOwnMarkSchema,cooperationReviewMarkSchema} from '@imbc/contracts';
import {parseResponse} from '../../common/response.js';
import type {Database} from '../../database/database.module.js';
import type {CooperationScope} from './cooperation-scope.js';
export type CooperationNative={id:string,profile_id:string,manufacturer_organization_id:string,operator_organization_id:string,request_id:string,requested:boolean,confirmed:boolean|null,created_by:string,created_at:string,requested_by:string,requested_at:string,updated_at:string,decision:'waiting'|'validated'|'rejected',decided_by:string|null,decided_at:string|null};
export async function normalize(tx:Database,r:CooperationNative):Promise<CooperationNative>{return(await tx.execute<{row:CooperationNative}>(sql`select works_with_native_row(${JSON.stringify(r)}::jsonb)row`)).rows[0]!.row;}
export async function clock(tx:Database,r:CooperationNative|null){return(await tx.execute<{at:string}>(sql`select to_char(greatest(clock_timestamp(),${r?.updated_at??null}::timestamptz+interval '1 microsecond') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')at`)).rows[0]!.at;}
export async function locked(tx:Database,s:CooperationScope,id:string|null=null){return(await tx.execute<{row:CooperationNative}>(sql`select works_with_native_row(to_jsonb(m))row from works_with_mark m where m.profile_id=${s.profileId} and m.manufacturer_organization_id=${s.manufacturerOrganizationId} ${s.operatorOrganizationId===null?sql``:sql`and m.operator_organization_id=${s.operatorOrganizationId}`} ${id===null?sql``:sql`and m.id=${id}`} for no key update`)).rows[0]?.row??null;}
export async function view(tx:Database,r:CooperationNative,staff:boolean){const v=(await tx.execute<{view:unknown}>(sql`select works_with_view(${JSON.stringify(r)}::jsonb,${staff})view`)).rows[0]!.view;return staff?parseResponse(cooperationReviewMarkSchema,v,'сотрудничество'):parseResponse(cooperationOwnMarkSchema,v,'сотрудничество');}
export async function majorCount(tx:Database,p:string){return(await tx.execute<{n:number}>(sql`select works_with_major_count(${p})n`)).rows[0]!.n;}
