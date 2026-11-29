import { lpsOperatorQuerySchema,lpsProjectQuerySchema,type LpsOperatorQuery,type LpsProjectQuery } from "@imbc/contracts";

const arrays=["statusIds","commodityGroupIds","regionIds"] as const;
const projectArrays=["potentials","commodityTypeIds"] as const;
const singles=["q","lastUpdatedFrom","lastUpdatedTo","sort","direction","offset","limit"] as const;

export function readOperatorLpsParams(search: URLSearchParams, locale: string, projectMode: true, initialPhonePage?: boolean): ReturnType<typeof lpsProjectQuerySchema.safeParse>;
export function readOperatorLpsParams(search: URLSearchParams, locale: string, projectMode?: false): ReturnType<typeof lpsOperatorQuerySchema.safeParse>;
export function readOperatorLpsParams(search: URLSearchParams, locale: string, projectMode: boolean, initialPhonePage?: boolean): ReturnType<typeof lpsProjectQuerySchema.safeParse> | ReturnType<typeof lpsOperatorQuerySchema.safeParse>;
export function readOperatorLpsParams(search: URLSearchParams, locale: string, projectMode=false,initialPhonePage=false) {
  // OP-04: the original phone opens ten projects; existing offset links retain their API page size.
  const raw:Record<string,unknown>={locale,...(projectMode&&initialPhonePage&&!search.has("offset")?{limit:10}:{})};
  const keys=projectMode?[...arrays,...projectArrays]:arrays;
  for(const [key] of search)if(![...keys,...singles,"view"].some(allowed=>allowed===key))raw[key]=search.get(key);
  for(const key of keys)if(search.has(key))raw[key]=search.getAll(key);
  for(const key of singles)if(search.has(key))raw[key]=search.getAll(key).length===1?search.get(key):search.getAll(key);
  if(search.has("view")&&(search.getAll("view").length!==1||!(projectMode?["table","dashboard","cards"]:["table","dashboard"]).includes(search.get("view")!)))raw.view=search.getAll("view");
  return projectMode?lpsProjectQuerySchema.safeParse(raw):lpsOperatorQuerySchema.safeParse(raw);
}
export function operatorLpsRequest(query:LpsOperatorQuery|LpsProjectQuery,dashboard=false){
  const p=new URLSearchParams();for(const key of arrays)for(const id of query[key])p.append(key,id);
  if("potentials" in query)for(const key of projectArrays)for(const id of query[key])p.append(key,id);
  for(const key of ["q","lastUpdatedFrom","lastUpdatedTo"] as const)if(query[key])p.set(key,query[key]);p.set("locale",query.locale);
  if(!dashboard)for(const key of ["sort","direction","offset","limit"] as const)p.set(key,String(query[key]));return p.toString();
}
export function changeOperatorLpsParams(current:URLSearchParams,patch:Record<string,string|string[]|null>,reset=true){
  const next=new URLSearchParams(current);for(const [key,value]of Object.entries(patch)){next.delete(key);for(const item of Array.isArray(value)?value:value?[value]:[])next.append(key,item);}if(reset)next.delete("offset");return next;
}
