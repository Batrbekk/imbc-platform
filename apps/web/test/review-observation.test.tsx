// REV-02, REV-03: чужая или закрытая проверка анкеты — любому SME только на просмотр.
import { SECTION_KINDS } from "@imbc/contracts";
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ReviewPage } from "@/routes/app/review";
import { renderRoute } from "./support/render";
import { stubApi } from "./support/api";
import { REVIEW_API, REVIEW_ID, REVIEW_NAME, REVIEW_NEW_TIME, REVIEW_OTHER_EXPERT, REVIEW_TIME, reviewFixture, reviewMe } from "./support/review-workflow";
import en from "../messages/en.json";

const URL = `/reviews/assignments/${REVIEW_ID}?view=1`;
function mount(closedAt: string | null, role: "expert" | "director" = "expert") {
  const f = reviewFixture();
  const main = f.workbench.sections.find((s) => s.kind === "main_information")!;
  main.decision = { id: REVIEW_OTHER_EXPERT, outcome: "rejected", comment: "Synthetic remark of the assignee", decidedAt: REVIEW_TIME };
  const api = stubApi({
    "GET /api/auth/me": { body: reviewMe(role) },
    [`GET ${REVIEW_API}/view`]: {
      body: {
        ...f.workbench,
        canSubmitResult: false,
        assignment: { id: REVIEW_ID, expertId: REVIEW_OTHER_EXPERT, expertName: "Demo second SME", receivedAt: REVIEW_TIME, assignedAt: REVIEW_TIME, closedAt },
      },
    },
    ...Object.fromEntries(SECTION_KINDS.map((kind) => [`GET ${REVIEW_API}/view/sections/${kind}`, { body: { ...f.sections[kind], decision: kind === "main_information" ? main.decision : null } }])),
  });
  const view = renderRoute(URL, { locale: "en", routes: [{ path: "/reviews/assignments/:assignmentId", element: <ReviewPage /> }] });
  return { api, ...view };
}

describe("REV-02, REV-03: просмотр чужой или закрытой проверки", () => {
  it("показывает разделы и решения назначенного; кнопок решения, замечаний и результата нет; запросов на запись нет", async () => {
    const { api, user } = mount(null);
    expect(await screen.findByRole("heading", { level: 1, name: new RegExp(REVIEW_NAME) })).toBeTruthy();
    const page = document.querySelector('[data-screen="SME-REVIEW-VIEW"]') as HTMLElement;
    expect(within(page).getByText(en.smeReview.viewOnly)).toBeTruthy();
    const header = page.querySelector("header")!;
    expect(within(header).getAllByText(/Demo second SME/)).toHaveLength(1);
    expect(header.querySelector(".review-counters")).toBeNull();
    // P2-22: the header badge names the assigned employee with the role.
    expect(within(page).getByText(en.smeReview.ownerWithRole.replace("{name}", "Demo second SME"), { selector: ".badge" })).toBeTruthy();
    const remark = await within(page).findByRole("button", { name: en.smeReview.whole });
    expect(remark.getAttribute("aria-expanded")).toBe("false");
    await user.click(remark);
    expect(await within(page).findByText("Synthetic remark of the assignee")).toBeTruthy();
    for (const name of [en.smeReview.accept, en.smeReview.addRemark, en.smeReview.editRemark, en.smeReview.delete, en.smeReview.publish, en.smeReview.return, en.reviewWorkflow.saveDecision])
      expect(within(page).queryByRole("button", { name })).toBeNull();
    expect(api.mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
    expect(api.mock.calls.some(([path]) => String(path).endsWith("/open"))).toBe(false);
  });
  it("закрытая проверка: дата завершения вместо исполнителя в пояснении", async () => {
    mount(REVIEW_NEW_TIME);
    await screen.findByRole("heading", { level: 1, name: new RegExp(REVIEW_NAME) });
    expect(screen.getByText(en.smeReview.viewClosed)).toBeTruthy();
    expect(document.querySelector("[data-review-view-notice]")?.textContent).toContain(en.smeReview.viewOnlyClosedHint.split("{date}")[0]!);
  });
  it("P2-22: просмотр проверки правок показывает пары «Было / Стало» реально изменённых полей", async () => {
    const f = reviewFixture();
    f.workbench.hasPendingChanges = true;
    for (const row of f.workbench.sections) {
      row.reviewRequired = ["contacts", "main_information", "personnel"].includes(row.kind);
      if (!row.reviewRequired) row.retainedDecisionId = REVIEW_OTHER_EXPERT;
    }
    const contact = f.sections.contacts;
    if (contact.kind !== "contacts") throw Error();
    const old = structuredClone(contact.data);
    old.contacts[0]!.fullName = "Previously approved name";
    contact.data.contacts[0]!.fullName = "Newly submitted name";
    stubApi({
      "GET /api/auth/me": { body: reviewMe("expert") },
      [`GET ${REVIEW_API}/view`]: {
        body: {
          ...f.workbench,
          canSubmitResult: false,
          assignment: { id: REVIEW_ID, expertId: REVIEW_OTHER_EXPERT, expertName: "Demo second SME", receivedAt: REVIEW_TIME, assignedAt: REVIEW_TIME, closedAt: null },
        },
      },
      ...Object.fromEntries(
        SECTION_KINDS.map((kind) => [
          `GET ${REVIEW_API}/view/sections/${kind}`,
          {
            body:
              kind === "contacts"
                ? { ...contact, accepted: { revisionId: REVIEW_OTHER_EXPERT, data: old, selectedContactRoles: contact.selectedContactRoles } }
                : kind === "personnel"
                  ? { ...f.sections.personnel, accepted: { revisionId: REVIEW_OTHER_EXPERT, data: f.sections.personnel.data } }
                  : f.sections[kind],
          },
        ]),
      ),
    });
    const { user } = renderRoute(URL, { locale: "en", routes: [{ path: "/reviews/assignments/:assignmentId", element: <ReviewPage /> }] });
    await screen.findByRole("heading", { level: 1, name: new RegExp(REVIEW_NAME) });
    await user.click(await screen.findByRole("button", { name: /Contacts/ }));
    await screen.findByText("Previously approved name");
    const section = screen.getByText("Previously approved name").closest("section") as HTMLElement;
    expect(section.hidden).toBe(false);
    const cards = within(section).getAllByRole("article");
    // Only the changed field gets a card: one pair, before and after side by side.
    expect(cards).toHaveLength(1);
    expect(cards[0]!.querySelector(".review-value[data-version=before]")?.textContent).toBe(en.smeReview.before + "Previously approved name");
    expect(cards[0]!.querySelector(".review-value[data-version=after]")?.textContent).toBe(en.smeReview.after + "Newly submitted name");
    expect(within(section).getByText(en.smeReview.modified)).toBeTruthy();
    // The full submitted data stays one click away.
    expect(within(section).getByRole("button", { name: en.smeReview.allData }).getAttribute("aria-expanded")).toBe("false");
    for (const kind of ["main_information", "personnel"] as const) {
      const name = en.profileEditor.sections[kind];
      await user.click(screen.getByRole("button", { name: new RegExp(name) }));
      const pane = screen.getByRole("region", { name });
      expect(within(pane).queryByRole("button", { name: en.smeReview.allData })).toBeNull();
      const submitted = pane.querySelector<HTMLElement>(`[data-review-section-view="${kind}"]`)!;
      expect(within(submitted).getAllByRole("heading").length).toBeGreaterThan(0);
      expect(!!within(pane).queryByText(en.smeReview.noBaseline)).toBe(kind === "main_information");
    }
  });
  it("не SME (директор) — отказ без запросов к проверке", async () => {
    const { api } = mount(null, "director");
    await screen.findByRole("heading", { level: 1 });
    expect(api.mock.calls.some(([path]) => String(path).includes("/view"))).toBe(false);
  });
});
