import {screen,within,waitFor} from "@testing-library/react";
import {describe,it,expect} from "vitest";
import {catalogDownloadContext} from "@imbc/contracts";
import type {Me} from "@/lib/session";
import {renderRoute} from "./support/render";
import {stubApi} from "./support/api";
import {mockSmallScreen} from "./support/media";
const me:Me={user:{id:"10000000-0000-4000-8000-000000000001",organizationId:"10000000-0000-4000-8000-000000000002",email:"analyst@qa.local",fullName:"Test",role:"operator",organizationType:"operator",locale:"en"},gates:{mfa:true,responsibility:true},homePath:"/dashboard"};
const item={id:"a0000000-0000-4000-8000-000000000001",category:"publications",event:"news",createdAt:"2026-11-29T07:00:00Z",read:false,emailDelivered:false,destination:"/news"};
describe("personal notifications",()=>{
 it("uses the recipient's context, opens the bell without marking messages, and refreshes the badge after an explicit mark",async()=>{
 mockSmallScreen(false);let marked=false;
 const fetch=stubApi({"GET /api/auth/me":{body:me},"GET /api/v1/notifications":(_u,i)=>{expect(new Headers(i?.headers).get("x-imbc-notice-context")).toBe(catalogDownloadContext(me.user));return Response.json({total:1,unread:marked?0:1,items:[{...item,read:marked}]})},"POST /api/v1/notifications/read-all":()=>{marked=true;return Response.json({ok:true})}});
 const {user}=renderRoute("/notifications",{locale:"en"});
 const bell=await screen.findByRole("button",{name:"Notifications: 1 unread"});await user.click(bell);
 const d=await screen.findByRole("dialog",{name:"Notifications"});expect(within(d).getByRole("button",{name:/News published/})).toBeTruthy();expect(marked).toBe(false);await user.keyboard("{Escape}");expect(document.activeElement).toBe(bell);
 await user.click(screen.getByRole("button",{name:"Mark all as read"}));await waitFor(()=>expect(bell.getAttribute("aria-label")).toBe("Notifications"));expect(fetch.mock.calls.filter(([,i])=>i?.method==="POST")).toHaveLength(1);
 });
 it("shows a focus-trapped notification drawer on the phone and returns focus to the bell on Escape",async()=>{
 mockSmallScreen(true);
 stubApi({"GET /api/auth/me":{body:me},"GET /api/v1/notifications":{body:{items:[item],total:1,unread:1}}});
 const old=HTMLDialogElement.prototype.showModal,close=HTMLDialogElement.prototype.close;
 HTMLDialogElement.prototype.showModal=function(){this.setAttribute("open","")};HTMLDialogElement.prototype.close=function(){this.removeAttribute("open")};
 try{const {user}=renderRoute("/notifications",{locale:"en"});const bell=await screen.findByRole("button",{name:"Notifications: 1 unread"});await user.click(bell);
 const d=await screen.findByRole("dialog",{name:"Notifications"});expect(d.className).toBe("mobile-notification-drawer");expect(d.hasAttribute("open")).toBe(true);expect(within(d).getByRole("button",{name:"Close"})).toBe(document.activeElement);
 await user.keyboard("{Escape}");await waitFor(()=>expect(d.hasAttribute("open")).toBe(false));expect(document.activeElement).toBe(bell);
 }finally{HTMLDialogElement.prototype.showModal=old;HTMLDialogElement.prototype.close=close}
 });
 it("limits email switches to supported categories and never offers to turn off required mail",async()=>{
 mockSmallScreen(false);let pref=true;const prefs=()=>({items:[{category:"inquiries",inApp:true,email:pref,emailConfigurable:true,version:pref?0:1},{category:"publications",inApp:true,email:true,emailConfigurable:false,version:0}]});
 const fetch=stubApi({"GET /api/auth/me":{body:me},"GET /api/v1/notifications":{body:{items:[],unread:0,total:0}},"GET /api/v1/notifications/settings":()=>Response.json(prefs()),"PUT /api/v1/notifications/settings/inquiries":(_url,i)=>{const p=JSON.parse(String(i?.body));expect(p).toEqual({inApp:true,email:false,expectedVersion:0});pref=false;return Response.json(prefs())}});
 const {user}=renderRoute("/notifications?settings=1",{locale:"en"});const email=await screen.findByRole("switch",{name:"By email · Inquiries"});expect(screen.queryByRole("switch",{name:"By email · Publications"})).toBeNull();
 await user.click(email);await waitFor(()=>expect(email.getAttribute("aria-checked")).toBe("false"));expect(fetch.mock.calls.filter(([,i])=>i?.method==="PUT")).toHaveLength(1)
 });
});
