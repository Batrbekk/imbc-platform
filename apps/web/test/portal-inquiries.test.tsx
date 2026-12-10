import { mockSmallScreen } from "./support/media";
import en from "../messages/en.json";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderRoute } from "./support/render";
import { stubApi, type ApiReply } from "./support/api";
import type { Me } from "@/lib/session";
import { roleHome } from "@imbc/contracts";

const id = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const base = "/api/v1/inquiries",
  when = "2026-11-29T12:10:00.000Z";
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
const row = {
  id: id(3),
  displayId: "INQ-001",
  subject: "Valve specifications",
  direction: "outgoing",
  counterparty: "manufacturer",
  counterpartyName: "Fixture plant",
  authorName: "Test operator",
  authorRole: "operator",
  profile: { id: id(4), organizationName: "Fixture plant" },
  sectionKind: null,
  status: "open",
  anonymous: true,
  isRead: false,
  createdAt: when,
  updatedAt: when,
  version: 3,
  attachmentCount: 1,
};
const asOf = "2026-11-29T13:00:00.000Z";
const list = {
  items: [row],
  total: 1,
  offset: 0,
  limit: 10,
  tabs: { all: 41, incoming: 12, outgoing: 29 },
  kpis: { all: 41, waiting: 27, replied: 14, private: 9 },
  unreadCount: 2,
  unreadRepliedCount: 1,
  authors: ["Test operator"],
  asOf,
};
const message = {
  id: id(5),
  senderRole: "operator",
  authorName: "Test operator",
  body: "Confirm the rating",
  sentAt: when,
  attachments: [{ id: id(7), name: "valve.pdf", mimeType: "application/pdf", sizeBytes: 8 }],
};
const detail = { thread: row, messages: [message], canReply: true };
function wire(extra: Record<string, ApiReply> = {}) {
  return stubApi({
    "GET /api/auth/me": { body: me },
    ["GET " + base]: { body: list },
    ["GET " + base + "/" + row.id]: { body: detail },
    ["PUT " + base + "/" + row.id + "/read"]: { body: { isRead: true, version: 3 } },
    ...extra,
  });
}
afterEach(() => vi.restoreAllMocks());
describe("OP-05 — shared mailbox rendered at the operator route", () => {
  it("uses full server counts, exact table/filters, and real query parameters", async () => {
    const fetch = wire({
      ["GET " + base]: (url) =>
        Response.json(url.searchParams.get("direction") === "incoming" ? { ...list, items: [], total: 0 } : list),
    });
    const { user } = renderRoute("/operator/requests", { locale: "en" });
    const subject = await screen.findByText(row.subject);
    const page = subject.closest("[data-screen='OP-05']")!;
    expect([...page.querySelectorAll(".requests-kpi strong")].map((n) => n.textContent)).toEqual([
      "41",
      "27",
      "14",
      "9",
    ]);
    expect([...page.querySelectorAll("col")].map((n) => n.style.width)).toEqual([
      "30%",
      "21%",
      "15%",
      "12%",
      "15%",
      "7%",
    ]);
    expect(page.querySelector(".requests-filter-panel [data-list-toolbar]")).toBeTruthy();
    expect(page.querySelector("[data-request-row] .requests-attachment-mark")).toBeTruthy();
    const tabs = page.querySelector(".requests-tabbar")!;
    await user.click(within(tabs as HTMLElement).getByText(/incoming.*12/i));
    await waitFor(() =>
      expect(
        fetch.mock.calls.some(
          ([u]) => new URL(String(u), location.origin).searchParams.get("direction") === "incoming",
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(screen.queryByText(row.subject)).toBeNull());
  });
  it("QA-21: the manufacturer sees one incoming thread and one personal bell item on inbox refresh", async () => {
    const recipient = { ...me, user: { ...me.user, role: "manufacturer", organizationType: "manufacturer" }, homePath: "/manufacturer" };
    const entry = { ...row, direction: "incoming", counterparty: "operator", counterpartyName: null, authorName: null };
    const notice = { id:id(7), category:"inquiries", event:"incoming", createdAt:when, read:false, emailDelivered:false,
      destination:"/manufacturer/requests?inquiry="+row.id, kind:null, subject:null, reference:"REQ-0001", detail:null, titles:null, count:null };
    let incoming = 0;
    const notices = vi.fn(() => Response.json({ items:incoming ? [notice] : [], total:incoming, unread:incoming }));
    wire({"GET /api/auth/me":{body:recipient}, ["GET "+base]:()=>Response.json({...list,items:incoming?[entry]:[],total:incoming,
      tabs:{all:incoming,incoming,outgoing:0},unreadCount:incoming,unreadRepliedCount:0}),"GET /api/v1/notifications/feed":notices});
    const {queryClient,user}=renderRoute("/manufacturer/requests",{locale:"en"});
    const bell=await screen.findByRole("button",{name:"Notifications"});
    await waitFor(()=>expect(queryClient.getQueryCache().findAll({queryKey:["portal-inboxes"]})[0]?.state.status).toBe("success"));
    incoming=1;
    const poll=()=>act(async()=>{await queryClient.refetchQueries({queryKey:["portal-inboxes"]});});
    await poll(); await screen.findByText(row.subject); await screen.findByRole("button",{name:"Notifications: 1 unread"});
    const refreshed=notices.mock.calls.length;
    await poll(); expect(notices.mock.calls.length).toBe(refreshed);
    await user.click(bell);
    const panel = within(await screen.findByRole("dialog"));
    expect(panel.getAllByRole("listitem")).toHaveLength(1);
    expect(panel.getByText("REQ-0001",{exact:false})).toBeTruthy();
  });

  it("marks only the seen version as read and preserves a draft when a reply arrives on polling", async () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    let arrived = false;
    const get = vi.fn(() =>
      Response.json(
        arrived
          ? {
              ...detail,
              thread: { ...row, isRead: false, version: 4 },
              messages: [
                message,
                {
                  id: id(8),
                  senderRole: "manufacturer",
                  authorName: null,
                  body: "New answer from the plant",
                  sentAt: when,
                  attachments: [],
                },
              ],
            }
          : detail,
      ),
    );
    const fetch = wire({ ["GET " + base + "/" + row.id]: get });
    const { user } = renderRoute("/operator/requests", { locale: "en" });
    await user.click(await screen.findByText(row.displayId));
    const dialog = within(await screen.findByRole("dialog"));
    expect(await dialog.findByText(message.body)).toBeTruthy();
    expect(dialog.getByText("valve.pdf")).toBeTruthy();
    await waitFor(() =>
      expect(fetch.mock.calls.some(([, o]) => o?.method === "PUT" && JSON.parse(String(o.body)).version === 3)).toBe(
        true,
      ),
    );
    // A-24: the operator's own unanswered request has no «Your reply» form; adding to it is a separate action.
    expect(dialog.queryByRole("textbox")).toBeNull();
    await user.click(dialog.getByRole("button", { name: en.portalInquiries.appendAction }));
    const composer = dialog.getByRole("textbox", { name: en.portalInquiries.appendLabel });
    await user.type(composer, "Draft for later");
    arrived = true;
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(await dialog.findByText("New answer from the plant")).toBeTruthy();
    expect((composer as HTMLTextAreaElement).value).toBe("Draft for later");
    // Once the other side has answered, the same field is the ordinary «Your reply».
    expect(dialog.getByRole("textbox", { name: en.portalInquiries.reply })).toBe(composer);
    expect(fetch.mock.calls.some(([, o]) => o?.method === "POST")).toBe(false);
  });
  it("bulk read sends the displayed snapshot cutoff exactly once", async () => {
    const fetch = wire({ ["POST " + base + "/read-all"]: { body: { updated: 2 } } });
    const { user } = renderRoute("/operator/requests", { locale: "en" });
    await screen.findByText(row.subject);
    await user.click(screen.getByRole("button", { name: /mark all as read/i }));
    await waitFor(() =>
      expect(
        fetch.mock.calls
          .filter(([u, o]) => String(u).endsWith("/read-all") && o?.method === "POST")
          .map(([, o]) => JSON.parse(String(o?.body))),
      ).toEqual([{ asOf }]),
    );
  });
});

describe("OP-05 conversation and responsive controls", () => {
  it("mobile shows the unread dot on the card; filter draft cancels without a request and the operator has no composer", async () => {
    mockSmallScreen(true);
    const fetch = wire();
    const { user } = renderRoute("/operator/requests", { locale: "en" });
    const cell = await screen.findByText(row.subject);
    const main = cell.closest("[data-screen]")!;
    expect(main.querySelector("table")).toBeNull();
    expect(cell.closest("li")?.querySelector(".row-menu-trigger")).toBeTruthy();
    expect(main.querySelector("[data-mobile-cards-viewport] .mobile-card-title .requests-unread-dot")).toBeTruthy();
    expect(main.querySelector('[data-fa="request-new"]')).toBeNull();
    const filters = within(main as HTMLElement).getByRole("button", { name: /filters/i });
    await user.click(filters);
    const drawer = within(await screen.findByRole("dialog"));
    await user.click(drawer.getByRole("button", { name: /counterparty/i }));
    await user.click(await screen.findByRole("option", { name: "Manufacturers" }));
    await user.click(drawer.getByRole("button", { name: "Close" }));
    expect(fetch.mock.calls.some(([u]) => String(u).includes("counterparty=manufacturer"))).toBe(false);
    await user.click(cell);
    const d = within(await screen.findByRole("dialog"));
    expect(await d.findByText(message.body)).toBeTruthy();
    expect(d.queryByRole("textbox")).toBeNull();
  });
  it("reuses the original message and file IDs after a lost receipt; only confirmed server content replaces the draft", async () => {
    let posted = 0;
    const fetch = wire({
      ["POST " + base + "/attachments"]: {
        body: { id: id(19), name: "example.pdf", mimeType: "application/pdf", sizeBytes: 3 },
      },
      ["POST " + base + "/" + row.id + "/messages"]: () => {
        if (++posted === 1) throw new TypeError("network unavailable");
        return Response.json({
          ...detail,
          thread: { ...row, version: 4 },
          messages: [...detail.messages, { ...message, id: id(21), body: "Confirmed response", attachments: [] }],
        });
      },
    });
    const { user } = renderRoute("/operator/requests", { locale: "en" });
    await user.click(await screen.findByText(row.displayId));
    const dialog = await screen.findByRole("dialog"),
      d = within(dialog);
    await d.findByText(message.body);
    await user.click(d.getByRole("button", { name: en.portalInquiries.appendAction }));
    await user.type(d.getByRole("textbox"), "Confirmed response");
    await user.upload(
      dialog.querySelector("input[type=file]")!,
      new File(["pdf"], "example.pdf", { type: "application/pdf" }),
    );
    expect(await d.findByText("example.pdf")).toBeTruthy();
    await user.click(d.getByRole("button", { name: en.portalInquiries.sendAppend }));
    const retry = await d.findByRole("button", { name: "Retry" });
    expect((d.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(true);
    await user.click(retry);
    expect(await d.findByText("Confirmed response", { selector: "p.request-detail-block-text" })).toBeTruthy();
    const writes = fetch.mock.calls
      .filter(([u, o]) => String(u).endsWith("/messages") && o?.method === "POST")
      .map(([, o]) => ({ key: new Headers(o!.headers).get("Idempotency-Key"), body: JSON.parse(String(o!.body)) }));
    expect(writes).toHaveLength(2);
    expect(writes[0]).toEqual(writes[1]);
    expect(writes[0]!.body).toEqual({ body: "Confirmed response", attachmentIds: [id(19)] });
    expect(writes[0]!.key).toMatch(/^[\da-f-]{36}$/);
  });
  it("a fresh not-found response removes the open thread and composer after access changes", async () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    let gone = false;
    wire({
      ["GET " + base + "/" + row.id]: () =>
        gone ? Response.json({ code: "not_found" }, { status: 404 }) : Response.json(detail),
    });
    const { user } = renderRoute("/operator/requests", { locale: "en" });
    await user.click(await screen.findByText(row.displayId));
    const dialog = within(await screen.findByRole("dialog"));
    await dialog.findByText(message.body);
    gone = true;
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(dialog.queryByText(message.body)).toBeNull());
    expect(dialog.queryByRole("textbox")).toBeNull();
  });
  it("a manufacturer can reply on mobile and masked operator fields never become author names", async () => {
    mockSmallScreen(true);
    const manufacturer: Me = {
      ...me,
      user: {
        ...me.user,
        id: id(10),
        organizationId: id(12),
        role: "manufacturer",
        organizationType: "manufacturer",
        fullName: "Test manufacturer",
      },
    };
    const masked = {
      ...row,
      counterparty: "operator",
      counterpartyName: null,
      authorName: null,
      direction: "incoming",
      isRead: true,
    };
    const content = { ...detail, thread: masked, messages: [{ ...message, authorName: null }] };
    wire({
      "GET /api/auth/me": { body: manufacturer },
      ["GET " + base]: { body: { ...list, items: [masked] } },
      ["GET " + base + "/" + row.id]: { body: content },
    });
    const { user } = renderRoute("/manufacturer/requests?inbox=1", { locale: "en" });
    await user.click(await screen.findByText(row.subject));
    const d = within(await screen.findByRole("dialog"));
    await d.findByText(message.body);
    expect(d.getByRole("textbox", { name: "Your reply" })).toBeTruthy();
    expect(d.queryByText("Test operator")).toBeNull();
    expect(d.getAllByText("Operator (hidden)").length).toBeGreaterThan(0);
    expect(d.queryByText("Fixture plant")).toBeNull();
  });
  it("a changed identity before a send cannot author a write from a stale draft", async () => {
    let switched = false;
    const fetch = wire({
      "GET /api/auth/me": () => Response.json(switched ? { ...me, user: { ...me.user, id: id(90) } } : me),
    });
    const { user } = renderRoute("/operator/requests", { locale: "en" });
    await user.click(await screen.findByText(row.displayId));
    const d = within(await screen.findByRole("dialog"));
    await d.findByText(message.body);
    await user.click(d.getByRole("button", { name: en.portalInquiries.appendAction }));
    await user.type(d.getByRole("textbox"), "Must remain private");
    switched = true;
    await user.click(d.getByRole("button", { name: en.portalInquiries.sendAppend }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(fetch.mock.calls.some(([u, o]) => String(u).endsWith("/messages") && o?.method === "POST")).toBe(false);
  });
});

describe("OP-05 profile and navigation contracts", () => {
  it("shows only unread replies in the badge even when every unread item can be marked read", async () => {
    const fetch = wire({ ["GET " + base]: { body: { ...list, unreadCount: 8, unreadRepliedCount: 2 } } });
    const { user } = renderRoute("/operator/requests", { locale: "en" });
    await screen.findByText(row.subject);
    await waitFor(() => expect(document.querySelector("#request-unread-count")?.textContent).toBe("2"));
    expect((screen.getByRole("button", { name: /mark all as read/i }) as HTMLButtonElement).disabled).toBe(false);
    expect(fetch.mock.calls.some(([u]) => String(u).endsWith("inquiries/badge"))).toBe(false);
    await user.click(screen.getByRole("button", { name: /awaiting reply.*27/i }));
    await waitFor(() => expect(fetch.mock.calls.some(([u]) => String(u).includes("status=open"))).toBe(true));
  });
  it("a link from a published profile opens the addressed form; confirmed send uses that profile, the privacy selection and the signed-in actor", async () => {
    const profile = id(4),
      target = "/api/v1/catalog/companies/" + profile;
    const safe = {
      contractVersion: 2,
      view: "public",
      profileId: profile,
      bin: "000000000000",
      nameEn: "Fixture plant",
      nameRu: "Условный завод",
    };
    const fetch = wire({ ["GET " + target]: { body: safe }, ["POST " + base]: { body: detail } });
    const { user, router } = renderRoute("/operator/requests/manufacturer?profile=" + profile, { locale: "en" });
    const dialog = within(await screen.findByRole("dialog"));
    await dialog.findByText("Fixture plant");
    // `newRequest`: карточка получателя с подписью «Получатель» и «БИН …».
    expect(dialog.getByText("Recipient")).toBeTruthy();
    expect(dialog.getByText("BIN 000000000000")).toBeTruthy();
    expect(dialog.getByRole("checkbox")).toHaveProperty("checked", true);
    // Пустое сообщение: ошибка у поля, фокус на нём, запроса нет.
    await user.click(dialog.getByRole("button", { name: "Send inquiry" }));
    const box = dialog.getByRole("textbox");
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(box);
    expect(document.getElementById("final-request-message-error")?.textContent).toBe("Describe what needs clarification");
    await user.click(dialog.getByRole("checkbox"));
    expect(document.getElementById("final-request-private-hint")?.textContent).toMatch(/can see your name/);
    await user.click(dialog.getByRole("checkbox"));
    await user.type(box, "Please confirm the pressure");
    expect(box.getAttribute("aria-invalid")).toBeNull();
    await user.click(dialog.getByRole("button", { name: "Send inquiry" }));
    // `submitRequest`: шторка закрывается, вкладка «Исходящие», тост «Запрос отправлен».
    await screen.findByText("Inquiry sent");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(new URLSearchParams(router.state.location.search).get("direction")).toBe("outgoing");
    const writes = fetch.mock.calls.filter(([u, o]) => String(u).endsWith(base) && o?.method === "POST");
    expect(writes).toHaveLength(1);
    expect(JSON.parse(String(writes[0]![1]!.body))).toEqual({
      counterparty: "manufacturer",
      profileId: profile,
      subject: "Inquiry to Manufacturer",
      body: "Please confirm the pressure",
      anonymous: true,
      attachmentIds: [],
    });
    expect(new Headers(writes[0]![1]!.headers).get("x-imbc-inquiry-context")).toContain(me.user.id);
    expect(new Headers(writes[0]![1]!.headers).get("Idempotency-Key")).toMatch(/^[0-9a-f-]{36}$/);
  });
  it.each([
    ["ru", "Запрос в IMBC", "Отметить всё прочитанным"],
    ["kk", "IMBC-ге сұрау", "Барлығын оқылған деп белгілеу"],
  ] as const)("translates the real mounted feed in %s", async (locale, newMail, markAll) => {
    wire();
    renderRoute("/operator/requests", { locale });
    await screen.findByText(row.subject);
    expect(screen.getByRole("button", { name: newMail })).toBeTruthy();
    expect(screen.getByRole("button", { name: markAll })).toBeTruthy();
  });
});

it("does not transplant an unsent question when a second company link opens in the same tab", async () => {
  const first = id(4),
    second = id(45);
  function company(profileId: string) {
    return {
      contractVersion: 2,
      view: "public",
      profileId,
      bin: "000000000000",
      nameEn: "Test company " + profileId.slice(-2),
      nameRu: "Тест",
    };
  }
  wire({
    ["GET /api/v1/catalog/companies/" + first]: { body: company(first) },
    ["GET /api/v1/catalog/companies/" + second]: { body: company(second) },
  });
  const { user, router } = renderRoute("/operator/requests/manufacturer?profile=" + first, { locale: "en" });
  let dialog = within(await screen.findByRole("dialog"));
  await dialog.findByText("Test company 04");
  await user.type(dialog.getByRole("textbox"), "For the first recipient only");
  await act(async () => {
    await router.navigate("/operator/requests/manufacturer?profile=" + second);
  });
  dialog = within(await screen.findByRole("dialog"));
  await dialog.findByText("Test company 45");
  expect((dialog.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
});

it("opens the expert inbox from a notification path and preserves the operator identity only in its staff projection", async () => {
  const expert: Me = {
    ...me,
    user: {
      ...me.user,
      role: "expert",
      organizationType: "imbc",
      id: id(51),
      organizationId: id(52),
      fullName: "Test specialist",
    },
  };
  const fetch = wire({
    "GET /api/auth/me": { body: expert },
    ["GET " + base + "/" + row.id]: { body: { ...detail, thread: { ...row, isRead: true }, canReply: true } },
  });
  const { user } = renderRoute("/imbc/requests/inbox", { locale: "en" });
  // SME-07: the expert opens a thread from its subject; the number is a caption under it.
  await user.click(await screen.findByRole("button", { name: row.subject }));
  const d = within(await screen.findByRole("dialog"));
  await d.findByText(message.body);
  expect(d.getByText("Test operator")).toBeTruthy();
  expect(d.getByText("Hidden from the manufacturer")).toBeTruthy();
  expect(d.getByRole("textbox", { name: "Your reply" })).toBeTruthy();
  expect(fetch.mock.calls.some(([, opts]) => opts?.method === "POST")).toBe(false);
});
it("SME-07: shows the expert's subject, company and type columns and sends the type filter", async () => {
  const expert: Me = { ...me, user: { ...me.user, role: "expert", organizationType: "imbc", id: id(51), organizationId: id(52) } };
  const dd = { ...row, id: id(60), displayId: "INQ-060", subject: "Counterparty check", direction: "incoming", counterparty: "operator",
    counterpartyName: "Fixture buyer", anonymous: false, diligence: true, profile: { id: id(4), organizationName: "Fixture plant" } };
  const fetch = wire({
    "GET /api/auth/me": { body: expert },
    ["GET " + base]: { body: { ...list, items: [dd, { ...row, anonymous: false }], tabs: { ...list.tabs, direct: 3 } } },
    ["GET " + base + "/" + dd.id]: { body: { ...detail, thread: { ...dd, isRead: true }, canReply: true } },
  });
  const { user } = renderRoute("/imbc/requests", { locale: "en" });
  const table = await screen.findByRole("table");
  for (const header of ["Subject", "Company", "Type / counterparty", "Date", "Status"])
    expect(within(table).getByRole("columnheader", { name: header })).toBeTruthy();
  expect(within(table).getByText("Due Diligence inquiries")).toBeTruthy();
  expect(within(table).getByText("Manufacturers")).toBeTruthy();
  expect(screen.queryByText("Mark all as read")).toBeNull();
  expect(screen.getByRole("tab", { name: /Incoming to IMBC/ })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /Type \/ counterparty/ }));
  await user.click(await screen.findByRole("checkbox", { name: "Due Diligence inquiries" }));
  await waitFor(() =>
    expect(fetch.mock.calls.some(([u]) => new URL(String(u), "http://x").searchParams.getAll("type").includes("diligence"))).toBe(true),
  );
  // sme.js `thread` contextAction: an open DD request thread leads to the journal's run panel.
  await user.click(await screen.findByRole("button", { name: dd.subject }));
  const panel = within(await screen.findByRole("dialog"));
  expect((await panel.findByRole("link", { name: en.smeJournal.run })).getAttribute("href")).toBe("/imbc/due-diligence?thread=" + dd.id);
});
// P1-02 (owner's decision 05.12.2026, designer's wave 2; instead of IMBC-18 read-only mailbox of 01.12.2026): the IMBC
// General Director has no requests register and no correspondence. Every address of the SME mailbox shows «unavailable»
// and asks the inquiry API nothing; the server refuses it as well (GEN-08).
it.each([false, true])(
  "P1-02: the IMBC General Director gets no mailbox at the SME addresses and reads no inquiry (mobile=%s)",
  async (small) => {
    mockSmallScreen(small);
    const director: Me = {
      ...me,
      user: { ...me.user, role: "director", organizationType: "imbc", id: id(71), organizationId: id(52), fullName: "Test director" },
    };
    for (const address of ["/imbc/requests", "/imbc/requests/operator?archive=1", "/imbc/requests/inbox", `/imbc/requests?inquiry=${row.id}`]) {
      const fetch = wire({ "GET /api/auth/me": { body: director } });
      const { router } = renderRoute(address, { locale: "en" });
      // The shell's rule (`destinationFor`) leads the director from any /imbc/requests address to the role home.
      await waitFor(() => expect(router.state.location.pathname).toBe(roleHome("director")));
      await act(async () => {});
      expect(fetch.mock.calls.some(([u]) => String(u).includes(base))).toBe(false);
      expect(screen.queryByText(row.subject)).toBeNull();
      expect(screen.queryByText(en.portalInquiries.sme.viewOnly)).toBeNull();
      cleanup();
    }
  },
);
it.each(["administrator", "observer"] as const)(
  "does not fetch conversation data for %s at the incoming-mail alias",
  async (role) => {
    const actor: Me = {
      ...me,
      user: { ...me.user, role, organizationType: role === "observer" ? "observer" : "imbc" },
    };
    const fetch = wire({ "GET /api/auth/me": { body: actor } });
    renderRoute("/imbc/requests/inbox", { locale: "en" });
    await waitFor(() => expect(fetch.mock.calls.some(([u]) => String(u).endsWith("/auth/me"))).toBe(true));
    await act(async () => {});
    expect(fetch.mock.calls.some(([u]) => String(u).includes(base))).toBe(false);
    expect(screen.queryByText(row.subject)).toBeNull();
  },
);

it.each([true, false])(
  "opens the manufacturer default mailbox and sends a support inquiry without selecting another company (mobile=%s)",
  async (small) => {
    mockSmallScreen(small);
    const m = { ...me, user: { ...me.user, role: "manufacturer", organizationType: "manufacturer" } };
    let sent: Record<string, unknown> | undefined;
    const fetch = wire({
      "GET /api/auth/me": { body: m },
      ["POST " + base]: (_url, req) => {
        sent = JSON.parse(String(req?.body));
        return Response.json(detail);
      },
    });
    const { user } = renderRoute("/manufacturer/requests", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: "Contact IMBC" }));
    const panel = await screen.findByRole("dialog");
    expect(panel.querySelector("form#manufacturer-imbc-form")).toBeTruthy();
    expect(panel.querySelector("#manufacturer-imbc-files")).toBeTruthy();
    expect(within(panel).queryByRole("listbox")).toBeNull();
    await user.type(within(panel).getByRole("textbox", { name: /subject/i }), "Manufacturing inquiry");
    await user.type(within(panel).getByRole("textbox", { name: /message/i }), "Clarify the procedure.");
    await user.click(within(panel).getByRole("button", { name: /send inquiry/i }));
    await waitFor(() =>
      expect(sent).toEqual({
        counterparty: "imbc",
        subject: "Manufacturing inquiry",
        body: "Clarify the procedure.",
        anonymous: false,
        attachmentIds: [],
      }),
    );
    // A-24: the form closes with a toast and the «Outgoing» list; the author's own thread is not opened with «Your reply».
    expect((await screen.findAllByText(en.portalInquiries.sent)).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("textbox", { name: en.portalInquiries.reply })).toBeNull();
    await waitFor(() =>
      expect(fetch.mock.calls.some(([u, o]) => (!o?.method || o.method === "GET") && String(u).includes(base + "?") && String(u).includes("direction=outgoing"))).toBe(true),
    );
  },
);
it.each(["operator", "manufacturer"] as const)(
  "opens the staff default mailbox and starts a real conversation with the selected %s",
  async (kind) => {
    const expert = { ...me, user: { ...me.user, role: "expert", organizationType: "imbc" } };
    const target = { id: id(87), name: "Synthetic receiving organisation" };
    let sent: Record<string, unknown> | undefined;
    const direct = {
      ...row,
      direction: "direct",
      staffDirect: { operator: "Synthetic buyer", manufacturer: "Synthetic plant" },
    };
    wire({
      "GET /api/auth/me": { body: expert },
      ["GET " + base]: { body: { ...list, items: [direct], tabs: { ...list.tabs, direct: 1 } } },
      ["GET " + base + "/recipients"]: (url) =>
        Response.json({ items: url.searchParams.get("kind") === kind ? [target] : [] }),
      ["POST " + base]: (_url, req) => {
        sent = JSON.parse(String(req?.body));
        return Response.json(detail);
      },
    });
    const { user } = renderRoute("/imbc/requests", { locale: "en" });
    await user.click(await screen.findByRole("tab", { name: /Operator ↔ Manufacturer conversations/i }));
    await screen.findByText("Synthetic buyer ↔ Synthetic plant");
    await user.click(screen.getByRole("button", { name: "New inquiry" }));
    const panel = within(await screen.findByRole("dialog"));
    await user.click(panel.getByRole("radio", { name: kind === "operator" ? "Operator" : "Manufacturer" }));
    // The organisation field is the shared search combobox; its list opens in a portal above the dialog.
    await user.type(panel.getByRole("combobox", { name: /organisation/i }), "Synthetic");
    await user.click(await screen.findByRole("option", { name: target.name }));
    await user.type(panel.getByRole("textbox", { name: /subject/i }), "A question");
    await user.type(panel.getByRole("textbox", { name: /message/i }), "Verify these dates.");
    await user.click(panel.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(sent).toEqual({
        subject: "A question",
        body: "Verify these dates.",
        counterparty: kind,
        ...(kind === "operator" ? { operatorOrganizationId: target.id } : { profileId: target.id }),
        anonymous: false,
        attachmentIds: [],
      }),
    );
  },
);

it("P1-04: the SME comments, with files, in an answered operator ↔ manufacturer dialogue the server opens to it", async () => {
  mockSmallScreen(false);
  const expert: Me = { ...me, user: { ...me.user, role: "expert", organizationType: "imbc", id: id(81), organizationId: id(52), fullName: "Test specialist" } };
  const direct = { ...row, direction: "direct", status: "received_reply", staffDirect: { operator: "Synthetic buyer", manufacturer: "Synthetic plant" } };
  const reply = { ...message, id: id(9), senderRole: "manufacturer", authorName: "Plant engineer", body: "Rating confirmed", attachments: [] };
  let sent: unknown = null;
  wire({
    "GET /api/auth/me": { body: expert },
    ["GET " + base]: { body: { ...list, items: [direct], tabs: { ...list.tabs, direct: 1 } } },
    ["GET " + base + "/" + row.id]: { body: { thread: direct, messages: [message, reply], canReply: true } },
    ["POST " + base + "/" + row.id + "/messages"]: (_u, init) => {
      sent = JSON.parse(String(init?.body));
      const comment = { ...message, id: id(10), senderRole: "expert", authorName: "Test specialist", body: "Test comment from IMBC", attachments: [] };
      return Response.json({ thread: { ...direct, version: 4 }, messages: [message, reply, comment], canReply: true });
    },
  });
  const { user } = renderRoute("/imbc/requests", { locale: "en" });
  await user.click(await screen.findByRole("button", { name: row.subject }));
  const d = within(await screen.findByRole("dialog"));
  await d.findByText("Rating confirmed");
  await user.type(d.getByRole("textbox", { name: en.portalInquiries.imbcComment }), "Test comment from IMBC");
  expect(d.getByRole("button", { name: en.portalInquiries.attach })).toBeTruthy();
  await user.click(d.getByRole("button", { name: en.portalInquiries.addComment }));
  await d.findByText("Test comment from IMBC");
  expect(sent).toMatchObject({ body: "Test comment from IMBC" });
});

it("A-38: two states — a legacy request closed without a reply reads, links and filters as «Awaiting reply»", async () => {
  const closed = { ...row, status: "closed_without_reply" };
  const fetch = wire({ ["GET " + base]: { body: { ...list, items: [closed] } } });
  const { user } = renderRoute("/operator/requests?status=closed_without_reply", { locale: "en" });
  const subject = await screen.findByText(row.subject);
  const line = subject.closest("[data-request-row]") as HTMLElement;
  expect(within(line).getByText(en.portalInquiries.open)).toBeTruthy();
  expect(within(line).queryByText(en.portalInquiries.closed_without_reply)).toBeNull();
  const statuses = fetch.mock.calls
    .map(([u]) => new URL(String(u), location.origin))
    .filter((u) => u.pathname === base)
    .map((u) => u.searchParams.getAll("status"));
  expect(statuses.at(-1)).toEqual(["open"]);
  await user.click(document.querySelector<HTMLElement>('[data-fa=filter][data-fv="ra:status"]')!);
  const pop = document.querySelector("#final-popover > [data-final-pop]") as HTMLElement;
  await waitFor(() => expect(within(pop).queryAllByRole("checkbox").length).toBeGreaterThan(0));
  expect(within(pop).getAllByRole("checkbox").map((box) => box.closest("label")?.textContent)).toEqual([
    en.portalInquiries.open,
    en.portalInquiries.received_reply,
  ]);
});
