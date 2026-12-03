import {cleanup,screen,waitFor,act} from "@testing-library/react";
import {afterEach,describe,it,expect} from "vitest";
import type {Me} from "@/lib/session";
import {renderRoute} from "./support/render";
import {stubApi} from "./support/api";
import {mockSmallScreen} from "./support/media";
import {dismissAllToasts} from "@/portal/ui/toast-store";
const me:Me={user:{id:"10000000-0000-4000-8000-000000000001",organizationId:"10000000-0000-4000-8000-000000000002",email:"sme@qa.local",fullName:"Test",role:"expert",organizationType:"imbc",locale:"en"},gates:{mfa:true,responsibility:true},homePath:"/dashboard"};
const ctx={kind:null,subject:"Synthetic Valves LLP",reference:"REQ-0009",detail:"Delivery terms",titles:null,count:null};
const old={id:"a0000000-0000-4000-8000-000000000001",category:"inquiries",event:"incoming",createdAt:"2026-11-29T07:00:00Z",read:false,emailDelivered:false,destination:"/imbc/requests?inquiry=b0000000-0000-4000-8000-000000000001",...ctx};
const fresh={...old,id:"a0000000-0000-4000-8000-000000000002",category:"reviews",event:"diligence",createdAt:"2026-11-29T07:05:00Z"};
const FEED="GET /api/v1/notifications/feed";
afterEach(()=>{cleanup();dismissAllToasts()});
describe("live notice toast (P1-12)",()=>{
 it("announces one toast per new event and never repeats it on the next poll",async()=>{
  mockSmallScreen(false);let items=[old];
  stubApi({"GET /api/auth/me":{body:me},[FEED]:()=>Response.json({total:items.length,unread:items.filter(i=>!i.read).length,items})});
  renderRoute("/notifications",{locale:"en"});
  await screen.findByRole("button",{name:"Notifications: 1 unread"});
  expect(document.querySelectorAll("#sonner-toast .portal-toast")).toHaveLength(0);
  items=[fresh,old];
  await act(async()=>{window.dispatchEvent(new Event("focus"))});
  await screen.findByRole("button",{name:"Notifications: 2 unread"});
  await waitFor(()=>expect(document.querySelectorAll("#sonner-toast .portal-toast")).toHaveLength(1));
  expect(document.querySelector("#sonner-toast")?.textContent).toContain("New due diligence request");
  await act(async()=>{await new Promise(r=>setTimeout(r,800));window.dispatchEvent(new Event("focus"))});
  await act(async()=>{await new Promise(r=>setTimeout(r,50))});
  expect(document.querySelectorAll("#sonner-toast .portal-toast")).toHaveLength(1);
 });
 it("N6: the manufacturer reads the survey result notice with its outcome and visit date",async()=>{
  mockSmallScreen(false);
  const maker:Me={...me,user:{...me.user,role:"manufacturer",organizationType:"manufacturer",email:"maker@qa.local"}};
  const result={...old,id:"a0000000-0000-4000-8000-000000000003",category:"programme",event:"surveyed",destination:"/manufacturer/development",kind:"no",subject:null,reference:"2026-11-25",detail:null};
  stubApi({"GET /api/auth/me":{body:maker},[FEED]:{body:{total:1,unread:1,items:[result]}}});
  const {user}=renderRoute("/notifications",{locale:"en"});
  await user.click(await screen.findByRole("button",{name:"Notifications: 1 unread"}));
  const page=await screen.findAllByText("IMBC recorded the site inspection result");
  expect(page.length).toBeGreaterThan(0);
  expect((await screen.findAllByText(/Site unconfirmed/)).length).toBeGreaterThan(0);
 });
 it("N5: the SME reads a survey request as a new site inspection task",async()=>{
  mockSmallScreen(false);
  const task={...old,id:"a0000000-0000-4000-8000-000000000004",category:"reviews",event:"assignment",destination:"/reviews?source=site_inspection&task=c0000000-0000-4000-8000-000000000001",kind:"site_inspection",subject:"Synthetic Valves LLP",reference:null,detail:null};
  stubApi({"GET /api/auth/me":{body:me},[FEED]:{body:{total:1,unread:1,items:[task]}}});
  const {user}=renderRoute("/notifications",{locale:"en"});
  await user.click(await screen.findByRole("button",{name:"Notifications: 1 unread"}));
  expect((await screen.findAllByText("New site inspection task")).length).toBeGreaterThan(0);
 });
});
