import { ROLES, type ReviewSectionDecisionInput } from "@imbc/contracts";
import { dismissAllToasts, getToasts } from "@/portal/ui/toast-store";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ReviewWorkbenchPage } from "@/features/reviews/workbench";
import { reviewSubjectKey } from "@/features/reviews/data";
import { renderRoute } from "./support/render";
import { problem } from "./support/api";
import {
  REVIEW_API,
  REVIEW_ID,
  REVIEW_NAME,
  REVIEW_NEW_TIME,
  REVIEW_PROFILE,
  REVIEW_TIME,
  REVIEW_URL,
  reviewFixture,
  reviewFile,
  stubReview,
} from "./support/review-workflow";
import { uuid } from "./support/profile-fixtures";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import kk from "../messages/kk.json";

const mount = (locale: "en" | "ru" | "kk" = "en") =>
  renderRoute(REVIEW_URL, {
    locale,
    routes: [
      { path: REVIEW_URL, element: <ReviewWorkbenchPage assignmentId={REVIEW_ID} /> },
      { path: "/reviews", element: <h1>Demo queue</h1> },
      { path: "/imbc/profiles/:id/due-diligence", element: <h1>Demo diligence</h1> },
    ],
  });
// js/sme-profile-review.js `resolve`: после результата — к задачам с тостом (флоу прототипа).
const toastMessages = () => getToasts().map((item) => item.message);
const active = (kind: string) => screen.getByRole("region", { name: kind });
// REV-07: the result button is named by its visible text ("Approve and publish" / "Approve all changes").
const SUBMIT = new RegExp(`^(${en.smeReview.publish}|${en.smeReview.approve})$`);
async function choose(
  user: ReturnType<typeof mount>["user"],
  container: ReturnType<typeof within>,
  name: string | RegExp,
  value: string,
) {
  await user.click(container.getByRole("button", { name, expanded: false }));
  await user.click(await screen.findByRole("option", { name: value }));
}
async function expandRemark(user: ReturnType<typeof mount>["user"], panel: ReturnType<typeof within>, name: string = en.smeReview.whole) {
  const trigger = await panel.findByRole("button", { name });
  if (trigger.getAttribute("aria-expanded") !== "true") await user.click(trigger);
  return trigger;
}
async function noteDialog(user:ReturnType<typeof mount>["user"], panel:ReturnType<typeof within>, edit=false) {
  await user.click(panel.getByRole("button",{name:edit ? en.smeReview.editRemark : en.smeReview.addRemark}));
  return within(await screen.findByRole("dialog",{name:en.smeReview.addRemark}));
}
async function saveNote(user:ReturnType<typeof mount>["user"], dialog:ReturnType<typeof within>, text:string) {
  const input=dialog.getByRole("textbox",{name:/Comment text/});
  await user.clear(input); await user.type(input,text);
  await user.click(dialog.getByRole("button",{name:en.smeReview.save}));
}
describe("exact submitted SME workbench REV05–09", () => {
  it("prepares, edits and removes a field remark; sends its canonical path separately from the section comment",async()=>{
    const submitted:ReviewSectionDecisionInput[]=[];
    const f=reviewFixture();
    stubReview("expert",{[`POST ${REVIEW_API}/section-decision`]:(_url,init)=>{
      const body=JSON.parse(String(init?.body)) as ReviewSectionDecisionInput;
      submitted.push(body);
      const section=f.workbench.sections.find(s=>s.revisionId===body.sectionRevisionId)!;
      section.decision={id:uuid(2100+submitted.length),outcome:body.outcome,comment:body.comment??body.fieldRemarks?.[0]?.text??null,fieldRemarks:body.fieldRemarks??[],decidedAt:REVIEW_NEW_TIME};
      return Response.json({assignmentId:REVIEW_ID,sectionRevisionId:section.revisionId,decisions:[{id:section.decision.id,comment:section.decision.comment,outcome:section.decision.outcome,decidedAt:REVIEW_NEW_TIME,assignmentId:REVIEW_ID,expertId:f.workbench.assignment.expertId,subject:{kind:"section",sectionRevisionId:section.revisionId}}]});
    }},f);
    const {user}=mount();await screen.findByText(REVIEW_NAME);
    const area=within(active(en.profileEditor.sections.main_information));
    await user.click(await area.findByRole("button",{name:en.smeReview.addRemark}));
    let drawer=within(await screen.findByRole("dialog",{name:en.smeReview.addRemark}));
    // js/sme-profile-review.js `chooseNote`: окно открывается на «Раздел целиком»; пустой текст — ошибка при сохранении.
    expect(drawer.getByRole("button",{name:en.smeReview.field}).textContent).toContain(en.smeReview.whole);
    await user.click(drawer.getByRole("button",{name:en.smeReview.save}));
    expect(drawer.getByText(en.smeReview.required)).toBeTruthy();
    await user.click(drawer.getByRole("button",{name:en.smeReview.field}));
    const websiteOption = await screen.findByRole("option",{name:/Website/i});
    const websiteTitle = websiteOption.textContent!;
    await user.click(websiteOption);
    await user.type(drawer.getByRole("textbox",{name:/Comment text/}),"First website comment");
    await user.click(drawer.getByRole("button",{name:en.smeReview.save}));
    const website = await area.findByRole("button", {name: websiteTitle});
    expect(website.getAttribute("aria-expanded")).toBe("false");
    expect(within(website.closest("li")!).queryByText("First website comment")).toBeNull();
    website.focus();
    await user.keyboard("{Enter}");
    expect(await area.findByText("First website comment")).toBeTruthy();
    await user.click(area.getByRole("button",{name:en.smeReview.editRemark}));
    drawer=within(await screen.findByRole("dialog"));await user.clear(drawer.getByRole("textbox",{name:/Comment text/}));
    await user.type(drawer.getByRole("textbox",{name:/Comment text/}),"Please correct the website.");
    await user.click(drawer.getByRole("button",{name:en.smeReview.save}));
    await user.click(area.getByRole("button",{name:en.smeReview.addRemark}));
    drawer=within(await screen.findByRole("dialog"));
    await user.click(drawer.getByRole("button",{name:en.smeReview.field}));
    const secondOption = (await screen.findAllByRole("option")).find(o=>!/Website|Entire section/i.test(o.textContent??""))!;
    const secondTitle = secondOption.textContent!;
    await user.click(secondOption);
    await user.type(drawer.getByRole("textbox",{name:/Comment text/}),"Discard phone comment");
    await user.click(drawer.getByRole("button",{name:en.smeReview.save}));
    const second = await expandRemark(user, area, secondTitle);
    const first = await expandRemark(user, area, websiteTitle);
    expect(second.getAttribute("aria-expanded")).toBe("true");
    expect(first.getAttribute("aria-expanded")).toBe("true");
    await user.click(first);
    expect(first.getAttribute("aria-expanded")).toBe("false");
    expect(second.getAttribute("aria-expanded")).toBe("true");
    const secondRow = within(second.closest("li")!);
    expect(secondRow.getByText("Discard phone comment")).toBeTruthy();
    await user.click(secondRow.getByRole("button",{name:en.smeReview.delete}));
    // Удаление — с подтверждением прототипа «Удалить замечание?».
    const confirmDelete=within(await screen.findByRole("alertdialog",{name:en.smeReview.delete}));
    expect(confirmDelete.getByText(en.smeReview.deleteHint)).toBeTruthy();
    await user.click(confirmDelete.getByRole("button",{name:en.smeReview.removeRemark}));
    expect(area.queryByText("Discard phone comment",{exact:false})).toBeNull();
    await waitFor(()=>expect(submitted).toHaveLength(4));
    expect(submitted.map(v=>v.expectedDecisionId)).toEqual([null,uuid(2101),uuid(2102),uuid(2103)]);
    expect(submitted[3]).toMatchObject({outcome:"rejected",comment:null,expectedDecisionId:uuid(2103),fieldRemarks:[{path:"website",text:"Please correct the website."}]});
  });
  it("shows the captured description and pinned logo and refuses an acceptance when those logo bytes are unavailable", async () => {
    const f = reviewFixture(),
      main = f.sections.main_information;
    if (main.kind !== "main_information") throw Error();
    const logo = {
      ...reviewFile(983),
      originalName: "company-mark.png",
      mediaType: "image/png",
      contentAvailable: false,
      canDownload: false,
    };
    main.data.editable.description = "Submitted manufacturer description";
    main.data.editable.logoFileId = logo.fileId;
    main.data.logo = logo;
    const api = stubReview("expert", {}, f);
    const { user } = mount();
    await screen.findByText("Submitted manufacturer description");
    // REV-05, карточка «Бренд и описание» прототипа: недоступные байты логотипа не показываются и не скачиваются.
    expect(document.querySelector('img[src*="' + logo.fileId + '"]')).toBeNull();
    expect(document.querySelector('a[href*="' + logo.fileId + '"]')).toBeNull();
    await user.click(screen.getByRole("button", { name: en.smeReview.accept }));
    expect(
      api.mock.calls.some(([path, init]) => String(path).endsWith("/section-decision") && init?.method === "POST"),
    ).toBe(false);
  });
  it.each([
    { locale: "en", m: en },
    { locale: "ru", m: ru },
    { locale: "kk", m: kk },
  ] as const)("REV-05: the section body uses the prototype's profile cards; the login address is read-only next to the contacts in $locale", async ({ locale, m }) => {
    // Owner decision 03.12.2026: the IMBC specialist sees the manufacturer's sign-in email in the review, read only,
    // in «Связь и производственные площадки» next to the company contacts; it is not in the legal card.
    const f = reviewFixture(),
      main = f.sections.main_information;
    if (main.kind !== "main_information") throw Error();
    main.data.loginEmail = "producer-login@review.local";
    stubReview("expert", {}, f);
    mount(locale);
    await screen.findAllByText("Demo city, Demo submitted factory address");
    const section = active(m.profileEditor.sections.main_information);
    const cards = Array.from(section.querySelectorAll<HTMLElement>(".profile-card.mfr-card"));
    expect(cards.map((card) => card.querySelector("h3")?.textContent)).toEqual([m.manufacturerProfileWorkspace.brand, m.profileView.legal, m.manufacturerProfileWorkspace.connection]);
    const connection = cards[2]!,
      login = connection.querySelector<HTMLElement>("[data-review-login-email]")!;
    expect(within(login).getByText(m.profileView.loginEmail)).toBeTruthy();
    expect(within(login).getByText("producer-login@review.local")).toBeTruthy();
    expect(within(login).getByText(m.profileView.loginHint)).toBeTruthy();
    expect(within(connection).getByText(m.profileView.companyEmail)).toBeTruthy();
    // Read only: no input, button or link for the address; the legal card and the other cards do not repeat it.
    expect(login.querySelector("input, textarea, button, a")).toBeNull();
    expect(within(section).getAllByText("producer-login@review.local")).toHaveLength(1);
    expect(within(cards[1]!).queryByText(m.profileView.loginEmail)).toBeNull();
    // The decision block and field remarks stay under the section.
    expect(within(section).getByRole("region", { name: m.reviewWorkflow.sectionDecision })).toBeTruthy();
  });
  it("REV-05: a review without a manufacturer account shows «not specified» for the sign-in email", async () => {
    const f = reviewFixture(),
      main = f.sections.main_information;
    if (main.kind !== "main_information") throw Error();
    main.data.loginEmail = null;
    stubReview("expert", {}, f);
    mount();
    await screen.findAllByText("Demo city, Demo submitted factory address");
    const login = active(en.profileEditor.sections.main_information).querySelector<HTMLElement>("[data-review-login-email]")!;
    expect(within(login).getByText(en.portal.ui.notSpecified)).toBeTruthy();
    expect(within(login).queryByText(en.profileView.loginHint)).toBeNull();
  });
  it("MAN-01 (06.12.2026): the header shows the application's phone as a tel: link and the «heard about us» answer", async () => {
    for (const [locale, messages] of [
      ["en", en],
      ["ru", ru],
      ["kk", kk],
    ] as const) {
      const f = reviewFixture();
      f.workbench.registration = { phone: "+77001234567", heardAboutUs: "Demo exhibition" };
      stubReview("expert", {}, f);
      mount(locale);
      await screen.findByRole("heading", { name: messages.reviewWorkflow.reviewTitle.replace("{name}", REVIEW_NAME) });
      const phone = document.querySelector<HTMLElement>("[data-review-registration-phone]")!;
      expect(phone.textContent, locale).toBe(`${messages.smeReview.registrationPhone} +7 (700) 123-45-67`);
      expect(within(phone).getByRole("link").getAttribute("href"), locale).toBe("tel:+77001234567");
      expect(document.querySelector("[data-review-registration-heard]")!.textContent, locale).toBe(
        `${messages.smeReview.registrationHeard} Demo exhibition`,
      );
      cleanup();
    }
    // An older API build sends no registration block; a migrated profile has neither value: nothing is shown.
    for (const registration of [undefined, { phone: null, heardAboutUs: null }]) {
      const f = reviewFixture();
      f.workbench.registration = registration;
      stubReview("expert", {}, f);
      mount();
      await screen.findByRole("heading", { name: en.reviewWorkflow.reviewTitle.replace("{name}", REVIEW_NAME) });
      expect(document.querySelector("[data-review-registration-phone],[data-review-registration-heard]")).toBeNull();
      cleanup();
    }
  });
  it("REV-06: one click accepts the section and its undecided document", async () => {
    const sent:ReviewSectionDecisionInput[]=[];
    stubReview("expert",{[`POST ${REVIEW_API}/section-decision`]:(_url,init)=>{sent.push(JSON.parse(String(init?.body))); return Response.json({assignmentId:REVIEW_ID,decisions:[]});}});
    const { user } = mount();
    await screen.findByText(REVIEW_NAME);
    await user.click(
      await screen.findByRole("button", {
        name: `${en.profileEditor.sections.documents} · ${en.reviewWorkflow.decisionMissing}`,
      }),
    );
    const section = active(en.profileEditor.sections.documents);
    const accept = await within(section).findByRole("button", { name: en.smeReview.accept });
    expect(accept.hasAttribute("disabled")).toBe(false);
    await user.click(accept);
    await waitFor(()=>expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({outcome:"verified",items:[{subject:{kind:"document"},outcome:"verified"}]});
  });
  it("compares two frozen brand descriptions and keeps the accepted and submitted logo versions distinct", async () => {
    const f = reviewFixture(),
      s = f.sections.main_information;
    if (s.kind !== "main_information") throw Error();
    f.workbench.hasPendingChanges = true;
    for (const row of f.workbench.sections) {
      row.reviewRequired = row.kind === "main_information";
      if (!row.reviewRequired) row.retainedDecisionId = uuid(1701);
    }
    s.data.editable.description = "Submitted brand";
    s.data.logo = { ...reviewFile(983), originalName: "new-mark.png", mediaType: "image/png" };
    s.data.editable.logoFileId = s.data.logo.fileId;
    const old = structuredClone(s.data);
    old.editable.description = "Accepted brand";
    old.logo = { ...reviewFile(984), originalName: "old-mark.png", mediaType: "image/png" };
    old.editable.logoFileId = old.logo.fileId;
    stubReview(
      "expert",
      {
        [`GET ${REVIEW_API}/sections/main_information`]: {
          body: { ...s, accepted: { revisionId: uuid(1770), data: old } },
        },
      },
      f,
    );
    mount();
    expect(await screen.findByText("Accepted brand")).toBeTruthy();
    const before = [...document.querySelectorAll(".review-value[data-version=before]")]
      .map((e) => e.textContent)
      .join(" ");
    const after = [...document.querySelectorAll(".review-value[data-version=after]")]
      .map((e) => e.textContent)
      .join(" ");
    expect(before).toContain("old-mark.png");
    expect(after).toContain("new-mark.png");
    expect(after).toContain("Submitted brand");
  });
  it("keeps an unrecorded citizen share unknown and compares it to a confirmed zero at the time of submission", async () => {
    const f = reviewFixture(),
      s = f.sections.personnel;
    if (s.kind !== "personnel") throw Error();
    f.workbench.hasPendingChanges = true;
    for (const row of f.workbench.sections) {
      row.reviewRequired = row.kind === "personnel";
      if (!row.reviewRequired) row.retainedDecisionId = uuid(1701);
    }
    s.data.editable.citizenCount = 0;
    s.data.citizenSharePct = 0;
    s.data.editable.nonresidentCount = 3;
    const old = structuredClone(s.data);
    old.editable.citizenCount = null;
    old.citizenSharePct = null;
    stubReview(
      "expert",
      { [`GET ${REVIEW_API}/sections/personnel`]: { body: { ...s, accepted: { revisionId: uuid(1991), data: old } } } },
      f,
    );
    mount();
    await waitFor(() => expect(document.querySelector('[data-screen="SME-REVIEW-DIFF"]')).toBeTruthy());
    await waitFor(() =>
      expect(
        [...document.querySelectorAll(".review-value[data-version=after]")].map((e) => e.textContent),
      ).toContainEqual(expect.stringMatching(/0%$/)),
    );
    const before = [...document.querySelectorAll(".review-value[data-version=before]")].map((e) => e.textContent);
    expect(before).not.toContainEqual(expect.stringMatching(/0%$/));
    expect(before).not.toContainEqual(expect.stringMatching(/67%$/));
  });
  it("compares the accepted and submitted versions of one field, with unchanged sections behind the context toggle", async () => {
    const fixture = reviewFixture();
    fixture.workbench.hasPendingChanges = true;
    for (const row of fixture.workbench.sections) row.reviewRequired = row.kind === "contacts";
    for (const row of fixture.workbench.sections) if (!row.reviewRequired) row.retainedDecisionId = uuid(1701);
    const contact = fixture.sections.contacts;
    if (contact.kind !== "contacts") throw Error();
    const old = structuredClone(contact.data);
    old.contacts[0]!.fullName = "Previously approved";
    contact.data.contacts[0]!.fullName = "Newly submitted";
    stubReview(
      "expert",
      {
        [`GET ${REVIEW_API}/sections/contacts`]: {
          body: {
            ...contact,
            accepted: { revisionId: uuid(1770), data: old, selectedContactRoles: contact.selectedContactRoles },
          },
        },
      },
      fixture,
    );
    const { user } = mount();
    await waitFor(() => expect(document.querySelector('[data-screen="SME-REVIEW-DIFF"]')).toBeTruthy());
    expect(await screen.findByText("Previously approved")).toBeTruthy();
    expect(document.querySelector(".review-value[data-version=after]")?.textContent).toContain("Newly submitted");
    const section = active(en.profileEditor.sections.contacts);
    const heading = within(section).getByRole("heading", { name: en.profileEditor.sections.contacts, level: 2 });
    const card = heading.closest(".profile-card") as HTMLElement;
    expect(card.querySelector("header")?.contains(heading)).toBe(true);
    expect(within(card.querySelector("header")!).getByRole("button", { name: en.smeReview.remark })).toBeTruthy();
    expect(within(card).getByRole("button", { name: en.smeReview.accept })).toBeTruthy();
    const allData = within(card).getByRole("button", { name: en.smeReview.allData });
    expect(allData.getAttribute("aria-expanded")).toBe("false");
    await user.click(allData);
    expect(allData.getAttribute("aria-expanded")).toBe("true");
    expect(within(card).getByRole("table").closest(".profile-card")).toBe(card);
    expect(within(section).getAllByRole("heading", { name: en.profileEditor.sections.contacts })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /Personnel/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: /unchanged/i }));
    expect(screen.getByRole("button", { name: /Personnel/ })).toBeTruthy();
  });
  it("links a saved contact marker to its own accordion and opens a new remark on the chosen contact field", async () => {
    const f = reviewFixture();
    const contacts = f.workbench.sections.find(section => section.kind === "contacts")!;
    contacts.decision = { id: uuid(1947), outcome: "rejected", comment: "Check the department",
      fieldRemarks: [{ path: "contacts.1.email", text: "Use the work mailbox" }], decidedAt: REVIEW_TIME };
    const api = stubReview("expert", {}, f);
    const { user } = mount();
    await screen.findAllByText("Demo city, Demo submitted factory address");
    await user.click(screen.getByRole("button", { name: /^Contacts ·/ }));
    const area = within(active(en.profileEditor.sections.contacts));
    const table = await area.findByRole("table");
    const cell = within(table).getAllByRole("row")[2]!;
    const marker = within(cell).getByRole("button", { name: /Use the work mailbox/ });
    const sectionNote = await expandRemark(user, area);
    await user.click(marker);
    const fieldNote = area.getByRole("button", { name: /Contact 2.*Email/i });
    expect(document.activeElement).toBe(fieldNote);
    expect(sectionNote.getAttribute("aria-expanded")).toBe("true");
    expect(fieldNote.getAttribute("aria-expanded")).toBe("true");
    expect(within(fieldNote.closest("li")!).getByText("Use the work mailbox")).toBeTruthy();
    await user.click(fieldNote);
    expect(sectionNote.getAttribute("aria-expanded")).toBe("true");
    await user.click(within(cell).getByRole("button", { name: /Add a comment:.*phone/i }));
    const form = within(await screen.findByRole("dialog"));
    expect(form.getByRole("button", { name: en.smeReview.field }).textContent).toMatch(/Contact 2.*Phone/i);
    expect(api.mock.calls.some(([url]) => String(url).endsWith("/section-decision"))).toBe(false);
  });
  it("links a personnel field marker to its own remark without changing the saved review", async () => {
    const f = reviewFixture();
    const personnel = f.workbench.sections.find(row => row.kind === "personnel")!;
    personnel.decision = { id: uuid(1948), outcome: "rejected", comment: null, decidedAt: REVIEW_TIME,
      fieldRemarks: [{ path: "managersCount", text: "Check the manager count" },
        { path: "engineersCount", text: "Check the engineer count" }] };
    const api = stubReview("expert", {}, f);
    const { user } = mount();
    await user.click(await screen.findByRole("button", { name: /^Personnel ·/ }));
    const scope = within(active(en.profileEditor.sections.personnel));
    const marker = await scope.findByRole("button", { name: /Check the manager count/ });
    marker.focus();
    await user.keyboard("{Enter}");
    const manager = scope.getByRole("button", { name: en.profilePersonnel.managersCount });
    expect(document.activeElement).toBe(manager);
    expect(manager.getAttribute("aria-expanded")).toBe("true");
    expect(scope.getByRole("button", { name: en.profilePersonnel.engineersCount }).getAttribute("aria-expanded")).toBe("false");
    expect(api.mock.calls.some(([url]) => String(url).endsWith("/section-decision"))).toBe(false);
  });
  it("opens the assigned submitted profile on a 768px device without a write or a decision form", async () => {
    const original = window.matchMedia.bind(window);
    const mobile = vi
      .spyOn(window, "matchMedia")
      .mockImplementation((q) => ({ ...original(q), matches: q.includes("768px") }));
    try {
      const f = reviewFixture();
      const api = stubReview(
        "expert",
        Object.fromEntries(
          Object.entries(f.sections).map(([k, v]) => [`GET ${REVIEW_API}/sections/${k}?preview=1`, { body: v }]),
        ),
        f,
      );
      mount();
      await screen.findAllByText("Demo city, Demo submitted factory address");
      expect(api.mock.calls.some(([url, opts]) => String(url).startsWith(REVIEW_API) && opts?.method === "POST")).toBe(
        false,
      );
      expect(screen.queryByRole("button", { name: en.reviewWorkflow.saveDecision })).toBeNull();
      expect(screen.queryByRole("button", { name: SUBMIT })).toBeNull();
    } finally {
      mobile.mockRestore();
    }
  });
  it("saves a section acceptance without offering an operator preview or changing another section", async () => {
    const f = reviewFixture();
    const values: ReviewSectionDecisionInput[] = [];
    const main = f.workbench.sections.find((v) => v.kind === "main_information")!;
    stubReview(
      "expert",
      {
        [`POST ${REVIEW_API}/section-decision`]: (_url, init) => {
          const v = JSON.parse(String(init?.body)) as ReviewSectionDecisionInput;
          values.push(v);
          const saved = { id: uuid(1900), outcome: v.outcome, comment: null, decidedAt: REVIEW_TIME };
          main.decision = saved;
          return Response.json({
            assignmentId: REVIEW_ID,
            sectionRevisionId: v.sectionRevisionId,
            decisions: [
              {
                ...saved,
                assignmentId: REVIEW_ID,
                expertId: f.workbench.assignment.expertId,
                subject: { kind: "section", sectionRevisionId: v.sectionRevisionId },
              },
            ],
          });
        },
      },
      f,
    );
    const { user } = mount();
    await screen.findAllByText("Demo city, Demo submitted factory address");
    expect(screen.queryByRole("button", { name: en.smeReview.preview })).toBeNull();
    await user.click(screen.getByRole("button", { name: en.smeReview.accept }));
    await waitFor(() =>
      expect(values).toEqual([
        { sectionRevisionId: main.revisionId, expectedDecisionId: null, outcome: "verified", comment: null, items: [] },
      ]),
    );
    await user.click(screen.getByRole("button", { name: en.smeReview.next }));
    await user.click(screen.getByRole("button", { name: en.smeReview.remark }));
    const notePanel=within(await screen.findByRole("dialog"));
    expect(notePanel.getByRole("textbox",{name:/Comment text/})).toBeTruthy();
    // Окно открывается на «Раздел целиком», поля раздела — в списке «Поле анкеты».
    expect(notePanel.getByRole("button",{name:en.smeReview.field}).textContent).toContain(en.smeReview.whole);
    expect(values).toHaveLength(1);
  });
  it.each(ROLES.filter((role) => role !== "expert"))("%s never opens or reads a workbench", async (role) => {
    const api = stubReview(role);
    mount();
    await screen.findByText(en.reviewWorkflow.errors.forbidden);
    expect(api.mock.calls.some(([url]) => String(url).startsWith(REVIEW_API))).toBe(false);
  });
  it.each(["en", "ru", "kk"] as const)(
    "%s reads exact seven sections, frozen labels and numeric captured files without producer queries",
    async (locale) => {
      const messages = { en, ru, kk }[locale],
        api = stubReview();
      const { user } = mount(locale);
      await screen.findByRole("heading", { name: messages.reviewWorkflow.reviewTitle.replace("{name}", REVIEW_NAME) });
      await screen.findAllByText("Demo city, Demo submitted factory address");
      expect(api.mock.calls.filter(([url]) => String(url).includes(`${REVIEW_API}/sections/`))).toHaveLength(7);
      expect(
        api.mock.calls.some(
          ([url]) =>
            String(url).includes("/own/") ||
            String(url).includes("/dictionaries/") ||
            String(url).includes("/org-chart-sample"),
        ),
      ).toBe(false);
      await user.click(
        screen.getByRole("button", { name: new RegExp(`^${messages.profileEditor.sections.products}`) }),
      );
      // REV-05: таблица продукции прототипа; подробности позиции — в панели «Просмотреть».
      const products = within(active(messages.profileEditor.sections.products));
      await products.findByText("0012345678");
      expect(products.getByText((content) => content.replace(/\D/g, "") === "9007199254740993125")).toBeTruthy();
      await user.click(active(messages.profileEditor.sections.products).querySelector("[data-row-menu]") as HTMLElement);
      await user.click(await screen.findByRole("menuitem", { name: messages.profileView.view }));
      const details = within(await screen.findByRole("dialog"));
      expect(details.getByText("Demo held product certificate, Demo cert 003")).toBeTruthy();
      await user.keyboard("{Escape}");
      await user.click(
        screen.getByRole("button", { name: new RegExp(`^${messages.profileEditor.sections.production}`) }),
      );
      expect(
        within(active(messages.profileEditor.sections.production)).getByText(
          locale === "en" ? "Demo submitted pump" : "Демо насос",
        ),
      ).toBeTruthy();
      await user.click(
        screen.getByRole("button", { name: new RegExp(`^${messages.profileEditor.sections.personnel}`) }),
      );
      // Файл — «Просмотреть» прототипа: панель просмотра в сеансе специалиста IMBC со ссылкой на закреплённую версию.
      await user.click(within(active(messages.profileEditor.sections.personnel)).getAllByRole("button", { name: messages.profileView.view })[0]!);
      const link = within(await screen.findByRole("dialog")).getByRole("link");
      expect(link.getAttribute("href")).toBe(`/api/v1/files/${uuid(830)}/content?version=2`);
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("button", { name: messages.profileEditor.edit })).toBeNull();
    },
  );
  it("atomic document save sends item outcomes and one section comment, not per-item comments", async () => {
    const fixture = reviewFixture(),
      payloads: ReviewSectionDecisionInput[] = [];
    stubReview(
      "expert",
      {
        [`POST ${REVIEW_API}/section-decision`]: (_url, init) => {
          const body = JSON.parse(String(init?.body)) as ReviewSectionDecisionInput;
          payloads.push(body);
          const section = fixture.workbench.sections.find((section) => section.revisionId === body.sectionRevisionId)!;
          section.decision = {
            id: uuid(1600),
            outcome: body.outcome,
            comment: body.comment,
            decidedAt: REVIEW_NEW_TIME,
          };
          return Response.json({
            assignmentId: REVIEW_ID,
            sectionRevisionId: section.revisionId,
            decisions: [
              {
                ...section.decision,
                assignmentId: REVIEW_ID,
                expertId: fixture.workbench.assignment.expertId,
                subject: { kind: "section", sectionRevisionId: section.revisionId },
              },
            ],
          });
        },
      },
      fixture,
    );
    const { user } = mount();
    await screen.findAllByText("Demo city, Demo submitted factory address");
    await user.click(screen.getByRole("button", { name: /^Documents ·/ }));
    const panel = within(active(en.profileEditor.sections.documents));
    // DES-16: the decision belongs to the document being reviewed, including when its file is optional.
    const row = panel.getByText("Demo original document label", { selector: "b" }).closest<HTMLElement>("[data-profile-item]")!;
    expect(row).toBeTruthy();
    await choose(user, within(row), /Demo original document label/, en.reviewWorkflow.outcome.rejected);
    await saveNote(user,within(await screen.findByRole("dialog")),"Demo one section explanation");
    await waitFor(() => expect(payloads).toHaveLength(1));
    expect(payloads[0]).toMatchObject({
      expectedDecisionId: null,
      outcome: "rejected",
      comment: "Demo one section explanation",
    });
    expect(payloads[0]!.items).toEqual([
      {
        subject: fixture.workbench.sections.find((section) => section.kind === "documents")!.items[0]!.subject,
        outcome: "rejected",
      },
    ]);
    await expandRemark(user, panel);
    expect(panel.getAllByText("Demo one section explanation")).toHaveLength(1);
  });
  it("ISO absence is readable without a fictitious certificate item; incomplete optional production can be verified", async () => {
    const fixture = reviewFixture(),
      bodies: ReviewSectionDecisionInput[] = [];
    stubReview(
      "expert",
      {
        [`POST ${REVIEW_API}/section-decision`]: (_url, init) => {
          const body = JSON.parse(String(init?.body));
          bodies.push(body);
          return Response.json({
            assignmentId: REVIEW_ID,
            sectionRevisionId: body.sectionRevisionId,
            decisions: [
              {
                id: uuid(1600),
                assignmentId: REVIEW_ID,
                expertId: fixture.workbench.assignment.expertId,
                subject: { kind: "section", sectionRevisionId: body.sectionRevisionId },
                outcome: body.outcome,
                comment: body.comment,
                decidedAt: REVIEW_NEW_TIME,
              },
            ],
          });
        },
      },
      fixture,
    );
    const { user } = mount();
    await screen.findAllByText("Demo city, Demo submitted factory address");
    await user.click(screen.getByRole("button", { name: /^Certificates ·/ }));
    const certificates = within(active(en.profileEditor.sections.certificates));
    expect((certificates.getByRole("checkbox", { name: en.profileView.declareAbsence }) as HTMLInputElement).checked).toBe(true);
    expect(certificates.getAllByRole("button", { name: /(?:File|Certificate) decision/, expanded: false })).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: /^Production ·/ }));
    const production = within(active(en.profileEditor.sections.production));
    await user.click(production.getByRole("button",{name:en.smeReview.accept}));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]!.items).toEqual([]);
  });
  it("rejected section needs its comment and does not send an invalid request", async () => {
    const api = stubReview(),
      { user } = mount();
    await screen.findAllByText("Demo city, Demo submitted factory address");
    const panel = within(active(en.profileEditor.sections.main_information));
    const drawer=await noteDialog(user,panel);
    await user.click(drawer.getByRole("button",{name:en.smeReview.save}));
    await drawer.findByText(en.smeReview.required);
    expect(api.mock.calls.some(([url]) => String(url).endsWith("/section-decision"))).toBe(false);
  });
  it("stale CAS preserves comment/outcome and explicitly reloads the exact decision token", async () => {
    const fixture = reviewFixture(),
      bodies: ReviewSectionDecisionInput[] = [],
      stale = problem(409, "review_section_changed") as (url: URL) => Response;
    let changed = false;
    stubReview(
      "expert",
      {
        [`GET ${REVIEW_API}`]: () => {
          if (changed)
            fixture.workbench.sections.find((section) => section.kind === "main_information")!.decision = {
              id: uuid(1610),
              outcome: "rejected",
              comment: "Demo other tab",
              decidedAt: REVIEW_NEW_TIME,
            };
          return Response.json(fixture.workbench);
        },
        [`POST ${REVIEW_API}/section-decision`]: (url, init) => {
          const body = JSON.parse(String(init?.body));
          bodies.push(body);
          if (!changed) {
            changed = true;
            return stale(url);
          }
          return Response.json({
            assignmentId: REVIEW_ID,
            sectionRevisionId: body.sectionRevisionId,
            decisions: [
              {
                id: uuid(1611),
                assignmentId: REVIEW_ID,
                expertId: fixture.workbench.assignment.expertId,
                subject: { kind: "section", sectionRevisionId: body.sectionRevisionId },
                outcome: body.outcome,
                comment: body.comment,
                decidedAt: REVIEW_NEW_TIME,
              },
            ],
          });
        },
      },
      fixture,
    );
    const { user } = mount();
    await screen.findAllByText("Demo city, Demo submitted factory address");
    const panel = within(active(en.profileEditor.sections.main_information));
    await saveNote(user,await noteDialog(user,panel),"Demo preserved intent");
    await panel.findByText(en.reviewWorkflow.errors.changed);
    expect(panel.queryByRole("button", { name: en.smeReview.save })).toBeNull();
    await user.click(panel.getByRole("button", { name: en.reviewWorkflow.reload }));
    await panel.findByText(en.reviewWorkflow.rebased);
    await expandRemark(user, panel);
    expect(panel.getByText("Demo preserved intent")).toBeTruthy();
    await user.click(panel.getByRole("button",{name:en.smeReview.save}));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toMatchObject({
      expectedDecisionId: uuid(1610),
      outcome: "rejected",
      comment: "Demo preserved intent",
    });
  });
  it("unpassed captured files have neither download nor verification choices", async () => {
    const fixture = reviewFixture(),
      doc = fixture.sections.documents;
    if (doc.kind !== "documents") throw new Error();
    doc.data.documents[0]!.file = { ...doc.data.documents[0]!.file!, contentAvailable: false, canDownload: false };
    stubReview("expert", {}, fixture);
    const { user } = mount();
    await screen.findAllByText("Demo city, Demo submitted factory address");
    await user.click(screen.getByRole("button", { name: /^Documents ·/ }));
    const panel = within(active(en.profileEditor.sections.documents));
    expect(panel.queryByRole("link")).toBeNull();
    expect(panel.getByRole("button",{name:en.smeReview.accept})).toHaveProperty("disabled",true);
  });
  it("unchanged retained sections are read-only while changed sections remain editable", async () => {
    const fixture = reviewFixture();
    fixture.workbench.hasPendingChanges = true;
    fixture.workbench.profileStatus = "verified";
    const section = fixture.workbench.sections.find((section) => section.kind === "main_information")!;
    section.reviewRequired = false;
    section.retainedDecisionId = uuid(1620);
    section.decision = {
      id: uuid(1620),
      outcome: "verified",
      comment: "Demo previous acceptance",
      decidedAt: REVIEW_NEW_TIME,
    };
    stubReview("expert", {}, fixture);
    const { user } = mount();
    await screen.findByText(en.reviewWorkflow.pendingChanges);
    await user.click(screen.getByRole("button", { name: en.smeReview.unchanged }));
    await user.click(screen.getByRole("button", { name: /^Main information ·/ }));
    const panel = within(active(en.profileEditor.sections.main_information));
    expect(panel.getByText(en.reviewWorkflow.outcome.verified)).toBeTruthy();
    expect(panel.queryByRole("textbox")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Production ·/ }));
    expect(
      within(active(en.profileEditor.sections.production)).getByRole("button", {
        name: en.smeReview.addRemark,
      }),
    ).toBeTruthy();
  });
  it.each(["en", "ru", "kk"] as const)(
    "%s shows unchanged retained rejection and original item decision/comment without editing",
    async (locale) => {
      const fixture = reviewFixture(),
        messages = { en, ru, kk }[locale];
      const section = fixture.workbench.sections.find((section) => section.kind === "documents")!;
      section.reviewRequired = false;
      section.retainedDecisionId = uuid(1960);
      section.decision = {
        id: uuid(1960),
        outcome: "rejected",
        comment: "Demo original unchanged rejection",
        decidedAt: REVIEW_TIME,
      };
      section.items[0]!.decision = {
        id: uuid(1961),
        outcome: "rejected",
        comment: section.decision.comment,
        decidedAt: REVIEW_TIME,
      };
      Object.assign(fixture.sections.documents, {
        reviewRequired: false,
        retainedDecisionId: section.retainedDecisionId,
        decision: section.decision,
        items: section.items,
      });
      const api = stubReview("expert", {}, fixture),
        { user } = mount(locale);
      await screen.findAllByText("Demo city, Demo submitted factory address");
      await user.click(
        screen.getByRole("button", { name: new RegExp(`^${messages.profileEditor.sections.documents}`) }),
      );
      const panel = within(active(messages.profileEditor.sections.documents)),
        decision = within(panel.getByRole("region", { name: messages.reviewWorkflow.sectionDecision }));
      expect(decision.getByText(messages.reviewWorkflow.outcome.rejected)).toBeTruthy();
      expect(panel.getAllByText(messages.reviewWorkflow.outcome.rejected)).toHaveLength(2);
      await expandRemark(user, decision, messages.smeReview.whole);
      expect(decision.getByText("Demo original unchanged rejection")).toBeTruthy();
      expect(decision.getByText(/Demo original document label/)).toBeTruthy();
      expect(decision.queryByText(messages.reviewWorkflow.outcome.verified)).toBeNull();
      expect(decision.queryByRole("textbox")).toBeNull();
      expect(decision.queryByRole("button", { name: new RegExp(messages.reviewWorkflow.itemDecision.document) })).toBeNull();
      expect(decision.queryByRole("button", { name: messages.reviewWorkflow.saveDecision })).toBeNull();
      await user.click(panel.getAllByRole("button", { name: messages.profileView.view })[0]!);
      expect(within(await screen.findByRole("dialog")).getByRole("link").getAttribute("href")).toBe(`/api/v1/files/${uuid(832)}/content?version=2`);
      expect(
        api.mock.calls.some(([url, init]) => String(url).endsWith("/section-decision") || init?.method === "PUT"),
      ).toBe(false);
    },
  );
  it("finishes a partial retained rejection using its existing section choice, comment and exact old CAS", async () => {
    const fixture = reviewFixture(),
      payloads: ReviewSectionDecisionInput[] = [];
    const section = fixture.workbench.sections.find((section) => section.kind === "documents")!;
    section.retainedDecisionId = uuid(1980);
    section.decision = {
      id: uuid(1980),
      outcome: "rejected",
      comment: "Demo retained section needs a document decision",
      decidedAt: REVIEW_TIME,
    };
    Object.assign(fixture.sections.documents, {
      retainedDecisionId: section.retainedDecisionId,
      decision: section.decision,
    });
    stubReview(
      "expert",
      {
        [`POST ${REVIEW_API}/section-decision`]: (_url, init) => {
          const body = JSON.parse(String(init?.body)) as ReviewSectionDecisionInput;
          payloads.push(body);
          section.decision = {
            id: uuid(1981),
            outcome: body.outcome,
            comment: body.comment,
            decidedAt: REVIEW_NEW_TIME,
          };
          section.items[0]!.decision = { ...section.decision, id: uuid(1982) };
          Object.assign(fixture.sections.documents, { decision: section.decision, items: section.items });
          return Response.json({
            assignmentId: REVIEW_ID,
            sectionRevisionId: section.revisionId,
            decisions: [
              {
                ...section.items[0]!.decision,
                assignmentId: REVIEW_ID,
                expertId: fixture.workbench.assignment.expertId,
                subject: section.items[0]!.subject,
              },
              {
                ...section.decision,
                assignmentId: REVIEW_ID,
                expertId: fixture.workbench.assignment.expertId,
                subject: { kind: "section", sectionRevisionId: section.revisionId },
              },
            ],
          });
        },
      },
      fixture,
    );
    const { user } = mount();
    await screen.findAllByText("Demo city, Demo submitted factory address");
    await user.click(screen.getByRole("button", { name: /^Documents ·/ }));
    const panel = within(active(en.profileEditor.sections.documents));
    expect(panel.getByText(en.reviewWorkflow.outcome.rejected)).toBeTruthy();
    await expandRemark(user, panel);
    expect(panel.getByText("Demo retained section needs a document decision", { selector: "p" })).toBeTruthy();
    expect(panel.getByText("Demo retained section needs a document decision")).toBeTruthy();
    expect(panel.getByRole("button", { name: /Demo original document label/, expanded: false }).textContent).toContain(
      en.reviewWorkflow.chooseDecision,
    );
    expect(screen.getByRole("button", { name: SUBMIT }).hasAttribute("disabled")).toBe(true);
    await choose(user, panel, /Demo original document label/, en.reviewWorkflow.outcome.rejected);
    await waitFor(() => expect(payloads).toHaveLength(1));
    expect(payloads[0]).toEqual({
      sectionRevisionId: section.revisionId,
      expectedDecisionId: uuid(1980),
      outcome: "rejected",
      comment: "Demo retained section needs a document decision",
      items: [{ subject: section.items[0]!.subject, outcome: "rejected" }],
    });
    expect(panel.queryByRole("button",{name:en.reviewWorkflow.saveDecision})).toBeNull();
    expect(panel.queryByText(en.reviewWorkflow.errors.validation)).toBeNull();
  });
  it("uses the partial source's own final CAS and retains its completed new decision after another Unlock", async () => {
    const fixture = reviewFixture(),
      payloads: ReviewSectionDecisionInput[] = [],
      ownId = uuid(1991),
      completedId = uuid(1992);
    const section = fixture.workbench.sections.find((section) => section.kind === "documents")!;
    // An individual-Core source has its own section decision while its captured document is still undecided.
    section.retainedDecisionId = ownId;
    section.decision = {
      id: ownId,
      outcome: "rejected",
      comment: "Demo final OWN source comment",
      decidedAt: REVIEW_NEW_TIME,
    };
    Object.assign(fixture.sections.documents, { retainedDecisionId: ownId, decision: section.decision });
    stubReview(
      "expert",
      {
        [`POST ${REVIEW_API}/section-decision`]: (_url, init) => {
          const body = JSON.parse(String(init?.body)) as ReviewSectionDecisionInput;
          payloads.push(body);
          section.decision = {
            id: completedId,
            outcome: body.outcome,
            comment: body.comment,
            decidedAt: REVIEW_NEW_TIME,
          };
          section.items[0]!.decision = { ...section.decision, id: uuid(1993) };
          Object.assign(fixture.sections.documents, { decision: section.decision, items: section.items });
          return Response.json({
            assignmentId: REVIEW_ID,
            sectionRevisionId: section.revisionId,
            decisions: [
              {
                ...section.items[0]!.decision,
                assignmentId: REVIEW_ID,
                expertId: fixture.workbench.assignment.expertId,
                subject: section.items[0]!.subject,
              },
              {
                ...section.decision,
                assignmentId: REVIEW_ID,
                expertId: fixture.workbench.assignment.expertId,
                subject: { kind: "section", sectionRevisionId: section.revisionId },
              },
            ],
          });
        },
      },
      fixture,
    );
    const { user } = mount();
    await screen.findAllByText("Demo city, Demo submitted factory address");
    await user.click(screen.getByRole("button", { name: /^Documents ·/ }));
    const panel = within(active(en.profileEditor.sections.documents));
    await expandRemark(user, panel);
    expect(panel.getByText("Demo final OWN source comment", { selector: "p" })).toBeTruthy();
    expect(panel.getByText(en.reviewWorkflow.outcome.rejected)).toBeTruthy();
    await saveNote(user,await noteDialog(user,panel,true),"Demo completed OWN batch comment");
    expect(payloads).toHaveLength(0); // an undecided required file keeps the note local
    await choose(user,panel,/Demo original document label/,en.reviewWorkflow.outcome.rejected);
    await waitFor(() => expect(payloads).toHaveLength(1));
    expect(payloads[0]).toMatchObject({
      expectedDecisionId: ownId,
      outcome: "rejected",
      comment: "Demo completed OWN batch comment",
      items: [{ subject: section.items[0]!.subject, outcome: "rejected" }],
    });
    await expandRemark(user, panel);
    await panel.findByText("Demo completed OWN batch comment", { selector: "p" });
    expect(panel.queryByRole("button",{name:en.reviewWorkflow.saveDecision})).toBeNull();
    cleanup();

    const next = structuredClone(fixture),
      nextId = uuid(1994),
      nextApi = `/api/v1/reviews/assignments/${nextId}`,
      nextUrl = `/reviews/assignments/${nextId}`;
    next.workbench.assignment.id = nextId;
    next.workbench.canSubmitResult = true;
    next.workbench.sections.forEach((entry, index) => {
      if (entry.kind !== "documents") {
        entry.decision = { id: uuid(2000 + index), outcome: "verified", comment: null, decidedAt: REVIEW_TIME };
        entry.items.forEach((item) => {
          item.decision = entry.decision;
        });
      }
      entry.reviewRequired = false;
      entry.retainedDecisionId = entry.decision!.id;
      Object.assign(next.sections[entry.kind], {
        decision: entry.decision,
        items: entry.items,
        reviewRequired: false,
        retainedDecisionId: entry.retainedDecisionId,
      });
    });
    const nextFetch = stubReview(
      "expert",
      {
        [`GET ${nextApi}`]: { body: next.workbench },
        [`POST ${nextApi}/open`]: { body: next.workbench },
        ...Object.fromEntries(
          next.workbench.sections.map((entry) => [
            `GET ${nextApi}/sections/${entry.kind}`,
            { body: next.sections[entry.kind] },
          ]),
        ),
      },
      next,
    );
    const { user: nextUser } = renderRoute(nextUrl, {
      locale: "en",
      routes: [
        { path: nextUrl, element: <ReviewWorkbenchPage assignmentId={nextId} /> },
        { path: "/reviews", element: <h1>Demo queue</h1> },
      ],
    });
    await screen.findAllByText("Demo city, Demo submitted factory address");
    await nextUser.click(screen.getByRole("button", { name: /^Documents ·/ }));
    const retained = within(
      within(active(en.profileEditor.sections.documents)).getByRole("region", {
        name: en.reviewWorkflow.sectionDecision,
      }),
    );
    await expandRemark(nextUser, retained);
    expect(retained.getByText("Demo completed OWN batch comment")).toBeTruthy();
    expect(retained.queryByText("Demo final OWN source comment")).toBeNull();
    expect(retained.getByText(en.reviewWorkflow.outcome.rejected)).toBeTruthy();
    expect(retained.queryByRole("button", { name: /(?:Document|File) decision/ })).toBeNull();
    expect(retained.queryByRole("button", { name: en.reviewWorkflow.saveDecision })).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: SUBMIT }).hasAttribute("disabled")).toBe(false),
    );
    expect(nextFetch.mock.calls.filter(([, init]) => init?.method === "POST").map(([url]) => String(url))).toEqual([
      `${nextApi}/open`,
    ]);
  });
  it("kept rejection counts as an existing decision and submits Returned without new section clicks", async () => {
    const fixture = reviewFixture();
    fixture.workbench.canSubmitResult = true;
    fixture.workbench.sections.forEach((section, index) => {
      section.decision = {
        id: uuid(1970 + index),
        outcome: section.kind === "documents" ? "rejected" : "verified",
        comment: section.kind === "documents" ? "Demo unchanged rejection after Unlock" : null,
        decidedAt: REVIEW_TIME,
      };
      section.items.forEach((item) => {
        item.decision = section.decision;
      });
      if (section.kind === "documents") {
        section.reviewRequired = false;
        section.retainedDecisionId = section.decision.id;
      }
      Object.assign(fixture.sections[section.kind], {
        decision: section.decision,
        items: section.items,
        reviewRequired: section.reviewRequired,
        retainedDecisionId: section.retainedDecisionId,
      });
    });
    const api = stubReview(
      "expert",
      {
        [`POST ${REVIEW_API}/submit-result`]: {
          body: {
            profileId: REVIEW_PROFILE,
            assignmentId: REVIEW_ID,
            profileStatus: "returned",
            closedAt: REVIEW_NEW_TIME,
            publishKinds: [],
            retainKinds: [],
          },
        },
      },
      fixture,
    );
    const { user } = mount();
    await screen.findAllByText("Demo city, Demo submitted factory address");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: SUBMIT }).hasAttribute("disabled")).toBe(false),
    );
    await user.click(screen.getByRole("button", { name: SUBMIT }));
    // Сохранённое отклонение вернёт анкету: окно «Замечания для производителя» с замечанием раздела.
    const returning = within(await screen.findByRole("dialog", { name: en.smeReview.returnTitle }));
    expect(returning.getByText("Demo unchanged rejection after Unlock")).toBeTruthy();
    await user.click(returning.getByRole("button", { name: en.smeReview.send }));
    // Прототип: окно закрывается, эксперт возвращается к задачам, тост «Замечания отправлены производителю».
    await screen.findByRole("heading", { name: "Demo queue" });
    await waitFor(() => expect(toastMessages()).toContain(en.smeReview.revised));
    const writes = api.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(writes.map(([url]) => String(url))).toEqual([`${REVIEW_API}/open`, `${REVIEW_API}/submit-result`]);
    expect(
      api.mock.calls.some(([url]) => String(url).includes("/notifications") || String(url).includes("/mail")),
    ).toBe(false);
  });
  it("result requires saved server decisions and clean drafts and submits once with server publication outcome", async () => {
    const fixture = reviewFixture();
    fixture.workbench.canSubmitResult = true;
    fixture.workbench.sections.forEach((section, index) => {
      section.decision = { id: uuid(1700 + index), outcome: "verified", comment: null, decidedAt: REVIEW_NEW_TIME };
      section.items.forEach((item) => {
        item.decision = section.decision;
      });
    });
    const api = stubReview(
      "expert",
      {
        [`POST ${REVIEW_API}/submit-result`]: {
          body: {
            profileId: REVIEW_PROFILE,
            assignmentId: REVIEW_ID,
            profileStatus: "verified",
            closedAt: REVIEW_NEW_TIME,
            publishKinds: ["products"],
            retainKinds: ["main_information"],
          },
        },
      },
      fixture,
    );
    const { user } = mount();
    await screen.findAllByText("Demo city, Demo submitted factory address");
    const panel = within(active(en.profileEditor.sections.main_information));
    const resultAction=screen.getByRole("button",{name:SUBMIT});
    const drawer=await noteDialog(user,panel);
    const text=drawer.getByRole("textbox");
    await user.type(text,"Demo unsaved");
    expect(resultAction).toHaveProperty("disabled",true);
    await user.clear(text);
    await user.click(drawer.getByRole("button",{name:en.profileEditor.cancel}));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: SUBMIT }).hasAttribute("disabled")).toBe(false),
    );
    await user.click(screen.getByRole("button", { name: SUBMIT }));
    // Решение владельца 30.11.2026: панель «Одобрить и опубликовать» с выбором Tier (по умолчанию Tier 1).
    const decision = within(await screen.findByRole("dialog", { name: en.smeReview.publish }));
    expect(decision.getByRole("radio", { name: en.portal.catalogue.tier.tier_1 })).toHaveProperty("checked", true);
    await user.click(decision.getByRole("radio", { name: en.portal.catalogue.tier.tier_3 }));
    await user.click(decision.getByRole("button", { name: en.smeReview.publish }));
    await screen.findByRole("heading", { name: "Demo queue" });
    await waitFor(() => expect(toastMessages()).toContain(en.smeReview.approved));
    const sent = api.mock.calls.filter(([url]) => String(url).endsWith("/submit-result"));
    expect(sent).toHaveLength(1);
    expect(JSON.parse(String(sent[0]![1]?.body))).toEqual({ tier: "tier_3" });
    expect(screen.queryByRole("button", { name: SUBMIT })).toBeNull();
  });
  it("REV-07/REV-08: the return and approve dialogs say what will happen, and the approve button is named by its text", async () => {
    const decided = (rejectKind: string | null, pending = false) => {
      const fixture = reviewFixture();
      fixture.workbench.canSubmitResult = true;
      fixture.workbench.hasPendingChanges = pending;
      fixture.workbench.sections.forEach((section, index) => {
        const rejected = section.kind === rejectKind;
        section.decision = {
          id: uuid(1700 + index),
          outcome: rejected ? "rejected" : "verified",
          comment: rejected ? "Demo correction" : null,
          decidedAt: REVIEW_NEW_TIME,
        };
        section.items.forEach((item) => {
          item.decision = { ...section.decision!, outcome: "verified", comment: null };
        });
      });
      return fixture;
    };
    const w = en.reviewWorkflow;
    stubReview("expert", {}, decided("contacts"));
    const first = mount();
    await screen.findAllByText("Demo city, Demo submitted factory address");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: `${en.smeReview.return} (1)` }).hasAttribute("disabled")).toBe(false),
    );
    await first.user.click(screen.getByRole("button", { name: `${en.smeReview.return} (1)` }));
    // js/sme-profile-review.js `decision(false)`: «Замечания для производителя» — раздел и его замечание.
    let dialog = within(await screen.findByRole("dialog", { name: en.smeReview.returnTitle }));
    expect(dialog.getByRole("heading", { name: en.profileEditor.sections.contacts })).toBeTruthy();
    expect(dialog.getByText("Demo correction")).toBeTruthy();
    expect(dialog.getByRole("button", { name: en.smeReview.send })).toBeTruthy();
    cleanup();
    stubReview("expert", {}, decided(null, true));
    const second = mount();
    const approve = await screen.findByRole("button", { name: en.smeReview.approve });
    expect(approve.getAttribute("aria-label")).toBeNull();
    await waitFor(() => expect(approve.hasAttribute("disabled")).toBe(false));
    await second.user.click(approve);
    dialog = within(await screen.findByRole("dialog", { name: en.smeReview.approve }));
    expect(dialog.getByText(en.smeReview.approvePrompt)).toBeTruthy();
    expect(dialog.getByRole("button", { name: en.smeReview.approve })).toBeTruthy();
    expect(dialog.queryByText(w.submitResult)).toBeNull();
  });
  it("REV-08: approving pending changes returns to the tasks with the prototype toast", async () => {
    const fixture = reviewFixture();
    fixture.workbench.canSubmitResult = true;
    fixture.workbench.hasPendingChanges = true;
    fixture.workbench.profileStatus = "verified";
    fixture.workbench.sections.forEach((section, index) => {
      section.decision = { id: uuid(1700 + index), outcome: "verified", comment: null, decidedAt: REVIEW_NEW_TIME };
      section.items.forEach((item) => {
        item.decision = section.decision;
      });
    });
    stubReview(
      "expert",
      {
        [`POST ${REVIEW_API}/submit-result`]: {
          body: {
            profileId: REVIEW_PROFILE,
            assignmentId: REVIEW_ID,
            profileStatus: "verified",
            closedAt: REVIEW_NEW_TIME,
            publishKinds: ["main_information"],
            retainKinds: [],
          },
        },
      },
      fixture,
    );
    const { user } = mount();
    const header = await waitFor(() => {
      const node = document.querySelector<HTMLElement>(".review-meta");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(within(header).getByText(en.reviewWorkflow.pendingChanges)).toBeTruthy();
    const approve = await screen.findByRole("button", { name: en.smeReview.approve });
    await waitFor(() => expect(approve.hasAttribute("disabled")).toBe(false));
    await user.click(approve);
    await user.click(
      await within(await screen.findByRole("dialog", { name: en.smeReview.approve })).findByRole("button", { name: en.smeReview.approve }),
    );
    await screen.findByRole("heading", { name: "Demo queue" });
    await waitFor(() => expect(toastMessages()).toContain(en.smeReview.approved));
    expect(document.querySelector(".review-meta")).toBeNull();
  });
  const publishVerified = async (locale: "en" | "ru", visibility: Record<string, unknown>) => {
    dismissAllToasts();
    const fixture = reviewFixture();
    fixture.workbench.canSubmitResult = true;
    fixture.workbench.sections.forEach((section, index) => {
      section.decision = { id: uuid(1700 + index), outcome: "verified", comment: null, decidedAt: REVIEW_NEW_TIME };
      section.items.forEach((item) => {
        item.decision = section.decision;
      });
    });
    stubReview(
      "expert",
      {
        [`POST ${REVIEW_API}/submit-result`]: {
          body: {
            profileId: REVIEW_PROFILE,
            assignmentId: REVIEW_ID,
            profileStatus: "verified",
            closedAt: REVIEW_NEW_TIME,
            publishKinds: [],
            retainKinds: [],
          },
        },
        [`GET /api/v1/profiles/${REVIEW_PROFILE}/due-diligence/visibility`]: {
          body: { profileId: REVIEW_PROFILE, ...visibility },
        },
      },
      fixture,
    );
    const messages = locale === "ru" ? ru : en;
    const { user } = mount(locale);
    const publish = await screen.findByRole("button", { name: messages.smeReview.publish });
    await waitFor(() => expect(publish.hasAttribute("disabled")).toBe(false));
    await user.click(publish);
    await user.click(
      await within(await screen.findByRole("dialog")).findByRole("button", { name: messages.smeReview.publish }),
    );
    await screen.findByRole("heading", { name: "Demo queue" });
    return waitFor(() => {
      const item = getToasts().find((value) => value.message.startsWith(messages.smeReview.approved));
      expect(item).toBeTruthy();
      return item!;
    });
  };
  it("IMBC-11/REV-07: the result toast says operators do not see the verified profile, why, and leads to setting the result", async () => {
    const item = await publishVerified("ru", { visibleToOperators: false, hiddenReason: "diligence_red", diligenceResult: "red" });
    expect(item.message).toBe(
      `${ru.smeReview.approved}. ${ru.catalogVisibility.hidden} ${ru.catalogVisibility.reason.diligence_red}`,
    );
    expect(item.type).toBe("warning");
    expect(item.important).toBe(true);
    expect(item.openLabel).toBe(ru.catalogVisibility.setResult);
    item.open!();
    await screen.findByRole("heading", { name: "Demo diligence" });
  });
  it("IMBC-11/REV-07: the result toast confirms operators see the verified profile, with no action", async () => {
    const item = await publishVerified("en", { visibleToOperators: true, hiddenReason: null, diligenceResult: "green" });
    expect(item.message).toBe(`${en.smeReview.approved}. ${en.catalogVisibility.visible}`);
    expect(item.type).toBe("success");
    expect(item.open).toBeUndefined();
  });
  it("subject keys use exact row/version identity rather than a stable identity or display name", () => {
    expect(reviewSubjectKey({ kind: "document", documentId: uuid(1) })).not.toBe(
      reviewSubjectKey({ kind: "document", documentId: uuid(2) }),
    );
  });
  it("failed opening does not read submitted sections and retries only explicitly", async () => {
    let fail = true;
    const busy = problem(409, "assignment_changed") as (url: URL) => Response,
      fixture = reviewFixture();
    const api = stubReview(
      "expert",
      { [`POST ${REVIEW_API}/open`]: (url) => (fail ? busy(url) : Response.json(fixture.workbench)) },
      fixture,
    );
    const { user } = mount();
    await screen.findByText(en.reviewWorkflow.errors.changed);
    expect(api.mock.calls.filter(([url]) => String(url).includes("/sections/"))).toHaveLength(0);
    fail = false;
    await user.click(screen.getByRole("button", { name: en.common.retry }));
    await screen.findAllByText("Demo city, Demo submitted factory address");
    expect(api.mock.calls.filter(([url]) => String(url).endsWith("/open"))).toHaveLength(2);
  });
  it("dirty navigation offers Stay and keeps the section comment", async () => {
    stubReview();
    const { user } = mount();
    await screen.findAllByText("Demo city, Demo submitted factory address");
    const panel = within(active(en.profileEditor.sections.main_information));
    const drawer=await noteDialog(user,panel);
    await user.type(drawer.getByRole("textbox"),"Demo retained navigation draft");
    await user.click(drawer.getByRole("button",{name:en.profileEditor.cancel}));
    const confirm=within(await screen.findByRole("alertdialog"));
    await user.click(confirm.getByRole("button",{name:en.portal.ui.keepEditing}));
    expect(drawer.getByRole("textbox")).toHaveProperty("value","Demo retained navigation draft");
    expect(screen.queryByRole("heading", { name: "Demo queue" })).toBeNull();
  });
  it("a missing captured photo never falls back to another version or enables verification", async () => {
    const fixture = reviewFixture(),
      production = fixture.sections.production;
    if (production.kind !== "production") throw new Error();
    production.data.editable.equipment[0]!.photoId = uuid(1800);
    production.data.equipmentPhotos[0] = null;
    stubReview("expert", {}, fixture);
    const { user } = mount();
    await screen.findAllByText("Demo city, Demo submitted factory address");
    await user.click(screen.getByRole("button", { name: /^Production ·/ }));
    const panel = within(active(en.profileEditor.sections.production));
    expect(panel.queryByRole("link")).toBeNull();
    expect(panel.getByRole("button",{name:en.smeReview.accept})).toHaveProperty("disabled",true);
  });
  it.each([
    { status: 403, code: "forbidden" },
    { status: 409, code: "assignment_changed" },
  ])(
    "terminal $code blocks every section/result until explicit authority reload and preserves the draft",
    async ({ status, code }) => {
      const fixture = reviewFixture();
      let denied = false;
      const refusal = problem(status, code) as (url: URL) => Response;
      const api = stubReview(
        "expert",
        {
          [`POST ${REVIEW_API}/section-decision`]: (url) => {
            denied = true;
            return refusal(url);
          },
          [`GET ${REVIEW_API}`]: (url) => (denied ? refusal(url) : Response.json(fixture.workbench)),
        },
        fixture,
      );
      const { user } = mount();
      await screen.findAllByText("Demo city, Demo submitted factory address");
      const panel = within(active(en.profileEditor.sections.main_information));
      await saveNote(user,await noteDialog(user,panel),"Retain intent after terminal scope change");
      await panel.findByText(
        code === "forbidden" ? en.reviewWorkflow.errors.forbidden : en.reviewWorkflow.errors.changed,
      );
      await expandRemark(user, panel);
      expect(panel.getByText("Retain intent after terminal scope change")).toBeTruthy();
      expect(panel.queryByRole("button",{name:en.smeReview.editRemark})).toBeNull();
      expect(panel.queryByRole("button", { name: en.smeReview.save })).toBeNull();
      expect(panel.getByRole("button", { name: en.reviewWorkflow.reload })).toBeTruthy();
      expect(screen.getByRole("button", { name: SUBMIT }).hasAttribute("disabled")).toBe(true);
      expect(screen.getByRole("button",{name:/^Production ·/})).toHaveProperty("disabled",true);
      await user.click(panel.getByRole("button", { name: en.reviewWorkflow.reload }));
      await waitFor(() => expect(screen.queryByText("Demo city, Demo submitted factory address")).toBeNull());
      expect(screen.queryByRole("button",{name:en.smeReview.editRemark})).toBeNull();
      expect(
        within(screen.getByRole("region", { name: en.reviewWorkflow.reload })).getByRole("button", {
          name: en.reviewWorkflow.reload,
        }),
      ).toBeTruthy();
      expect(api.mock.calls.filter(([url]) => String(url).endsWith("/section-decision"))).toHaveLength(1);
      expect(api.mock.calls.some(([url]) => String(url).endsWith("/submit-result"))).toBe(false);
    },
  );
  it("fresh authority proof can re-enable actions while keeping the exact dirty section intent", async () => {
    const fixture = reviewFixture();
    let changed = false;
    const api = stubReview(
      "expert",
      {
        [`POST ${REVIEW_API}/section-decision`]: problem(403, "forbidden"),
        [`GET ${REVIEW_API}`]: () => {
          if (changed)
            fixture.workbench.sections[0]!.decision = {
              id: uuid(1900),
              outcome: "rejected",
              comment: "Demo current saved decision",
              decidedAt: REVIEW_NEW_TIME,
            };
          return Response.json(fixture.workbench);
        },
      },
      fixture,
    );
    const { user } = mount();
    await screen.findAllByText("Demo city, Demo submitted factory address");
    const panel = within(active(en.profileEditor.sections.main_information));
    await saveNote(user,await noteDialog(user,panel),"Demo retained authorized intent");
    await panel.findByText(en.reviewWorkflow.errors.forbidden);
    changed = true;
    await user.click(panel.getByRole("button", { name: en.reviewWorkflow.reload }));
    await panel.findByText(en.reviewWorkflow.rebased);
    await expandRemark(user, panel);
    expect(panel.getByText("Demo retained authorized intent")).toBeTruthy();
    expect(panel.getByRole("button", { name: en.smeReview.save })).toHaveProperty("disabled",false);
    expect(screen.getByRole("button",{name:/^Production ·/})).toHaveProperty("disabled",true);
    expect(api.mock.calls.filter(([url]) => String(url).endsWith("/section-decision"))).toHaveLength(1);
  });
  it("final-result authority refusal closes confirmation and blocks every assignment mutation", async () => {
    const fixture = reviewFixture();
    fixture.workbench.canSubmitResult = true;
    fixture.workbench.sections.forEach((section, index) => {
      section.decision = { id: uuid(1920 + index), outcome: "verified", comment: null, decidedAt: REVIEW_NEW_TIME };
      section.items.forEach((item) => {
        item.decision = section.decision;
      });
    });
    const api = stubReview("expert", { [`POST ${REVIEW_API}/submit-result`]: problem(403, "forbidden") }, fixture);
    const { user } = mount();
    await screen.findAllByText("Demo city, Demo submitted factory address");
    await user.click(screen.getByRole("button", { name: SUBMIT }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: en.smeReview.publish }),
    );
    const barrier = within(await screen.findByRole("region", { name: en.reviewWorkflow.reload }));
    await barrier.findByText(en.reviewWorkflow.errors.forbidden);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: SUBMIT }).hasAttribute("disabled")).toBe(true);
    expect(
      within(active(en.profileEditor.sections.main_information))
        .getByRole("button", { name: en.smeReview.addRemark })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.queryByRole("heading", { name: en.reviewWorkflow.resultSaved })).toBeNull();
    expect(api.mock.calls.filter(([url]) => String(url).endsWith("/submit-result"))).toHaveLength(1);
  });
  it("a fresh response for another assigned expert never restores authority", async () => {
    const fixture = reviewFixture();
    let denied = false;
    const api = stubReview(
      "expert",
      {
        [`POST ${REVIEW_API}/section-decision`]: (url) => {
          denied = true;
          return (problem(403, "forbidden") as (url: URL) => Response)(url);
        },
        [`GET ${REVIEW_API}`]: () =>
          Response.json(
            denied
              ? { ...fixture.workbench, assignment: { ...fixture.workbench.assignment, expertId: uuid(1950) } }
              : fixture.workbench,
          ),
      },
      fixture,
    );
    const { user } = mount();
    await screen.findAllByText("Demo city, Demo submitted factory address");
    const panel = within(active(en.profileEditor.sections.main_information));
    await saveNote(user,await noteDialog(user,panel),"Demo own intent");
    await panel.findByText(en.reviewWorkflow.errors.forbidden);
    await user.click(panel.getByRole("button", { name: en.reviewWorkflow.reload }));
    await waitFor(() => expect(screen.queryByText("Demo city, Demo submitted factory address")).toBeNull());
    expect(screen.getByRole("button", { name: SUBMIT }).hasAttribute("disabled")).toBe(true);
    expect(api.mock.calls.filter(([url]) => String(url).endsWith("/section-decision"))).toHaveLength(1);
  });
  it("lost save response keeps intent then resolves the exact server decision without duplicate acceptance", async () => {
    const fixture = reviewFixture();
    let first = true;
    const bodies: ReviewSectionDecisionInput[] = [];
    stubReview(
      "expert",
      {
        [`POST ${REVIEW_API}/section-decision`]: async (url, init) => {
          const body = JSON.parse(String(init?.body));
          bodies.push(body);
          if (first) {
            first = false;
            fixture.workbench.sections[0]!.decision = {
              id: uuid(1940),
              outcome: body.outcome,
              comment: body.comment,
              decidedAt: REVIEW_NEW_TIME,
            };
            throw new TypeError("synthetic lost response");
          }
          return (problem(409, "review_section_changed") as (url: URL) => Response)(url);
        },
      },
      fixture,
    );
    const { user } = mount();
    await screen.findAllByText("Demo city, Demo submitted factory address");
    const panel = within(active(en.profileEditor.sections.main_information));
    await saveNote(user,await noteDialog(user,panel),"Exact lost response intent");
    await panel.findByText(en.reviewWorkflow.errors.internal);
    await expandRemark(user, panel);
    expect(panel.getByText("Exact lost response intent")).toBeTruthy();
    await user.click(panel.getByRole("button",{name:en.portal.shell.retry}));
    await panel.findByText(en.reviewWorkflow.errors.changed);
    await user.click(panel.getByRole("button", { name: en.reviewWorkflow.reload }));
    await panel.findByText(en.reviewWorkflow.rebased);
    expect(bodies).toHaveLength(2);
    expect(panel.queryByRole("button", { name: en.smeReview.save })).toBeNull();
  });
});
