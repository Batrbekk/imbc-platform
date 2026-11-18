import { act, screen, waitFor, fireEvent } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Component as ActualAgarRoute } from "@/routes/app/agar-cdp";
import { OwnAgarCdpStatuses } from "@/features/agar-cdp/public";
import { ownProductsSchema } from "@imbc/contracts";
import { renderRoute } from "./support/render";
import { stubApi, type ApiReply } from "./support/api";
import { ownProfile } from "./support/profile-fixtures";
import { BASE, PROFILE, PRODUCT, RECORD, URL, me, page, product, row, optionPage, uuid } from "./support/agar-cdp";
import en from "../messages/en.json";
const t = en.agarCdp;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status, headers:{"content-type":"application/json"}});
const B = uuid(920), BORG = uuid(921), BPRODUCT = uuid(922), BRECORD = uuid(923);
const BURL = `/imbc/profiles/${B}/agar-cdp`, BBASE = `/api/v1/profiles/${B}/agar-cdp`;
function twoProfiles(overrides: Record<string, ApiReply> = {}) {
  const fetch = stubApi({
    "GET /api/auth/me": {body:me("expert")},
    [`GET ${BASE}`]: {body:page()},
    [`GET ${BASE}/product-options`]: url => json({...optionPage(),limit:url.searchParams.has("ids")?100:25}),
    [`GET ${BASE}/${RECORD}`]: {body:row()},
    [`GET ${BBASE}`]: {body:{...page([row({id:BRECORD,profileId:B,organizationId:BORG,productLineIdentityId:BPRODUCT})]), profileId:B,organizationId:BORG,organizationName:"Astra company B"}},
    [`GET ${BBASE}/product-options`]: url => json({...optionPage([product({productLineIdentityId:BPRODUCT,recordId:BRECORD,nameEn:"Astra B product"})]),profileId:B,organizationId:BORG,limit:url.searchParams.has("ids")?100:25}),
    [`GET ${BBASE}/${BRECORD}`]: {body:row({id:BRECORD,profileId:B,organizationId:BORG,productLineIdentityId:BPRODUCT,comment:"Astra B comment"})},
    ...overrides,
  });
  return {...renderRoute(URL,{locale:"en",routes:[{path:"/imbc/profiles/:profileId/agar-cdp",Component:ActualAgarRoute}]}),fetch};
}
async function open(user: ReturnType<typeof twoProfiles>["user"]) {
  await user.click((await screen.findAllByRole("button",{name:t.openRecord}))[0]);
  await screen.findByRole("textbox",{name:t.comment});
}
function products() {
  return ownProductsSchema.parse({kind:"products",available:true,profileStatus:"verified",revisionId:uuid(930),revisionState:"verified",revisionOrigin:"manufacturer",editVersion:0,savedAt:null,readOnly:false,hasWorkingChanges:false,completeness:{percent:100,missing:[]},data:{
    editable:{products:[],unifiedRegisterExtractId:null},
    lines:[{identityId:PRODUCT,source:"manual",nameEn:"Astra protected product name",nameRu:null,commodityTypeId:null,tnVedCode:null,tnVedEntryId:null,kpved:[],capacityQuantity:null,capacityUnitId:null,capacityText:null,inCountryValueShare:null,enstruCode:null,enstruName:null,unifiedRegisterRegistrationNumber:null,unifiedRegisterActive:null,unifiedRegisterIncludedOn:null,productionSiteIdentityId:null,note:null,certificateIdentityIds:[]}],
    extract:null,selectedReferences:{commodityTypes:[],tnVed:[],kpved:[],units:[]},relatedChoices:null,
  }});
}
describe("Astra AGAR scope boundaries",()=>{
  it("same actor navigating A→B must retire the clean A editor before B is displayed",async()=>{
    const {user,router}=twoProfiles();await open(user);
    expect((screen.getByRole("textbox",{name:t.comment}) as HTMLTextAreaElement).value).toBe("Demo internal comment");
    await act(()=>router.navigate(BURL));
    await screen.findByText("Astra company B");
    expect(screen.queryByRole("textbox",{name:t.comment})).toBeNull();
  });
  it("same actor navigating A→B must not submit the retained A record through B endpoint",async()=>{
    const {user,router,fetch}=twoProfiles();await open(user);
    await act(()=>router.navigate(BURL));await screen.findByText("Astra company B");
    const field=screen.queryByRole("textbox",{name:t.comment});
    if(field){fireEvent.change(field,{target:{value:"Astra intended B edit"}});await user.click(screen.getByRole("button",{name:t.save}));await screen.findAllByRole("alert");}
    expect(fetch.mock.calls.filter(([url,init])=>init?.method==="PUT" && String(url).includes(`${BBASE}/${RECORD}`))).toHaveLength(0);
  });
  it("a late A save response after explicit Leave must never populate B receipt/editor",async()=>{
    let release!: (value:Response)=>void;
    const {user,router}=twoProfiles({[`PUT ${BASE}/${RECORD}`]:()=>new Promise(resolve=>{release=resolve;})});
    await open(user);fireEvent.change(screen.getByRole("textbox",{name:t.comment}),{target:{value:"Astra A pending write"}});
    await user.click(screen.getByRole("button",{name:t.save}));await waitFor(()=>expect(release).toBeTypeOf("function"));
    await act(()=>router.navigate(BURL));
    await user.click(await screen.findByRole("button",{name:en.profileEditor.discard}));
    await screen.findByText("Astra company B");
    await act(async()=>{release(json(row({comment:"Astra A pending write"})));});
    expect(screen.queryByText(t.saveReceipt)).toBeNull();
    expect(screen.queryByRole("textbox",{name:t.comment})).toBeNull();
  });
  it("control navigating clean A→B before opening renders and edits only B",async()=>{
    const {user,router}=twoProfiles();await screen.findByText("Demo hidden manufacturer");
    await act(()=>router.navigate(BURL));await screen.findByText("Astra company B");await open(user);
    expect((screen.getByRole("textbox",{name:t.comment}) as HTMLTextAreaElement).value).toBe("Astra B comment");
  });
  for(const terminal of [401,403,404]) it(`products${terminal}→statuses200→products503 cannot restore refused cached product names`,async()=>{
    let productStatus=200;
    stubApi({"GET /api/auth/me":{body:me("manufacturer")},
      "GET /api/v1/profiles/own/sections/products":()=>productStatus===200?json(products()):json({status:productStatus,code:productStatus===503?"internal":"forbidden"},productStatus),
      "GET /api/v1/profiles/own/agar-cdp-statuses":{body:{profileId:PROFILE,items:[{id:RECORD,productLineIdentityId:PRODUCT,kind:"agar",status:"shortlisted"}],total:1,offset:0,limit:25}}
    });
    const {queryClient}=renderRoute("/fixture",{locale:"en",routes:[{path:"/fixture",element:<OwnAgarCdpStatuses profile={ownProfile({profileId:PROFILE})}/>} ]});
    await screen.findByText("Astra protected product name");
    const refresh=(part:string)=>act(()=>queryClient.refetchQueries({predicate:q=>q.queryKey.includes(part)}));
    productStatus=terminal;await refresh("product-names");await waitFor(()=>expect(screen.queryByText("Astra protected product name")).toBeNull());
    await refresh("statuses");productStatus=503;await refresh("product-names");
    await waitFor(()=>expect(queryClient.getQueryCache().findAll({predicate:q=>q.queryKey.includes("product-names")})[0]?.state.error).toMatchObject({status:503}));
    expect(screen.queryByText("Astra protected product name")).toBeNull();
    productStatus=200;await refresh("product-names");expect(await screen.findByText("Astra protected product name")).not.toBeNull();
  });
  it("ordinary products200→503 may retain names without a confirmed denial",async()=>{
    let status=200;
    stubApi({"GET /api/auth/me":{body:me("manufacturer")},"GET /api/v1/profiles/own/sections/products":()=>status===200?json(products()):json({status,code:"internal"},status),"GET /api/v1/profiles/own/agar-cdp-statuses":{body:{profileId:PROFILE,items:[{id:RECORD,productLineIdentityId:PRODUCT,kind:"agar",status:"shortlisted"}],total:1,offset:0,limit:25}}});
    const {queryClient}=renderRoute("/fixture",{locale:"en",routes:[{path:"/fixture",element:<OwnAgarCdpStatuses profile={ownProfile({profileId:PROFILE})}/>} ]});
    await screen.findByText("Astra protected product name");status=503;
    await act(()=>queryClient.refetchQueries({predicate:q=>q.queryKey.includes("product-names")}));
    expect(screen.queryByText("Astra protected product name")).not.toBeNull();
  });
});
