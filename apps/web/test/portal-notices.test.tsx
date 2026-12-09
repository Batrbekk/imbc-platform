import {cleanup,screen,within,waitFor} from "@testing-library/react";
import {describe,it,expect} from "vitest";
import {catalogDownloadContext,type Role} from "@imbc/contracts";
import type {Me} from "@/lib/session";
import {renderRoute} from "./support/render";
import {stubApi} from "./support/api";
import {mockSmallScreen} from "./support/media";
const meOf=(role:Role,organizationType:Me["user"]["organizationType"]=role==="expert"||role==="administrator"||role==="director"?"imbc":role as Me["user"]["organizationType"]):Me=>({user:{id:"10000000-0000-4000-8000-000000000001",organizationId:"10000000-0000-4000-8000-000000000002",email:"analyst@qa.local",fullName:"Test",role,organizationType,locale:"en"},gates:{mfa:true,responsibility:true},homePath:"/dashboard"});
const me=meOf("operator");
const ctx={kind:null,subject:null,reference:null,detail:null,titles:null,count:null};
const item={id:"a0000000-0000-4000-8000-000000000001",category:"publications",event:"news",createdAt:"2026-11-29T07:00:00Z",read:false,emailDelivered:false,destination:"/news",...ctx,titles:{kk:"Хабар",ru:"Новость",en:"Synthetic news"}};
const reply={...item,id:"a0000000-0000-4000-8000-000000000002",category:"inquiries",event:"reply",destination:"/operator/requests?inquiry=b0000000-0000-4000-8000-000000000001",emailDelivered:true,titles:null,subject:"Synthetic Valves LLP",reference:"REQ-0007",detail:"Delivery terms"};
const FEED="GET /api/v1/notifications/feed";
describe("personal notifications",()=>{
 it("uses the recipient's context, opens the bell without marking messages, and refreshes the badge after an explicit mark",async()=>{
 mockSmallScreen(false);let marked=false;
 const fetch=stubApi({"GET /api/auth/me":{body:me},[FEED]:(_u,i)=>{expect(new Headers(i?.headers).get("x-imbc-notice-context")).toBe(catalogDownloadContext(me.user));return Response.json({total:1,unread:marked?0:1,items:[{...item,read:marked}]})},"POST /api/v1/notifications/read-all":()=>{marked=true;return Response.json({ok:true})}});
 const {user}=renderRoute("/notifications",{locale:"en"});
 const bell=await screen.findByRole("button",{name:"Notifications: 1 unread"});await user.click(bell);
 const d=await screen.findByRole("dialog",{name:"Notifications"});expect(within(d).getByRole("button",{name:/Important portal news published/})).toBeTruthy();expect(within(d).getByText("Synthetic news")).toBeTruthy();expect(marked).toBe(false);await user.keyboard("{Escape}");expect(document.activeElement).toBe(bell);
 const page=within(screen.getByRole("main"));
 await user.click(page.getByRole("button",{name:"Mark all as read"}));await waitFor(()=>expect(bell.getAttribute("aria-label")).toBe("Notifications"));expect(fetch.mock.calls.filter(([,i])=>i?.method==="POST")).toHaveLength(1);
 expect(await screen.findByText("All notifications are marked as read")).toBeTruthy();
 expect(page.getByRole("button",{name:"Mark all as read"}).hasAttribute("disabled")).toBe(true);
 });
 it("shows a focus-trapped notification drawer on the phone and returns focus to the bell on Escape",async()=>{
 mockSmallScreen(true);
 stubApi({"GET /api/auth/me":{body:me},[FEED]:{body:{items:[item],total:1,unread:1}}});
 const old=HTMLDialogElement.prototype.showModal,close=HTMLDialogElement.prototype.close;
 HTMLDialogElement.prototype.showModal=function(){this.setAttribute("open","")};HTMLDialogElement.prototype.close=function(){this.removeAttribute("open")};
 try{const {user}=renderRoute("/notifications",{locale:"en"});const bell=await screen.findByRole("button",{name:"Notifications: 1 unread"});await user.click(bell);
 const d=await screen.findByRole("dialog",{name:"Notifications"});expect(d.className).toBe("mobile-notification-drawer");expect(d.hasAttribute("open")).toBe(true);
 // Как `bellDrawer` в js/mobile.js: фокус на выбранной вкладке «Все», крестик закрытия — в шапке.
 expect(within(d).getByRole("tab",{name:"All"})).toBe(document.activeElement);expect(within(d).getByRole("button",{name:"Close"})).toBeTruthy();
 await user.keyboard("{Escape}");await waitFor(()=>expect(d.hasAttribute("open")).toBe(false));expect(document.activeElement).toBe(bell);
 }finally{HTMLDialogElement.prototype.showModal=old;HTMLDialogElement.prototype.close=close}
 });
 it("limits email switches to supported categories and never offers to turn off required mail",async()=>{
 mockSmallScreen(false);let pref=true;const prefs=()=>({items:[{category:"inquiries",inApp:true,email:pref,emailConfigurable:true,version:pref?0:1},{category:"publications",inApp:true,email:true,emailConfigurable:false,version:0}]});
 const fetch=stubApi({"GET /api/auth/me":{body:me},[FEED]:{body:{items:[],unread:0,total:0}},"GET /api/v1/notifications/settings":()=>Response.json(prefs()),"PUT /api/v1/notifications/settings/inquiries":(_url,i)=>{const p=JSON.parse(String(i?.body));expect(p).toEqual({inApp:true,email:false,expectedVersion:0});pref=false;return Response.json(prefs())}});
 const {user}=renderRoute("/notifications?settings=1",{locale:"en"});const panel=await screen.findByRole("dialog",{name:"Notification settings"});
 const email=await within(panel).findByRole("switch",{name:"By email · Replies to requests"});expect(within(panel).queryByRole("switch",{name:"By email · Site inspections and portal news"})).toBeNull();expect(within(panel).getByText("Always")).toBeTruthy();
 await user.click(email);expect(email.getAttribute("aria-checked")).toBe("false");expect(fetch.mock.calls.filter(([,i])=>i?.method==="PUT")).toHaveLength(0);
 await user.click(within(panel).getByRole("button",{name:"Save settings"}));
 expect(await screen.findByText("Notification settings saved")).toBeTruthy();expect(fetch.mock.calls.filter(([,i])=>i?.method==="PUT")).toHaveLength(1);
 });
 it("operator page: event text and object, New/Read badges, tabs, search by title or company and mark as unread (OP NOTIFICATIONS)",async()=>{
 mockSmallScreen(false);const read=new Map<string,boolean>();const urls:URL[]=[];
 const fetch=stubApi({"GET /api/auth/me":{body:me},[FEED]:(u)=>{urls.push(u);const items=[reply,{...item,read:true}].map(n=>({...n,read:read.get(n.id)??n.read}));return Response.json({items,total:items.length,unread:items.filter(n=>!n.read).length})},
  [`PUT /api/v1/notifications/${reply.id}/read`]:(_u,i)=>{read.set(reply.id,JSON.parse(String(i?.body)).read);return Response.json({ok:true})}});
 const {user}=renderRoute("/notifications",{locale:"en"});
 const card=(await screen.findByRole("heading",{name:"Your request received a reply"})).closest("article")!;
 expect(within(card).getByText("Delivery terms")).toBeTruthy();expect(within(card).getByText("Synthetic Valves LLP, REQ-0007")).toBeTruthy();expect(within(card).getByText("New")).toBeTruthy();expect(within(card).getByText("Email")).toBeTruthy();
 expect(screen.getByText("Inquiry replies, export availability and manufacturer events")).toBeTruthy();
 await user.click(within(card).getByRole("button",{name:"Mark as read"}));
 await waitFor(()=>expect(within(card).getByText("Read")).toBeTruthy());expect(read.get(reply.id)).toBe(true);
 await user.click(within(card).getByRole("button",{name:"Mark as unread"}));await waitFor(()=>expect(read.get(reply.id)).toBe(false));
 await user.click(screen.getByRole("tab",{name:"My requests"}));
 await waitFor(()=>expect(urls.at(-1)?.searchParams.get("events")).toBe("incoming,reply,diligence"));
 await user.click(screen.getByRole("tab",{name:"Unread"}));
 await waitFor(()=>expect(urls.at(-1)?.searchParams.get("unread")).toBe("true"));
 await user.type(screen.getByRole("searchbox",{name:"Search by text or company"}),"reply");
 await waitFor(()=>expect(urls.at(-1)?.searchParams.get("q")).toBe("reply"));
 expect(urls.at(-1)?.searchParams.get("qEvents")?.split(",")).toContain("reply");
 expect(fetch.mock.calls.every(([,i])=>i?.method!=="POST")).toBe(true);
 });
 it("filters the expert centre and the bell independently using the same unread condition",async()=>{
 mockSmallScreen(false);const urls:URL[]=[];
 stubApi({"GET /api/auth/me":{body:meOf("expert")},[FEED]:u=>{urls.push(u);const items=u.searchParams.get("unread")==="true"?[item]:[item,{...reply,read:true}];return Response.json({items,total:items.length,unread:1})}});
 const {user}=renderRoute("/notifications",{locale:"en"});
 const page=within(await screen.findByRole("main"));await user.click(await page.findByRole("tab",{name:"Unread"}));
 await waitFor(()=>expect(urls.some(u=>u.searchParams.get("unread")==="true"&&u.searchParams.get("limit")!=="12")).toBe(true));
 await user.click(await screen.findByRole("button",{name:"Notifications: 1 unread"}));
 const bell=within(await screen.findByRole("dialog",{name:"Notifications"}));await user.click(bell.getByRole("tab",{name:"Unread"}));
 await waitFor(()=>expect(urls.some(u=>u.searchParams.get("limit")==="12"&&u.searchParams.get("unread")==="true")).toBe(true));
 });
 it("director: the bell row and centre action keep the event fragment; the footer opens the centre and a revoked event stays there",async()=>{
 mockSmallScreen(false);const id="11000000-0000-4000-8000-000000000010",target="/admin/audit#audit="+id,
 notice={...item,event:"critical",category:"accounts",kind:"account.blocked",titles:null,destination:target};let refused=false;
 stubApi({"GET /api/auth/me":{body:meOf("director")},[FEED]:{body:{items:[notice],total:1,unread:1}},
 [`POST /api/v1/notifications/${item.id}/read`]:()=>refused?Response.json({code:"not_found"},{status:404}):Response.json({ok:true})});
 const {router,user}=renderRoute("/notifications",{locale:"en"});
 const bell=async()=>{await user.click(await screen.findByRole("button",{name:"Notifications: 1 unread"}));return within(await screen.findByRole("dialog",{name:"Notifications"}))};
 await user.click((await bell()).getByRole("button",{name:/Critical audit event/}));
 await waitFor(()=>expect(router.state.location.pathname+router.state.location.hash).toBe(target));
 await user.click((await bell()).getByRole("link",{name:/All notifications/i}));await waitFor(()=>expect(router.state.location.pathname).toBe("/notifications"));
 const open=async()=>user.click(within((await screen.findByRole("heading",{name:"Critical audit event"})).closest("article")!).getByRole("button",{name:"Open"}));
 refused=true;await open();expect((await screen.findByRole("alert")).textContent).toMatch(/no longer available/i);
 expect(router.state.location.pathname).toBe("/notifications");refused=false;await open();await waitFor(()=>expect(router.state.location.pathname+router.state.location.hash).toBe(target));
 });
 it("distinguishes the standard publications and shows the actual earliest certificate expiry",async()=>{
 mockSmallScreen(false);
 const notices=[
  {...item, id:"a0000000-0000-4000-8000-000000000010",category:"reviews",event:"certificate",destination:"/profile",titles:null,count:2,reference:"2027-01-28"},
  {...item, id:"a0000000-0000-4000-8000-000000000011",event:"standard",kind:"str",titles:null,destination:"/technical-requirements"},
  {...item, id:"a0000000-0000-4000-8000-000000000012",event:"standard",kind:"ktre",titles:null,destination:"/technical-requirements"},
 ];
 stubApi({"GET /api/auth/me":{body:meOf("manufacturer")},[FEED]:{body:{items:notices,total:3,unread:3}}});
 renderRoute("/notifications",{locale:"en"});
 await screen.findByText(/Earliest expiry: 28.01.2027/);
 expect(screen.getByRole("heading",{name:"New STR published"})).toBeTruthy();
 expect(screen.getByRole("heading",{name:"New KTRE published"})).toBeTruthy();
 });
 it("N7: an anonymous operator inquiry reaches the manufacturer as «New Anonymous Inquiry»; a named one keeps the operator title",async()=>{
 mockSmallScreen(false);
 const incoming={...item,category:"inquiries",event:"incoming",destination:"/manufacturer/requests",titles:null,reference:"REQ-0009",detail:"Synthetic question"};
 stubApi({"GET /api/auth/me":{body:meOf("manufacturer")},[FEED]:{body:{items:[{...incoming,subject:null},{...incoming,id:"a0000000-0000-4000-8000-000000000003",subject:"Synthetic Operator LLP"}],total:2,unread:2}}});
 renderRoute("/notifications",{locale:"en"});
 expect(await screen.findByRole("heading",{name:"New Anonymous Inquiry"})).toBeTruthy();
 expect(screen.getByRole("heading",{name:"New inquiry from an operator"})).toBeTruthy();
 });
 it("manufacturer, director and observer pages follow their prototype templates",async()=>{
 mockSmallScreen(false);
 stubApi({"GET /api/auth/me":{body:meOf("manufacturer")},[FEED]:{body:{items:[{...item,category:"reviews",event:"certificate",destination:"/profile",titles:null,count:2}],total:1,unread:1}}});
 renderRoute("/notifications",{locale:"en"});
 expect(await screen.findByRole("heading",{name:"Certificate expiry"})).toBeTruthy();expect(within(screen.getByRole("main")).getByText("2 certificates are nearing or past their expiry date")).toBeTruthy();
 expect(screen.getByText("Incoming inquiries, profile review and certificate dates")).toBeTruthy();expect(within(screen.getByRole("main")).queryByRole("button",{name:"Mark all as read"})).toBeNull();
 cleanup();
 stubApi({"GET /api/auth/me":{body:meOf("director")},[FEED]:{body:{items:[{...item,category:"accounts",event:"critical",destination:"/admin/audit",titles:null,kind:"account.blocked"}],total:1,unread:1}}});
 renderRoute("/notifications",{locale:"en"});
 expect(await screen.findByRole("heading",{name:"Critical audit event"})).toBeTruthy();expect(within(screen.getByRole("main")).getByText("An account was blocked")).toBeTruthy();expect(within(screen.getByRole("main")).queryByText("New")).toBeNull();
 cleanup();
 stubApi({"GET /api/auth/me":{body:meOf("observer")},[FEED]:{body:{items:[],total:0,unread:0}}});
 renderRoute("/notifications",{locale:"en"});
 expect(await screen.findByText("No notifications yet")).toBeTruthy();
 });
});
