// P2-01, P2-02 (QA 02.12.2026), LPS-03/09: glossary of the localization projects — three potential levels, «Остановленные»
// for the stopped stage, the planned launch in the interface language; a project without potential has an empty field.
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderRoute } from "./support/render";
import { LPS_ENTRY, lpsId, lpsMe, stubLps } from "./support/lps";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import kk from "../messages/kk.json";

const stopped = { id: lpsId(71), code: "on_hold", names: { en: "On hold", ru: "Приостановлено", kk: "Тоқтатыла тұр" } };
const row = (n: number, potential: "high" | null, plannedLaunch: string | null) => ({
  id: lpsId(100 + n),
  companyName: "Fixture company " + n,
  scopeDescription: "Fixture scope " + n,
  status: stopped,
  regions: [],
  commodityTypes: [],
  potential,
  plannedLaunch,
  manufacturerProfileId: null,
});
const rows = [row(1, "high", "Q3 2026"), row(2, null, "TBD"), row(3, null, "Q1 2026 / Q4 2027")];
const overview = {
  totalEntries: 3,
  statuses: [{ reference: stopped, count: 3 }],
  regions: [],
  commodityTypes: [],
  potentialByStatus: [
    { statusId: stopped.id, potential: "high", count: 1 },
    { statusId: stopped.id, potential: null, count: 2 },
  ],
};
const expected = {
  en: { launch: ["Q3 2026", "To be determined", "Q1 2026 – Q4 2027"], messages: en },
  ru: { launch: ["III кв. 2026", "Срок не определён", "I кв. 2026 – IV кв. 2027"], messages: ru },
  kk: { launch: ["2026 ж. III тоқсан", "Мерзімі анықталмаған", "2026 ж. I тоқсан – 2027 ж. IV тоқсан"], messages: kk },
} as const;

describe("localization project glossary (P2-02)", () => {
  it.each(["en", "ru", "kk"] as const)("names the stage, the three levels and the launch in %s", async (locale) => {
    const me = lpsMe("observer");
    me.user.organizationType = "observer";
    const base = "/api/v1/lps/observer/projects";
    stubLps("observer", {
      "GET /api/auth/me": { body: me },
      ["GET " + base]: { body: { items: rows, total: 3, offset: 0, limit: 20 } },
      ["GET " + base + "/overview"]: { body: overview },
      ["GET " + base + "/" + LPS_ENTRY.id]: { body: rows[0] },
    });
    renderRoute("/lps", { locale });
    const { launch, messages: m } = expected[locale];
    const table = await screen.findByRole("table");
    const body = within(table).getAllByRole("row").slice(1);
    // The stored «On hold» / «Приостановлено» is not shown: the glossary name of the code is.
    expect(within(table).getAllByText(m.lpsProjects.stages.on_hold)).toHaveLength(3);
    expect(document.body.textContent).not.toContain(stopped.names[locale]);
    // Potential: a badge for a rated project, the empty field «—» for the other two; no fourth level.
    expect(within(body[0]!).getByText(m.lpsProjects.levels.high)).toBeTruthy();
    for (const unrated of body.slice(1)) expect(within(unrated).getAllByText("—").length).toBeGreaterThan(0);
    expect(Object.keys(m.lpsProjects.levels)).toEqual(["high", "medium", "low"]);
    // Chart: one level segment (the rated project). P1-№4 (пакет 1, 06.12.2026): the two unrated ones are a visible light
    // remainder of the same bar, not a fourth level — no button, no legend entry; the total stays 3.
    const chart = document.getElementById("op04-lps-stacked-chart")!;
    expect(chart.querySelectorAll(".project-bar-portion:not(.project-potential-none)")).toHaveLength(1);
    const remainder = chart.querySelectorAll<HTMLElement>(".project-potential-none");
    expect(remainder).toHaveLength(1);
    expect(remainder[0]!.textContent).toBe("2");
    expect(remainder[0]!.querySelector("button")).toBeNull();
    expect(chart.querySelector(`[data-lps-portfolio-group="on_hold"] .project-bar-fill`)?.hasAttribute("data-unrated")).toBe(true);
    expect(within(chart).getByRole("button", { name: `${m.lpsProjects.stages.on_hold}, ${m.lpsProjects.levels.high}, 1` })).toBeTruthy();
    // Planned launch in the interface language, including TBD.
    body.forEach((tr, index) => expect(within(tr).getByText(launch[index]!)).toBeTruthy());
    expect(document.body.textContent).not.toContain("TBD");
  });
});
