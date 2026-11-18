import { lpsOperatorQuerySchema,type LpsOperatorQuery } from "@imbc/contracts";
const arrays=["statusIds","commodityGroupIds","regionIds"] as const;
const singles=["q","lastUpdatedFrom","lastUpdatedTo","sort","direction","offset","limit"] as const;
export function readOperatorLpsParams(search:URLSearchParams,locale:string){
  const raw:Record<string,unknown>={locale};
  for(const [key] of search)if(![...arrays,...singles,"view"].some(allowed=>allowed===key))raw[key]=search.get(key);
  for(const key of arrays)if(search.has(key))raw[key]=search.getAll(key);
  for(const key of singles)if(search.has(key))raw[key]=search.getAll(key).length===1?search.get(key):search.getAll(key);
  if(search.has("view")&&(search.getAll("view").length!==1||!["table","dashboard"].includes(search.get("view")!)))raw.view=search.getAll("view");
  return lpsOperatorQuerySchema.safeParse(raw);
}
export function operatorLpsRequest(query:LpsOperatorQuery,dashboard=false){
  const p=new URLSearchParams();for(const key of arrays)for(const id of query[key])p.append(key,id);
  for(const key of ["q","lastUpdatedFrom","lastUpdatedTo"] as const)if(query[key])p.set(key,query[key]);p.set("locale",query.locale);
  if(!dashboard)for(const key of ["sort","direction","offset","limit"] as const)p.set(key,String(query[key]));return p.toString();
}
export function changeOperatorLpsParams(current:URLSearchParams,patch:Record<string,string|string[]|null>,reset=true){
  const next=new URLSearchParams(current);for(const [key,value]of Object.entries(patch)){next.delete(key);for(const item of Array.isArray(value)?value:value?[value]:[])next.append(key,item);}if(reset)next.delete("offset");return next;
}
