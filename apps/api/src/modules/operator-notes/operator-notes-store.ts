import {operatorNoteReadSchema,type OperatorNoteRead} from '@imbc/contracts';
import {sql} from 'drizzle-orm';
import {parseResponse} from '../../common/response.js';
import type {Database} from '../../database/database.module.js';
import type {OperatorNotesScope} from './operator-notes-scope.js';
export type OperatorNoteNative={id:string;profile_id:string;manufacturer_organization_id:string;operator_organization_id:string;
 author_id:string;body:string;created_at:string;deleted_at:string|null};
export async function normalizeOperatorNote(tx:Database,value:OperatorNoteNative):Promise<OperatorNoteNative>{
 return (await tx.execute<{row:OperatorNoteNative}>(sql`select operator_note_native_row(${JSON.stringify(value)}::jsonb) as row`)).rows[0]!.row;
}
export async function operatorNoteClock(tx:Database,before:OperatorNoteNative|null):Promise<string>{
 return (await tx.execute<{at:string}>(sql`select to_char(greatest(clock_timestamp(),${before?.created_at??null}::timestamptz+interval '1 microsecond')
  at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at`)).rows[0]!.at;
}
export async function operatorNoteView(tx:Database,row:OperatorNoteNative):Promise<OperatorNoteRead>{
 return parseResponse(operatorNoteReadSchema,(await tx.execute<{view:unknown}>(sql`select operator_note_view(${JSON.stringify(row)}::jsonb) as view`)).rows[0]!.view,'заметка оператора');
}
export async function lockedOperatorNote(tx:Database,scope:OperatorNotesScope,id:string):Promise<OperatorNoteNative|null>{
 return (await tx.execute<{row:OperatorNoteNative}>(sql`select operator_note_native_row(to_jsonb(n)) as row from operator_note n
  where n.id=${id} and n.profile_id=${scope.profileId} and n.manufacturer_organization_id=${scope.manufacturerOrganizationId}
  ${scope.operatorOrganizationId===null?sql``:sql`and n.operator_organization_id=${scope.operatorOrganizationId}`} for no key update`)).rows[0]?.row??null;
}
