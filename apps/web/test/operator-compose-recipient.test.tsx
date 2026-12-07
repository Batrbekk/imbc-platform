// P1-03: «Запрос производителю» из реестра запросов — выбранный получатель сохраняется через проверку, загрузку файла и отправку (OPR-23, OPR-24).
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { meKey, type Me } from "@/lib/session";
import { stubApi, type ApiReply } from "./support/api";
import { renderRoute } from "./support/render";

const id = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const base = "/api/v1/inquiries";
const me: Me = {
  user: {
    id: id(1),
    organizationId: id(2),
    organizationType: "operator",
    role: "operator",
    email: "actor@fixture.local",
    fullName: "Test operator",
    locale: "en",
  },
  gates: { mfa: true, responsibility: true },
  homePath: "/operator",
};
const item = (n: number, nameEn: string) => ({
  profileId: id(n),
  bin: "98054000038" + (n % 10),
  nameEn,
  nameRu: nameEn,
  region: "KZ-ATY",
  regions: ["KZ-ATY"],
  view: "public",
  commodityGroups: ["A"],
  mainTnved: "7208",
  certificateTypes: [],
  siteSurveyed: false,
  tier: "tier_1",
  verifiedAt: "2026-11-11T20:00:00Z",
  updateStatus: "active",
  pendingChanges: false,
  worksWithCount: 0,
});
const first = item(40, "Alpha fixture plant"),
  target = item(41, "Synthetic metal works");
const list = {
  items: [],
  total: 0,
  offset: 0,
  limit: 10,
  tabs: { all: 0, incoming: 0, outgoing: 0 },
  kpis: { all: 0, waiting: 0, replied: 0, private: 0 },
  unreadCount: 0,
  unreadRepliedCount: 0,
  authors: [],
  asOf: "2026-11-29T13:00:00.000Z",
};
const when = "2026-11-29T12:10:00.000Z";
const thread = {
  id: id(3),
  displayId: "INQ-002",
  subject: "Inquiry to Manufacturer",
  direction: "outgoing",
  counterparty: "manufacturer",
  counterpartyName: target.nameEn,
  authorName: "Test operator",
  authorRole: "operator",
  profile: { id: target.profileId, organizationName: target.nameEn },
  sectionKind: null,
  status: "open",
  anonymous: true,
  isRead: true,
  createdAt: when,
  updatedAt: when,
  version: 1,
  attachmentCount: 0,
};
function wire(sent: unknown[], overrides: Record<string, ApiReply> = {}) {
  return stubApi({
    "GET /api/auth/me": { body: me },
    ["GET " + base]: { body: list },
    "GET /api/v1/catalog/search": (url) =>
      Response.json({
        contractVersion: 2,
        view: "public",
        items: url.searchParams.get("q") ? [target] : [first, target],
        total: 2,
        page: 1,
        pageSize: 10,
      }),
    ["POST " + base + "/attachments"]: {
      body: { id: id(19), name: "marker.png", mimeType: "image/png", sizeBytes: 3 },
    },
    ["DELETE " + base + "/attachments/" + id(19)]: { status: 204 },
    // The card entry reads only the published recipient's identity (no contacts) through the same catalogue route.
    ["GET /api/v1/catalog/companies/" + target.profileId]: {
      body: { contractVersion: 2, view: "public", profileId: target.profileId, nameRu: target.nameRu, nameEn: target.nameEn, bin: target.bin, legalForm: null },
    },
    ["POST " + base]: (_url, req) => {
      sent.push(JSON.parse(String(req?.body)));
      return Response.json({ thread, messages: [], canReply: false });
    },
    ...overrides,
  });
}
afterEach(() => vi.restoreAllMocks());

describe("P1-03 — recipient picked in the request registry survives validation, upload and send", () => {
  it.each([false, true])("sends to the picked manufacturer (with a file: %s)", async (withFile) => {
    const sent: Record<string, unknown>[] = [];
    const api = wire(sent);
    const { user } = renderRoute("/operator/requests", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: /Inquiry to Manufacturer/i }));
    const dialog = await screen.findByRole("dialog"),
      panel = within(dialog);
    const box = panel.getByRole("combobox", { name: /manufacturer/i });
    await waitFor(() => {
      expect(document.activeElement).toBe(box);
      expect(box.getAttribute("aria-expanded")).toBe("true");
    });
    await user.type(box, "Synthetic");
    await user.click(await screen.findByRole("option", { name: new RegExp(target.nameEn) }));
    await waitFor(() => expect((box as HTMLInputElement).value).toBe(target.nameEn));
    await user.type(panel.getByRole("textbox", { name: /clarification/i }), "Clarify the rating.");
    if (withFile) {
      await user.upload(dialog.querySelector("input[type=file]")!, new File(["png"], "marker.png", { type: "image/png" }));
      expect(await panel.findByText("marker.png")).toBeTruthy();
    }
    expect((box as HTMLInputElement).value).toBe(target.nameEn);
    await user.click(panel.getByRole("button", { name: "Send inquiry" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      counterparty: "manufacturer",
      profileId: target.profileId,
      attachmentIds: withFile ? [id(19)] : [],
    });
    expect(screen.queryByText("Choose a manufacturer from the list")).toBeNull();
    // The sent file belongs to the message: closing the form after a confirmed send does not discard it.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(discards(api)).toEqual([]);
  });
  it.each([false, true])("sends from the company card entry to the fixed recipient (with a file: %s)", async (withFile) => {
    const sent: Record<string, unknown>[] = [];
    wire(sent);
    const { user } = renderRoute("/operator/requests/manufacturer?profile=" + target.profileId, { locale: "en" });
    const dialog = await screen.findByRole("dialog"),
      panel = within(dialog);
    expect(await panel.findByText(target.nameEn)).toBeTruthy();
    expect(panel.queryByRole("combobox", { name: /manufacturer/i })).toBeNull();
    await user.type(panel.getByRole("textbox", { name: /clarification/i }), "Clarify the rating.");
    if (withFile) {
      await user.upload(dialog.querySelector("input[type=file]")!, new File(["png"], "marker.png", { type: "image/png" }));
      expect(await panel.findByText("marker.png")).toBeTruthy();
    }
    await user.click(panel.getByRole("button", { name: "Send inquiry" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ counterparty: "manufacturer", profileId: target.profileId, attachmentIds: withFile ? [id(19)] : [] });
  });
  it("keeps catalogue drafts and late uploads with their operator when the confirmed owner changes", async () => {
    let actor = me, calls = 0;
    const second: Me = { ...me, user: { ...me.user, id: id(82), organizationId: id(83) } };
    let finishFirst!: (value: Response) => void;
    const oldUpload = new Promise<Response>(res => { finishFirst = res; });
    const uploaded = (n: number, name: string) => Response.json({ id: id(n), name, mimeType: "image/png", sizeBytes: 3 });
    const sent: Record<string, unknown>[] = [];
    const api = wire(sent, {
      "GET /api/auth/me": () => Response.json(actor),
      ["POST " + base + "/attachments"]: () => ++calls === 1 ? oldUpload : uploaded(21, "second.png"),
    });
    const { user, queryClient } = renderRoute("/catalog", { locale: "en" });
    const open = async () => {
      const actions = await screen.findByRole("button", { name: new RegExp("Actions.*" + target.nameEn, "i") });
      await user.click(actions);
      await user.click(await screen.findByRole("menuitem", { name: /request data/i }));
      const dialog = await screen.findByRole("dialog");
      await within(dialog).findByText(target.nameEn);
      return dialog;
    };
    const a = await open();
    await user.type(within(a).getByRole("textbox", { name: /clarification/i }), "Only the first operator entered this.");
    await user.upload(a.querySelector("input[type=file]")!, new File(["one"], "first.png", { type: "image/png" }));
    await waitFor(() => expect(calls).toBe(1));
    actor = second;
    await act(async () => { queryClient.setQueryData(meKey, actor); });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const b = await open(), field = within(b).getByRole("textbox", { name: /clarification/i }) as HTMLTextAreaElement;
    expect(field.value).toBe("");
    await user.upload(b.querySelector("input[type=file]")!, new File(["two"], "second.png", { type: "image/png" }));
    await within(b).findByText("second.png");
    await act(async () => { finishFirst(uploaded(20, "first.png")); await oldUpload; });
    expect(within(b).queryByText("first.png")).toBeNull();
    expect(within(b).getByText("second.png")).toBeTruthy();
    expect(discards(api)).not.toContain(id(21));
    expect(sent).toEqual([]);
    await user.type(field, "Second operator's own question.");
    await user.click(within(b).getByRole("button", { name: "Send inquiry" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ profileId: target.profileId, attachmentIds: [id(21)], body: "Second operator's own question." });
  });

  it("unlocks only the aborted batch when the same operator resumes the draft", async () => {
    let recheck: Promise<Response> | null = null, prove!: (value: Response) => void;
    let pending = 0;const finish: Array<(value: Response) => void> = [], sent: Record<string, unknown>[] = [];
    wire(sent, { "GET /api/auth/me": () => recheck ?? Response.json(me),
      ["POST " + base + "/attachments"]: () => { ++pending; return new Promise<Response>(resolve => finish.push(resolve)); } });
    const { user, queryClient } = renderRoute("/catalog", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: new RegExp("Actions.*" + target.nameEn, "i") }));
    await user.click(await screen.findByRole("menuitem", { name: /request data/i }));
    const first = await screen.findByRole("dialog");
    await user.type(within(first).getByRole("textbox",{name:/clarification/i}),"Keep this draft.");
    const file = (name:string) => new File(["png"],name,{type:"image/png"});
    await user.upload(first.querySelector("input[type=file]")!,file("aborted.png"));
    await waitFor(()=>expect(pending).toBe(1));
    recheck = new Promise(r=>{prove=r;});
    await act(async()=>{void queryClient.refetchQueries({queryKey:meKey,exact:true});});
    await waitFor(()=>expect(screen.queryByRole("dialog")).toBeNull());
    await act(async()=>{prove(Response.json(me));await recheck;recheck=null;});
    const next=await screen.findByRole("dialog"), buttons=within(next);
    expect((buttons.getByRole("textbox",{name:/clarification/i}) as HTMLTextAreaElement).value).toBe("Keep this draft.");
    const send=buttons.getByRole("button",{name:"Send inquiry"}) as HTMLButtonElement;
    await waitFor(()=>expect(send.disabled).toBe(false));
    await user.upload(next.querySelector("input[type=file]")!,file("current.png"));
    await waitFor(()=>expect(pending).toBe(2));
    const result=(n:number,name:string)=>Response.json({id:id(n),name,mimeType:"image/png",sizeBytes:3});
    await act(async()=>{finish[0]!(result(61,"aborted.png"));});
    expect(send.disabled).toBe(true);
    expect(buttons.queryByText("aborted.png")).toBeNull();
    await act(async()=>{finish[1]!(result(62,"current.png"));});
    await buttons.findByText("current.png");
    await user.click(send);
    await waitFor(()=>expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({body:"Keep this draft.",attachmentIds:[id(62)]});
  });

  it("hides a draft during a session recheck and drops it on a revoked gate", async () => {
    let actor = me;
    let recheck: Promise<Response> | null = null, resolve!: (value: Response) => void;
    const sent: unknown[] = [];
    wire(sent, { "GET /api/auth/me": () => recheck ?? Response.json(actor) });
    const { user, queryClient, router } = renderRoute("/catalog", { locale: "en" });
    const open = async () => {
      await user.click(await screen.findByRole("button", { name: new RegExp("Actions.*" + target.nameEn, "i") }));
      await user.click(await screen.findByRole("menuitem", { name: /request data/i }));
      return screen.findByRole("dialog");
    };
    const dialog = await open();
    await user.type(within(dialog).getByRole("textbox", { name: /clarification/i }), "Unconfirmed draft.");
    recheck = new Promise(r => { resolve = r; });
    await act(async () => { void queryClient.refetchQueries({ queryKey: meKey, exact: true }); });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    actor = { ...me, gates: { ...me.gates, responsibility: false } };
    await act(async () => { resolve(Response.json(actor)); await recheck; });
    await waitFor(() => expect(queryClient.getQueryData<Me>(meKey)?.gates.responsibility).toBe(false));
    recheck = null;
    expect(sent).toEqual([]);
    actor = me;
    await act(async () => { queryClient.setQueryData(meKey, actor); });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await act(async () => { await router.navigate("/catalog"); });
    const after = await open();
    expect((within(after).getByRole("textbox", { name: /clarification/i }) as HTMLTextAreaElement).value).toBe("");
  });

  it("discards an unsent upload when it is removed and when the form is cancelled", async () => {
    const api = wire([]);
    const { user } = renderRoute("/operator/requests", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: /Inquiry to Manufacturer/i }));
    const dialog = await screen.findByRole("dialog");
    const file = () => new File(["png"], "marker.png", { type: "image/png" });
    await user.upload(dialog.querySelector("input[type=file]")!, file());
    await user.click(await within(dialog).findByRole("button", { name: "Remove marker.png" }));
    await waitFor(() => expect(discards(api)).toEqual([id(19)]));
    await user.upload(dialog.querySelector("input[type=file]")!, file());
    expect(await within(dialog).findByText("marker.png")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    // A draft with a file asks before closing (shared portal panel); after «Discard Changes» the server copy goes too.
    expect(discards(api)).toEqual([id(19)]);
    await user.click(await screen.findByRole("button", { name: "Discard Changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(discards(api)).toEqual([id(19), id(19)]));
  });
});

// Прототип (`F.markPanelDirty`): «Отменить изменения?» — только после правки. Предвыбранные раздел и получатель
// правкой не считаются: Esc в нетронутом окне закрывает его сразу (OPR-26, OPR-28).
describe("request window asks before closing only after an edit", () => {
  it("closes on Escape with a preset section and recipient, asks after typing", async () => {
    wire([]);
    const { user } = renderRoute("/operator/requests/manufacturer?profile=" + target.profileId + "&section=products", { locale: "en" });
    let dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(target.nameEn)).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("alertdialog")).toBeNull();

    renderRoute("/operator/requests/manufacturer?profile=" + target.profileId + "&section=products", { locale: "en" });
    dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: /clarification/i }), "x");
    await user.keyboard("{Escape}");
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
  });
});
const discards = (api: ReturnType<typeof stubApi>) =>
  api.mock.calls
    .filter(([, init]) => init?.method === "DELETE")
    .map(([u]) => String(u).split("/").at(-1));
