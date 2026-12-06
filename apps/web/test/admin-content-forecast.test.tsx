// P1-10 (решение владельца 05.12.2026, wave 2 дизайнера): «Контент» → «Прогноз спроса» Администратора IMBC.
// The same wizard, desk and history as the SME, over the administrator's own routes `/api/v1/admin/forecast/*`.
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { forecastPublicationStatement } from "@imbc/contracts";
import { expect, it } from "vitest";
import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { renderRoute } from "./support/render";
import { stubApi } from "./support/api";
import { mockSmallScreen } from "./support/media";

const id = (n: number) => "20000000-0000-4000-8000-" + String(n).padStart(12, "0");
const scope = { expectedAccountId: id(1), expectedOrganizationId: id(2) };
const admin = {
  user: { id: id(1), organizationId: id(2), organizationType: "imbc", role: "administrator", locale: "en",
    email: "administrator@forecast.local", fullName: null },
  portalForecastDocuments: true,
  gates: { mfa: true, responsibility: true },
  homePath: "/admin/overview",
};
const expert = { ...admin, user: { ...admin.user, role: "expert", email: "sme@forecast.local" }, homePath: "/imbc/overview" };
const api = "/api/v1/admin/forecast";
const imbc = "/api/v1/imbc/forecast";
const smeWriter = /\/api\/v1\/imbc\/forecast\/(?:editions|intake|versions)/;
const release = (n: number, current: boolean, documents = 1) => ({
  id: id(n), versionId: id(n + 10), previousId: null, restoredFrom: null,
  title: current ? "Current synthetic edition" : "Prior synthetic edition", notes: "",
  at: "2026-12-01T10:00:00.000Z", current, documents, rowCount: 2,
});
const desk = (versionId: string, state: "draft" | "current", revision: number, title: string | null, attached: boolean) => ({
  versionId, state, revision, title, notes: "",
  items: [{ commodityId: id(31), label: "Synthetic valves", available: attached,
    document: attached ? { fileVersionId: id(41), name: "synthetic-valves.pdf", sizeBytes: 150 } : null }],
});

it("P1-10: «Контент» opens on the Demand Forecast tab with the administrator's history and restoration", async () => {
  mockSmallScreen(false);
  let restored: { url: string; body: unknown } | null = null;
  const calls = stubApi({
    "GET /api/auth/me": { body: admin },
    ["GET " + api + "/editions"]: { body: { current: release(4, true), items: [release(4, true), release(3, false)], total: 2, offset: 0 } },
    ["GET " + api + "/versions"]: { body: { reviewer: scope, rows: [], nextBefore: null } },
    ["POST " + api + "/editions/" + id(3) + "/restore"]: (u, init) => {
      expect(new Headers(init?.headers).get("x-imbc-forecast-account")).toBe(id(1));
      restored = { url: u.pathname, body: JSON.parse(String(init?.body)) };
      return Response.json({ id: id(8) });
    },
  });
  const { user } = renderRoute("/admin/content/forecast", { locale: "en" });
  const tabs = await screen.findByRole("tablist", { name: en.adminContent.title });
  expect(within(tabs).getAllByRole("tab").map(tab => tab.textContent)).toEqual([
    en.adminContent.forecast, en.adminContent.nda, en.adminContent.help, en.adminContent.news,
  ]);
  expect(within(tabs).getByRole("tab", { name: en.adminContent.forecast }).getAttribute("aria-selected")).toBe("true");
  await screen.findByText("Prior synthetic edition");
  expect(screen.getByRole("button", { name: en.portalForecastEditions.import })).toBeTruthy();
  const history = await screen.findByRole("region", { name: en.portalForecastEditions.archive });
  await user.click(within(history).getByRole("button", { name: "Actions for Prior synthetic edition" }));
  await user.click(screen.getByRole("menuitem", { name: en.portalForecastEditions.restore }));
  const dialog = screen.getByRole("alertdialog");
  await user.type(within(dialog).getByRole("textbox", { name: en.portalForecastEditions.reason }), "Synthetic decision");
  await user.click(within(dialog).getByRole("button", { name: en.portalForecastEditions.confirm }));
  await waitFor(() => expect(restored).toMatchObject({
    url: api + "/editions/" + id(3) + "/restore",
    body: { reason: "Synthetic decision", expectedCurrentReleaseId: id(4), operationKey: expect.any(String) },
  }));
  // The SME's writer routes are never used by the administrator's screen (the published grid is a shared staff read).
  expect(calls.mock.calls.some(([url]) => smeWriter.test(String(url)))).toBe(false);
});

it("P1-10: three steps — format error, required data, preview, back and next, then publication without a PDF", async () => {
  mockSmallScreen(false);
  const version = id(99), sha = "a".repeat(64), ref = "b".repeat(64), scopeSha = "c".repeat(64);
  const base = { reviewer: scope, sourceSha256: sha, horizonEndYear: 2031 };
  const counts = { sourceRows: 2, draftRows: 2, withheldRows: 0, issueCount: 0 };
  const aliases = { commodities: [{ source: "Synthetic valves", dictionaryEntryId: id(31) }], subcommodities: [], units: [], kpved: [] };
  let reviews = 0, title: string | null = null, published: unknown = null;
  const calls = stubApi({
    "GET /api/auth/me": { body: admin },
    ["GET " + api + "/editions"]: { body: { current: null, items: [], total: 0, offset: 0 } },
    ["GET " + api + "/versions"]: { body: { reviewer: scope, rows: [], nextBefore: null } },
    ["POST " + api + "/intake/references"]: {
      body: { ...base, approvedAliases: aliases, created: { commodities: 1, units: 0, kpved: 0, tnVed: 0 }, retired: 0 },
    },
    // The first upload is not an approved book: the server answers 415 and the wizard stays on step 1.
    ["POST " + api + "/intake/review"]: () => ++reviews === 1 ? Response.json({ type: "about:blank", title: "file_type_not_allowed", status: 415, code: "file_type_not_allowed" },
      { status: 415, headers: { "content-type": "application/problem+json" } }) : Response.json({
      ...base, ...counts, referenceSha256: ref, classificationLabels: [],
      preview: { hasGroup: false, rows: [{ group: null, code: "28.14.13", commodity: "Synthetic valves", subcategory: "Ball valve", unit: "PCS", total: "10" }] },
    }),
    ["POST " + api + "/intake/approve"]: { body: { ...base, referenceSha256: ref, approvalId: id(6), approvedBy: id(1), approvedAt: "2026-12-05T10:00:00Z", replayed: false } },
    ["POST " + api + "/intake/stage"]: { body: { ...base, ...counts, versionId: version, preparationApprovalId: id(6), importedBy: id(1), replayed: false } },
    ["GET " + api + "/editions/" + version]: () => Response.json(desk(version, "draft", title ? 1 : 0, title, false)),
    ["PUT " + api + "/editions/" + version]: (_u, init) => {
      title = (JSON.parse(String(init?.body)) as { title: string }).title;
      return Response.json(desk(version, "draft", 1, title, false));
    },
    ["GET " + api + "/versions/" + version + "/preview"]: { body: {
      versionId: version, scopeSha256: scopeSha, horizonEndYear: 2031, sourceRows: 2, eligibleRows: 2, correctedRows: 0,
      withheldRows: 0, unresolvedRows: 0, excludedRows: 0, expectedCurrentVersionId: null, classificationLabels: {},
      reviewer: scope, state: "draft", publishedAt: null,
    } },
    ["POST " + api + "/editions/" + version + "/publish"]: (_u, init) => {
      published = JSON.parse(String(init?.body));
      return Response.json({ versionId: version, scopeSha256: scopeSha, horizonEndYear: 2031, sourceRows: 2, eligibleRows: 2,
        correctedRows: 0, withheldRows: 0, unresolvedRows: 0, excludedRows: 0, previousVersionId: null, publishedBy: id(1),
        publishedAt: "2026-12-05T10:05:00Z", replayed: false });
    },
  });
  const t = en.portalForecastEditions;
  const { user } = renderRoute("/admin/content/forecast", { locale: "en" });
  await user.click(await screen.findByRole("button", { name: t.import }));
  const dlg = await screen.findByRole("dialog");
  const current = () => dlg.querySelector('[aria-current="step"]')?.textContent;
  expect(current()).toContain(t.step1);
  const next = () => within(dlg).getByRole<HTMLButtonElement>("button", { name: t.next });
  // Required data: a workbook, a version name and the forecast year.
  expect(next().disabled).toBe(true);
  await user.upload(dlg.querySelector<HTMLInputElement>("#pub-file")!, new File(["not a book"], "synthetic.xlsx"));
  expect(next().disabled).toBe(true);
  await user.type(within(dlg).getByLabelText(t.versionTitle), "Synthetic edition 01.12.2026");
  expect(next().disabled).toBe(true);
  await user.click(within(dlg).getByText(t.settings));
  await user.type(dlg.querySelector<HTMLInputElement>('[inputmode="numeric"]')!, "2031");
  expect(next().disabled).toBe(false);
  // Format error from the server: localized message, still on step 1.
  fireEvent.submit(dlg.querySelector("form")!);
  expect((await within(dlg).findByRole("alert")).textContent).toBe(en.forecastAdmin.invalidWorkbook);
  expect(current()).toContain(t.step1);
  // Step 2: structure check and preview; Back returns to step 1 with the entered data kept.
  fireEvent.submit(dlg.querySelector("form")!);
  await within(dlg).findByText("Ball valve");
  expect(current()).toContain(t.step2);
  expect(within(dlg).getByText(t.preview)).toBeTruthy();
  expect(next().disabled).toBe(true);
  await user.click(within(dlg).getByRole("button", { name: t.back }));
  expect(current()).toContain(t.step1);
  expect((within(dlg).getByLabelText(t.versionTitle) as HTMLInputElement).value).toBe("Synthetic edition 01.12.2026");
  fireEvent.submit(dlg.querySelector("form")!);
  await within(dlg).findByText("Ball valve");
  await user.click(within(dlg).getByRole("checkbox", { name: en.forecastAdmin.attestation }));
  await user.click(next());
  // Step 3: commodity PDFs (optional, решение 01.12.2026) and publication from the window footer.
  await within(dlg).findByText("Synthetic valves");
  expect(current()).toContain(t.step3);
  expect(within(dlg).getByText("PDF not attached")).toBeTruthy();
  // A-22: the title from step 1 is stored with the staged draft without a separate «Save».
  await waitFor(() => expect(title).toBe("Synthetic edition 01.12.2026"));
  expect(within(dlg).getByText(t.laterHint)).toBeTruthy();
  const footer = dlg.querySelector("footer")!;
  const attest = await within(footer).findByRole<HTMLInputElement>("checkbox");
  await waitFor(() => expect(attest.disabled).toBe(false));
  await user.click(attest);
  await user.click(within(footer).getByRole("button", { name: t.publish }));
  await waitFor(() => expect(published).toMatchObject({
    statement: forecastPublicationStatement, reviewedScopeSha256: scopeSha, revision: 1, expectedCurrentReleaseId: null,
  }));
  expect(title).toBe("Synthetic edition 01.12.2026");
  expect(calls.mock.calls.some(([url]) => smeWriter.test(String(url)))).toBe(false);
});

// Designer fixture «Прогноз спроса — минимум один PDF»: one PDF to a published commodity, from the UI of both writers.
it("P1-10: the administrator attaches one PDF to a commodity of the current publication", async () => {
  mockSmallScreen(false);
  const posted: string[] = [];
  stubApi({
    "GET /api/auth/me": { body: admin },
    ["GET " + api + "/editions"]: { body: { current: release(4, true, 0), items: [release(4, true, 0)], total: 1, offset: 0 } },
    ["GET " + api + "/versions"]: { body: { reviewer: scope, rows: [], nextBefore: null } },
    ["GET " + api + "/editions/" + id(14)]: { body: desk(id(14), "current", 1, "Current synthetic edition", false) },
    ["POST " + api + "/editions/" + id(14) + "/commodities/" + id(31) + "/pdf"]: (u, init) => {
      posted.push(u.pathname + " r" + new Headers(init?.headers).get("x-imbc-forecast-revision"));
      return Response.json(desk(id(14), "current", 1, "Current synthetic edition", true));
    },
  });
  const { user } = renderRoute("/admin/content/forecast", { locale: "en" });
  await user.click(await screen.findByRole("button", { name: en.portalForecastEditions.byCommodity }));
  const panel = await screen.findByRole("dialog");
  await within(panel).findByText("PDF not attached");
  await user.upload(within(panel).getByLabelText("Add PDF Synthetic valves"), new File(["%PDF-1.4"], "synthetic-valves.pdf", { type: "application/pdf" }));
  await within(panel).findByText("synthetic-valves.pdf");
  expect(posted).toEqual([api + "/editions/" + id(14) + "/commodities/" + id(31) + "/pdf r1"]);
});

it("P1-10: the SME keeps publication and attaches a PDF to the current publication from «Update commodity PDF»", async () => {
  mockSmallScreen(false);
  const posted: string[] = [];
  stubApi({
    "GET /api/auth/me": { body: expert },
    ["GET " + imbc + "/versions"]: { body: { reviewer: scope, nextBefore: null, rows: [
      { id: id(14), horizonEndYear: 2031, sourceRows: 2, importedAt: "2026-12-01T10:00:00Z", state: "current", publishedAt: "2026-12-01T11:00:00Z" },
      { id: id(13), horizonEndYear: 2031, sourceRows: 2, importedAt: "2026-11-20T10:00:00Z", state: "superseded", publishedAt: "2026-11-20T11:00:00Z" },
    ] } },
    ["GET " + imbc + "/editions"]: { body: { current: release(4, true, 0), items: [release(4, true, 0)], total: 1, offset: 0 } },
    ["GET " + imbc + "/editions/" + id(14)]: { body: desk(id(14), "current", 1, "Current synthetic edition", false) },
    ["POST " + imbc + "/editions/" + id(14) + "/commodities/" + id(31) + "/pdf"]: (u) => {
      posted.push(u.pathname);
      return Response.json(desk(id(14), "current", 1, "Current synthetic edition", true));
    },
  });
  const { user } = renderRoute("/imbc/forecast", { locale: "en" });
  await user.click(await screen.findByRole("button", { name: en.expertPublication.pdf }));
  const panel = await screen.findByRole("dialog");
  // Замечания владельца 06.12.2026 (SME-06): выпуски — варианты-радиокнопки одинаковой ширины, переход — «Продолжить».
  const choices = await within(panel).findAllByRole("radio", { name: /Forecast through 2031/ });
  // The superseded release is not offered; the current one is marked as such.
  expect(choices).toHaveLength(1);
  expect(choices[0]!.closest("label")!.textContent).toContain(en.forecastAdmin.versionStates.current);
  await user.click(choices[0]!);
  await user.click(within(panel).getByRole("button", { name: en.expertPublication.continue }));
  await within(panel).findByText("PDF not attached");
  await user.upload(within(panel).getByLabelText("Add PDF Synthetic valves"), new File(["%PDF-1.4"], "synthetic-valves.pdf", { type: "application/pdf" }));
  await within(panel).findByText("synthetic-valves.pdf");
  expect(posted).toEqual([imbc + "/editions/" + id(14) + "/commodities/" + id(31) + "/pdf"]);
});

it("P1-10: the forecast tab is named in all three languages", () => {
  expect([kk.adminContent.forecast, ru.adminContent.forecast, en.adminContent.forecast]).toEqual(["Сұраныс болжамы", "Прогноз спроса", "Demand Forecast"]);
});

// ADM-14, прототип «Контент → Прогноз спроса» (решение владельца 06.12.2026): «PDF по направлениям» — окно с этим
// заголовком; пустая «История версий» — пустое состояние с пояснением; блок подготовленных книг — только при черновике.
it("ADM-14: PDF window, empty history and prepared books follow the prototype", async () => {
  mockSmallScreen(false);
  const draft = { id: id(15), horizonEndYear: 2031, sourceRows: 2, importedAt: "2026-12-02T10:00:00Z", state: "draft", publishedAt: null };
  stubApi({
    "GET /api/auth/me": { body: admin },
    ["GET " + api + "/editions"]: { body: { current: release(4, true), items: [release(4, true)], total: 1, offset: 0 } },
    ["GET " + api + "/versions"]: { body: { reviewer: scope, rows: [draft], nextBefore: null } },
    ["GET " + api + "/editions/" + id(14)]: { body: desk(id(14), "current", 1, "Current synthetic edition", true) },
  });
  const t = en.portalForecastEditions;
  const { user } = renderRoute("/admin/content/forecast", { locale: "en" });
  const history = await screen.findByRole("region", { name: t.archive });
  await within(history).findByText(t.noHistory);
  expect(within(history).getByText(t.historyHint)).toBeTruthy();
  expect(screen.queryByText("Current synthetic edition")).toBeNull();
  const prepared = await screen.findByRole("region", { name: t.stage });
  expect(within(prepared).getAllByRole("row")).toHaveLength(2);
  await user.click(screen.getByRole("button", { name: t.byCommodity }));
  const panel = await screen.findByRole("dialog", { name: t.byCommodity });
  await within(panel).findByText("synthetic-valves.pdf");
});
