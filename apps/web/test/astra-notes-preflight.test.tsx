import { type Role, type OperatorNoteRead } from "@imbc/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import { focusManager } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Me } from "@/lib/session";
import { meKey } from "@/lib/session";
import { stubApi, type ApiReply } from "./support/api";
import { renderRoute } from "./support/render";
import en from "../messages/en.json";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PROFILE = uuid(900),
  ORG = uuid(901),
  ACTOR = uuid(902),
  MANUFACTURER = uuid(903),
  NOTE = uuid(904),
  BASE = `/api/v1/profiles/${PROFILE}/operator-notes`,
  URL = `/companies/${PROFILE}/operator-notes`,
  TIME = "2026-11-16T04:05:06.123456Z";
const me = (role: Role = "operator", org = ORG): Me => ({
  user: {
    id: ACTOR,
    email: `${role}@notes.local`,
    fullName: "Demo author",
    role,
    organizationId: org,
    organizationType:
      role === "operator"
        ? "operator"
        : role === "manufacturer"
          ? "manufacturer"
          : role === "observer"
            ? "observer"
            : "imbc",
    locale: "en",
  },
  gates: { mfa: true, responsibility: true },
  homePath: "/dashboard",
});
const note = (patch: Partial<OperatorNoteRead> = {}): OperatorNoteRead => ({
  id: NOTE,
  profileId: PROFILE,
  manufacturerOrganizationId: MANUFACTURER,
  operatorOrganizationId: ORG,
  operatorOrganizationName: "Demo operator",
  authorId: ACTOR,
  authorName: "Demo author",
  body: "Original private note\nFull entered text",
  createdAt: TIME,
  updatedAt: TIME,
  deletedAt: null,
  ...patch,
});
function fixture(role: Role = "operator", overrides: Record<string, ApiReply> = {}) {
  return stubApi({
    "GET /api/auth/me": { body: me(role) },
    [`GET ${BASE}`]: {
      body: {
        profileId: PROFILE,
        manufacturerOrganizationId: MANUFACTURER,
        operatorOrganizationId: role === "operator" ? ORG : null,
        canWrite: role === "operator",
        items: [
          note(),
          note({ id: uuid(905), authorId: uuid(906), authorName: "Demo colleague", body: "Colleague private note" }),
        ],
        total: 2,
        offset: 0,
        limit: 25,
      },
    },
    [`GET ${BASE}/${NOTE}/history`]: {
      body: {
        items: [
          {
            id: uuid(910),
            at: TIME,
            action: "operator_note.created",
            actorId: ACTOR,
            actorName: "Demo author",
            before: null,
            after: note(),
          },
        ],
        nextCursor: null,
      },
    },
    ...overrides,
  });
}
afterEach(() => {
  vi.restoreAllMocks();
  focusManager.setFocused(undefined);
});
async function editor(user: ReturnType<typeof renderRoute>["user"]) {
  await screen.findByText("Colleague private note");
  await user.click(screen.getByRole("button", { name: en.operatorNotes.createTitle }));
  return within(await screen.findByRole("dialog"));
}
describe("Astra Notes preflight lifetime",()=>{
  it("a late old-organisation Me preflight must not replace a newly observed organisation",async()=>{
    let stalled=false,release!:(value:Response)=>void,current=me();
    fixture("operator",{"GET /api/auth/me":()=>stalled?new Promise(resolve=>{release=resolve;}):Response.json(current),
      [`GET ${BASE}`]:()=>Response.json({profileId:PROFILE,manufacturerOrganizationId:MANUFACTURER,operatorOrganizationId:current.user.organizationId,canWrite:true,items:current.user.organizationId===ORG?[note(),note({id:uuid(905),body:"Colleague private note"})]:[],total:current.user.organizationId===ORG?2:0,offset:0,limit:25})});
    const {user,queryClient}=renderRoute(URL,{locale:"en"}),dialog=await editor(user);
    await user.type(dialog.getByRole("textbox"),"Astra preflight from old org");stalled=true;
    await user.click(dialog.getByRole("button",{name:en.operatorNotes.save}));await waitFor(()=>expect(release).toBeTypeOf("function"));
    current=me("operator",uuid(930));await act(()=>{queryClient.setQueryData(meKey,current);});
    await screen.findByText(en.operatorNotes.empty);stalled=false;
    await act(async()=>{release(Response.json(me()));});
    expect(queryClient.getQueryData<Me>(meKey)?.user.organizationId).toBe(current.user.organizationId);
  });
  it("explicit discard/leave during preflight must prevent an unsent old-route POST",async()=>{
    let stalled=false,release!:(value:Response)=>void;
    const mock=fixture("operator",{"GET /api/auth/me":()=>stalled?new Promise(resolve=>{release=resolve;}):Response.json(me()),[`POST ${BASE}`]:()=>Response.json(note({body:"Astra cancelled body"}),{status:201})});
    const {user,router}=renderRoute(URL,{locale:"en"}),dialog=await editor(user);
    await user.type(dialog.getByRole("textbox"),"Astra cancelled body");stalled=true;
    await user.click(dialog.getByRole("button",{name:en.operatorNotes.save}));await waitFor(()=>expect(release).toBeTypeOf("function"));
    await act(()=>router.navigate("/catalog"));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button",{name:en.profileEditor.discard}));
    await waitFor(()=>expect(router.state.location.pathname).toBe("/catalog"));stalled=false;
    await act(async()=>{release(Response.json(me()));});
    expect(mock.mock.calls.filter(([url,init])=>String(url)===BASE&&init?.method==="POST")).toHaveLength(0);
  });
});
