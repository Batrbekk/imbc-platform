import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import en from "../messages/en.json";
import { renderRoute } from "./support/render";
import { stubApi } from "./support/api";

// «Оценка IMBC, %» в записи обследования площадки (просьба IMBC 03.12.2026, B12): необязательное поле SME; уходит в
// запись только заданным, целым или с одной десятой (запятая или точка). Синтетические данные.
const id = (n: number) => "71000000-0000-4000-8000-" + String(n).padStart(12, "0");
const actor = { id: id(1), organizationId: id(2), role: "expert" as const, organizationType: "imbc" as const, locale: "en" as const, fullName: "Assigned expert", email: "case@assessment.local" };
const profileId = id(3),
  site = { revisionId: id(6), siteId: id(5), address: "North workshop", city: null };
const me = { user: actor, gates: { mfa: true, responsibility: true }, homePath: "/imbc/overview" };
const path = "/api/v1/profiles/" + profileId + "/site-surveys/planned";
const saved = { id: id(50), profileId, organizationId: id(7), visitStartedOn: "2026-11-23", visitEndedOn: null, expiresOn: null, comment: null, result: "no", report: null, reportFileId: null, reportFileVersionId: null, reportFileVersionNumber: null, needsReconciliation: false, source: "expert", recordedBy: actor.id, recordedByName: actor.fullName, recordedAt: "2026-11-23T00:00:00.000000Z", updatedAt: "2026-11-23T00:00:00.000000Z" };

async function fill(score: string) {
  const posted: Record<string, unknown>[] = [];
  stubApi({
    "GET /api/auth/me": { body: me },
    ["GET " + path]: { body: { profileId, companyName: "Synthetic works", bin: null, sites: [site] } },
    ["POST " + path]: (_u, init) => {
      posted.push(JSON.parse(String(init?.body)));
      return Response.json(saved, { status: 201 });
    },
  });
  const { user } = renderRoute("/imbc/profiles/" + profileId + "/inspections/new", { locale: "en" });
  await screen.findByText("Synthetic works");
  // js/sme-field-review.js: единственная площадка выбирается сама, выбора нет.
  expect(screen.queryByRole("button", { name: en.smeField.site })).toBeNull();
  await user.type(screen.getByLabelText("Visit date"), "2026-11-23");
  await user.click(screen.getByRole("button", { name: en.smeField.outcome }));
  await user.click(await screen.findByRole("option", { name: en.smeField.negative }));
  const input = screen.getByLabelText(en.smeField.assessment);
  expect(input.getAttribute("inputmode")).toBe("decimal");
  if (score) await user.type(input, score);
  await user.click(screen.getByRole("button", { name: en.smeField.save }));
  return posted;
}

describe("«Оценка IMBC, %» в записи обследования (B12)", () => {
  it("значение с запятой уходит числом с одной десятой", async () => {
    const posted = await fill("72,5");
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({ assessmentPercent: 72.5, result: "no" });
  });
  it("пустое поле — запись без оценки, как раньше", async () => {
    const posted = await fill("");
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).not.toHaveProperty("assessmentPercent");
  });
  it("больше одной десятой или больше 100 — подсказка, запись не уходит", async () => {
    for (const bad of ["72.55"]) {
      const posted = await fill(bad);
      expect(await screen.findByRole("alert")).toHaveProperty("textContent", en.smeField.assessmentInvalid);
      expect(posted).toEqual([]);
    }
  });
});
