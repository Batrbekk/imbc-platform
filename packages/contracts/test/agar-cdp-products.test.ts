import {describe,it,expect} from 'vitest';
import {agarCdpProductOptionsQuerySchema as query,agarCdpProductOptionsSchema as response} from '../src/agar-cdp-products.js';
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const item={productLineIdentityId:id(1),nameEn:'Valve',nameRu:'Клапан',sectionRevisionId:id(2),isCurrent:true,descriptorSource:'current',recordId:null};
const page={profileId:id(3),organizationId:id(4),sectionRevisionId:id(2),items:[item],total:1,offset:0,limit:50};
describe('AGAR canonical product navigation contract',()=>{
 it('supports bounded pages and exact case-normalized selected IDs independently of paging',()=>{
  expect(query.parse({})).toEqual({ids:null,offset:0,limit:50});
  expect(query.parse({offset:'100',limit:'25'})).toEqual({ids:null,offset:100,limit:25});
  expect(query.parse({ids:id(1).toUpperCase()+','+id(2)})).toEqual({ids:[id(1),id(2)],offset:0,limit:100});
 });
 it.each([{ids:''},{ids:'not-a-uuid'},{ids:id(1)+','+id(1).toUpperCase()},{ids:id(1),offset:'0'},
  {ids:id(1),limit:'50'},{ids:[id(1)]},{organizationId:id(4)},{offset:''},{offset:'-1'},{offset:'1.1'},
  {limit:'101'},{limit:['1','2']},{offset:'1000001'},{ids:Array.from({length:101},(_,i)=>id(i+1)).join(',')}])
  ('rejects malformed/duplicate/overbroad query %j',value=>expect(query.safeParse(value).success).toBe(false));
 it('keeps exact current names and honest retained/unavailable names without inventing values',()=>{
  expect(response.parse(page)).toEqual(page);
  expect(response.parse({...page,items:[{...item,isCurrent:false,descriptorSource:'retained'}]}).items[0]?.nameRu).toBe('Клапан');
  expect(response.parse({...page,items:[{...item,isCurrent:false,descriptorSource:'unavailable',nameEn:null,nameRu:null,
   sectionRevisionId:null,recordId:id(5)}]}).items[0]?.nameEn).toBeNull();
 });
 it.each([{...item,descriptorSource:'retained'},{...item,sectionRevisionId:id(9)},
  {...item,isCurrent:false,descriptorSource:'unavailable',sectionRevisionId:null},
  {...item,isCurrent:false,descriptorSource:'unavailable',sectionRevisionId:null,nameEn:null,nameRu:null},
  {...item,kind:'cdp'}])('rejects inconsistent or leaking product metadata %j',value=>
  expect(response.safeParse({...page,items:[value]}).success).toBe(false));
 it('rejects duplicate identities and incoherent pagination',()=>{
  expect(response.safeParse({...page,items:[item,item],total:2}).success).toBe(false);
  expect(response.safeParse({...page,total:0}).success).toBe(false);
  expect(response.safeParse({...page,offset:1}).success).toBe(false);
  expect(response.parse({...page,items:[],offset:1}).items).toEqual([]);
 });
});
