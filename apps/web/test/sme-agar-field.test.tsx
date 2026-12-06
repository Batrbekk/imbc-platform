import { act, screen, waitFor } from "@testing-library/react";
import { it, expect } from "vitest";
import { catalogDownloadContext } from "@imbc/contracts";
import { renderRoute } from "./support/render";
import { stubApi } from "./support/api";
import { mockSmallScreen } from "./support/media";
import { dismissAllToasts, getToasts } from "@/portal/ui/toast-store";
import en from "../messages/en.json";
const id = (n: number) => "71000000-0000-4000-8000-" + String(n).padStart(12, "0");
const actor = {
  id: id(1),
  organizationId: id(2),
  role: "expert" as const,
  organizationType: "imbc" as const,
  fullName: "Assigned SME",
  locale: "en",
  email: "assessor@fixture.local",
};
const profile = id(3),
  rec = id(4),
  at = "2026-11-20T10:00:00.000000Z",
  field = "/api/v1/profiles/" + profile + "/agar-cdp/" + rec + "/assessment",
  page = "/reviews/agar-assessment/" + profile + "/" + rec;
function setup(str = true, version = () => id(8)) {
  const requests: { body: Record<string, unknown>; context: string | null }[] = [];
  const task = {
    id: rec,
    profileId: profile,
    kind: "agar_assessment",
    company: "Synthetic works",
    bin: null,
    createdAt: at,
    owner: { id: actor.id, name: actor.fullName },
    status: "in_progress",
    revision: "7",
    threadId: null,
    productId: id(5),
    closedAt: null,
  };
  const view = {
    profileId: profile,
    recordId: rec,
    expectedUpdatedAt: at,
    product: {
      id: id(5),
      productLineId: id(6),
      nameRu: null,
      nameEn: "Pump 15",
      tnVed: "001230",
      kpved: ["28.13"],
      site: null,
      current: true,
    },
    str: str ? { productId: id(7), documentId: id(8), label: "Approved technical product" } : null,
    decision: null,
  };
  const result = () => ({
    ...view,
    decision: { status: "under_assessment", plan: "Test pilot production", at, report: null, programYear: null },
  });
  stubApi({
    "GET /api/auth/me": {
      body: { user: actor, gates: { mfa: true, responsibility: true }, homePath: "/imbc/overview" },
    },
    ["GET /api/v1/sme/tasks/agar_assessment/" + rec]: () =>
      Response.json({
        task: requests.length ? { ...task, status: "completed", closedAt: at } : task,
        history: [],
        surveyResults: [],
      }),
    ["GET " + field]: () =>
      Response.json(
        requests.length ? result() : { ...view, str: view.str ? { ...view.str, documentId: version() } : null },
      ),
    ["POST " + field]: (_u, init) => {
      requests.push({
        body: JSON.parse(String(init?.body)),
        context: new Headers(init?.headers).get("x-imbc-catalog-context"),
      });
      return Response.json(result(), { status: 201 });
    },
  });
  return requests;
}
it("saves the plan on this assignment with the current product and published STR only", async () => {
  dismissAllToasts();
  const sent = setup();
  const { user, router } = renderRoute(page, { locale: "en" });
  await screen.findByText("Pump 15");
  await user.type(screen.getByRole("textbox"), "Test pilot production");
  await user.click(screen.getByRole("button", { name: "Save AGAR assessment" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toEqual({
    context: catalogDownloadContext(actor),
    body: {
      expectedRevision: "7",
      expectedUpdatedAt: at,
      productLineId: id(6),
      documentId: id(8),
      reportFileId: null,
      status: "under_assessment",
      plan: "Test pilot production",
    },
  });
  // js/sme-field-review.js: после сохранения — к задачам с тостом «Оценка AGAR сохранена».
  await waitFor(() => expect(router.state.location.pathname + router.state.location.search).toBe("/reviews?tab=mine"));
  expect(getToasts().map((item) => item.message)).toContain(en.smeAgarField.savedAgar);
});
it("checks the report for issued recommendations, then the plan, each under its own field", async () => {
  const sent = setup();
  const { user } = renderRoute(page, { locale: "en" });
  await screen.findByText("Pump 15");
  const save = screen.getByRole("button", { name: en.smeAgarField.saveAgar });
  await user.click(save);
  expect((await screen.findByRole("alert")).textContent).toBe(en.smeAgarField.required);
  expect(document.activeElement).toBe(screen.getByRole("textbox"));
  await user.click(screen.getByRole("button", { name: en.smeAgarField.status }));
  await user.click(await screen.findByRole("option", { name: en.portal.overview.agar.status.recommendations_issued }));
  await user.click(save);
  expect((await screen.findByRole("alert")).textContent).toBe(en.smeAgarField.agarReportHint);
  expect(screen.getByText(en.smeAgarField.agarReport + " *")).toBeTruthy();
  expect(sent).toEqual([]);
});
it("shows the subject on a phone without a form and does not invent a missing STR", async () => {
  mockSmallScreen(true);
  const sent = setup(false);
  renderRoute(page, { locale: "en" });
  await screen.findByText("Pump 15");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("button", { name: "View STR" })).toBeNull();
  expect(screen.getByText("No published STR")).toBeTruthy();
  expect(sent).toEqual([]);
});

it("never applies a draft to a replacement STR without a fresh assessment", async () => {
  let doc = id(8);
  const sent = setup(true, () => doc);
  const { user, queryClient } = renderRoute(page, { locale: "en" });
  await screen.findByText("Pump 15");
  await user.type(screen.getByRole("textbox"), "Decision about the earlier STR");
  doc = id(11);
  await act(async () => {
    await queryClient.invalidateQueries({ predicate: (q) => q.queryKey.includes("agar-assessment") });
  });
  const save = screen.getByRole("button", { name: "Save AGAR assessment" });
  await waitFor(()=>expect((save as HTMLButtonElement).disabled).toBe(true));
  await user.click(screen.getByRole("button", { name: "Start a new assessment" }));
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
  expect(sent).toEqual([]);
});
