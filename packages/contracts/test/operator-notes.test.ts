import {describe,it,expect} from 'vitest';
import {operatorNoteBodySchema as body,operatorNoteCreateSchema as create,operatorNoteDeleteSchema as remove,
 operatorNoteReadSchema as read,operatorNotesListSchema as list,operatorNoteHistorySchema as history} from '../src/operator-notes.js';
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`,
 at='2026-11-16T10:00:00.000001Z',later='2026-11-16T10:00:00.000002Z',
 note={id:id(1),profileId:id(2),manufacturerOrganizationId:id(3),operatorOrganizationId:id(4),operatorOrganizationName:'Operator',
 authorId:id(5),authorName:'Author',body:'Original note',createdAt:at,deletedAt:null,updatedAt:at};
describe('OPR22–24 immutable ClassD operator note contracts',()=>{
 it('preserves ordinary whitespace/text and exact Unicode code-point boundary',()=>{
  expect(create.parse({body:'  Text\n'}).body).toBe('  Text\n');expect(body.parse('😀'.repeat(10000)).length).toBe(20000);
  expect(body.safeParse('😀'.repeat(10001)).success).toBe(false);
 });
 it.each(['',' ','\t','\n','\u00a0','\ufeff','\u1680','\u2000\u2028\u2029\u202f\u205f\u3000','\u0000','a\ud800'])
  ('rejects Unicode blank or invalid PostgreSQL text %j',v=>expect(body.safeParse(v).success).toBe(false));
 it.each([{authorId:id(6)},{operatorOrganizationId:id(7)},{profileId:id(8)},{deletedAt:later},{createdAt:at},{body:'rewrite',expectedUpdatedAt:at}])
  ('rejects client-supplied immutable facts %j',v=>expect(create.safeParse({body:'note',...v}).success).toBe(false));
 it('delete is only a technical exact UTC6 CAS, never a body edit',()=>{
  expect(remove.parse({expectedUpdatedAt:at})).toEqual({expectedUpdatedAt:at});expect(remove.safeParse({expectedUpdatedAt:at,body:'rewrite'}).success).toBe(false);
  expect(remove.safeParse({expectedUpdatedAt:'2026-11-16T10:00:00.001Z'}).success).toBe(false);
 });
 it('live lists enforce profile/owner scope and omit deleted records',()=>{
  const p={profileId:id(2),manufacturerOrganizationId:id(3),operatorOrganizationId:id(4),canWrite:true,items:[note],total:1,offset:0,limit:50};
  expect(list.parse(p)).toEqual(p);expect(list.parse({...p,operatorOrganizationId:null,canWrite:false})).toBeDefined();
  for(const row of [{...note,profileId:id(9)},{...note,operatorOrganizationId:id(9)},{...note,deletedAt:later,updatedAt:later}])
   expect(list.safeParse({...p,items:[row]}).success).toBe(false);
  expect(list.safeParse({...p,items:[],total:1}).success).toBe(false);
 });
 it('history keeps full immutable origin and exact author-only deletion facts',()=>{
  const after={...note,deletedAt:later,updatedAt:later},entry={id:id(6),at:later,action:'operator_note.deleted',actorId:id(5),actorName:'Author',before:note,after};
  expect(history.parse({items:[entry],nextCursor:null})).toBeDefined();
  for(const e of [{...entry,actorId:id(9)},{...entry,after:{...after,body:'Changed'}},{...entry,before:null},{...entry,after:{...after,createdAt:later}},
   {...entry,before:{...after}},{...entry,at}])expect(history.safeParse({items:[e],nextCursor:null}).success).toBe(false);
  expect(read.safeParse({...note,deletedAt:at}).success).toBe(false);expect(read.safeParse({...note,updatedAt:later}).success).toBe(false);
 });
});
