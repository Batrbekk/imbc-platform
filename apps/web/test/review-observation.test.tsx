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
    const { api } = mount(null);
    expect(await screen.findByRole("heading", { level: 1, name: new RegExp(REVIEW_NAME) })).toBeTruthy();
    const page = document.querySelector('[data-screen="SME-REVIEW-VIEW"]') as HTMLElement;
    expect(within(page).getByText(en.smeReview.viewOnly)).toBeTruthy();
    expect(within(page).getByText(en.smeReview.viewOnlyHint.replace("{name}", "Demo second SME"))).toBeTruthy();
    // P2-22: the header badge names the assigned employee with the role.
    expect(within(page).getByText(en.smeReview.ownerWithRole.replace("{name}", "Demo second SME"), { selector: ".badge" })).toBeTruthy();
    expect(await within(page).findByText("Synthetic remark of the assignee")).toBeTruthy();
    for (const name of [en.smeReview.accept, en.smeReview.addRemark, en.smeReview.publish, en.smeReview.return, en.reviewWorkflow.saveDecision])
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
  it("не SME (директор) — отказ без запросов к проверке", async () => {
    const { api } = mount(null, "director");
    await screen.findByRole("heading", { level: 1 });
    expect(api.mock.calls.some(([path]) => String(path).includes("/view"))).toBe(false);
  });
});
