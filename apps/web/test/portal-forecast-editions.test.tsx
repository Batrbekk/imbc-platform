import { screen, within, waitFor, fireEvent } from "@testing-library/react";
import { expect, it } from "vitest";
import { renderRoute } from "./support/render";
import { problem, stubApi } from "./support/api";
import { dismissAllToasts } from "@/portal/ui/toast-store";
import { mockSmallScreen } from "./support/media";
import en from "../messages/en.json";
const id = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const me = {
  user: { id: id(1), organizationId: id(2), organizationType: "imbc", role: "expert", locale: "en" },
  portalForecastDocuments: true,
  gates: { mfa: true, responsibility: true },
  homePath: "/imbc/overview",
};
const ep = "/api/v1/imbc/forecast/editions";
const row = (n: number) => ({
  id: id(n),
  versionId: id(n + 10),
  previousId: n === 4 ? id(3) : null,
  restoredFrom: null,
  title: n === 4 ? "Current QA edition" : "Prior QA edition",
  notes: "",
  at: "2026-11-28T10:00:00.000Z",
  current: n === 4,
  documents: 1,
  rowCount: 2,
});
function setup() {
  return stubApi({
    "GET /api/auth/me": { body: me },
    ["GET " + ep]: { body: { current: row(4), items: [row(4), row(3)], total: 2, offset: 0 } },
    "GET /api/v1/imbc/forecast/versions": {
      body: { reviewer: { expectedAccountId: id(1), expectedOrganizationId: id(2) }, rows: [], nextBefore: null },
    },
  });
}
it("ADM-14: current edition and history are real and a restoration requires reason, scope, and an explicit confirmation", async () => {
  const orig = setup(),
    fallback = globalThis.fetch;
  let body: Record<string, unknown> | null = null;
  globalThis.fetch = (async (u, i) => {
    if (String(u).endsWith("/restore")) {
      expect(new Headers(i?.headers).get("x-imbc-forecast-account")).toBe(id(1));
      body = JSON.parse(String(i?.body));
      return Response.json({ id: id(8) });
    }
    return fallback(u, i);
  }) as typeof fetch;
  const { user } = renderRoute("/imbc/forecast/publication", { locale: "en" });
  // ADM-14 (прототип): под заголовком только «Версия от …»; название текущей версии отдельной строкой не выводится.
  await screen.findByText("Prior QA edition");
  const hist = await screen.findByRole("region", { name: "Publication history" });
  await user.click(within(hist).getByRole("button", { name: "Actions for Prior QA edition" }));
  await user.click(screen.getByRole("menuitem", { name: "Restore version" }));
  expect(body).toBeNull();
  const dialog = screen.getByRole("alertdialog");
  expect((within(dialog).getByRole("button", { name: "Publish restored edition" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  await user.type(within(dialog).getByRole("textbox", { name: "Reason for restoration" }), "QA decision");
  await user.click(within(dialog).getByRole("button", { name: "Publish restored edition" }));
  await waitFor(() =>
    expect(body).toMatchObject({
      reason: "QA decision",
      expectedCurrentReleaseId: id(4),
      operationKey: expect.any(String),
    }),
  );
  expect(orig.mock.calls.some(([url]) => String(url).includes("/imbc/forecast/editions"))).toBe(true);
});
// Решение владельца 01.12.2026: a published commodity without a PDF gets one later; an attached one is not replaced.
it("ADM-14: the current release shows which commodities have no PDF and attaches only the missing one", async () => {
  const desk = (both: boolean) => ({
    versionId: id(14), state: "current", revision: 1, title: "Current QA edition", notes: "",
    items: [
      { commodityId: id(31), label: "With PDF", available: true, document: { fileVersionId: id(41), name: "with.pdf", sizeBytes: 150 } },
      { commodityId: id(32), label: "Without PDF", available: both, document: both ? { fileVersionId: id(42), name: "later.pdf", sizeBytes: 150 } : null },
    ],
  });
  const posted: { url: string; revision: string | null }[] = [];
  stubApi({
    "GET /api/auth/me": { body: me },
    ["GET " + ep]: { body: { current: { ...row(4), documents: 1 }, items: [row(4)], total: 1, offset: 0 } },
    "GET /api/v1/imbc/forecast/versions": { body: { reviewer: { expectedAccountId: id(1), expectedOrganizationId: id(2) }, rows: [], nextBefore: null } },
    ["GET " + ep + "/" + id(14)]: { body: desk(false) },
    ["POST " + ep + "/" + id(14) + "/commodities/" + id(32) + "/pdf"]: (u, init) => {
      posted.push({ url: u.pathname, revision: new Headers(init?.headers).get("x-imbc-forecast-revision") });
      return Response.json(desk(true));
    },
  });
  const { user } = renderRoute("/imbc/forecast/publication", { locale: "en" });
  await user.click(await screen.findByRole("button", { name: "PDFs by product category" }));
  const panel = await screen.findByRole("dialog");
  await within(panel).findByText("Without PDF");
  expect(within(panel).getByText("PDF not attached")).toBeTruthy();
  expect(within(panel).getByText(/Without a PDF: 1 commodity/)).toBeTruthy();
  expect(within(panel).queryByLabelText("Replace PDF With PDF")).toBeNull();
  await user.upload(within(panel).getByLabelText("Add PDF Without PDF"), new File(["%PDF-1.4"], "later.pdf", { type: "application/pdf" }));
  await within(panel).findByText("later.pdf");
  expect(posted).toEqual([{ url: ep + "/" + id(14) + "/commodities/" + id(32) + "/pdf", revision: "1" }]);
  expect(within(panel).queryByText("PDF not attached")).toBeNull();
});
it("NFR-14: on a phone the two real releases can be read but no restoration or workbook import action exists", async () => {
  mockSmallScreen(true);
  setup();
  renderRoute("/imbc/forecast/publication", { locale: "en" });
  // ADM-14 (прототип): под заголовком только «Версия от …»; название текущей версии отдельной строкой не выводится.
  await screen.findByText("Prior QA edition");
  expect(await screen.findByText("Prior QA edition")).not.toBeNull();
  expect(screen.queryAllByRole("button", { name: /restore|import version/i })).toHaveLength(0);
});

it("ADM-12/13: the three-step portal wizard previews only the uploaded workbook and requires preparation and real PDFs before publication", async () => {
  const scope = { expectedAccountId: id(1), expectedOrganizationId: id(2) },
    sourceSha256 = "a".repeat(64),
    referenceSha256 = "b".repeat(64),
    ts = "2026-11-28T10:00:00.000Z",
    version = id(99),
    base = { reviewer: scope, sourceSha256, horizonEndYear: 2044 },
    counts = { sourceRows: 2, draftRows: 2, withheldRows: 0, issueCount: 0 };
  const ep = "/api/v1/admin/forecast/editions";
  const admin = {...me, user:{...me.user,role:"administrator"},homePath:"/admin/overview"};
  const calls = stubApi({
    "GET /api/auth/me": { body: admin },
    ["GET " + ep]: { body: { current: null, items: [], total: 0, offset: 0 } },
    "POST /api/v1/admin/forecast/intake/review": (_u, init) => {
      expect(new Headers(init?.headers).get("x-imbc-forecast-preview")).toBe("1");
      return Response.json({
        ...base,
        ...counts,
        referenceSha256,
        classificationLabels: [],
        preview: {
          hasGroup: false,
          rows: [
            {
              group: null,
              code: "0030",
              commodity: "QA entered commodity",
              subcategory: "Subset",
              unit: "t",
              total: "0.003",
            },
          ],
        },
      });
    },
    "POST /api/v1/admin/forecast/intake/approve": {
      body: { ...base, referenceSha256, approvalId: id(6), approvedBy: id(1), approvedAt: ts, replayed: false },
    },
    "POST /api/v1/admin/forecast/intake/stage": {
      body: {
        ...base,
        ...counts,
        versionId: version,
        preparationApprovalId: id(6),
        importedBy: id(1),
        replayed: false,
      },
    },
    ["GET " + ep + "/" + version]: {
      body: {
        versionId: version,
        state: "draft",
        revision: 0,
        title: null,
        notes: "",
        items: [{ commodityId: id(12), label: "Actual commodity", available: false, document: null }],
      },
    },
    "GET /api/v1/admin/forecast/versions": { body: { reviewer: scope, rows: [], nextBefore: null } },
    ["DELETE " + ep + "/" + version]: () => new Response(null, { status: 204 }),
    ["PUT " + ep + "/" + version]: (_u, init) => {
      const b = JSON.parse(String(init?.body)) as { title: string; notes: string };
      return Response.json({ versionId: version, state: "draft", revision: 1, title: b.title, notes: b.notes,
        items: [{ commodityId: id(12), label: "Actual commodity", available: false, document: null }] });
    },
  });
  const { user } = renderRoute("/admin/content/forecast", { locale: "en" });
  await user.click(await screen.findByRole("button", { name: "Import a new version" }));
  const dlg = await screen.findByRole("dialog");
  expect(dlg.querySelector('[aria-current="step"]')?.textContent).toContain("Upload file");
  const book = new File(["workbook"], "synthetic.xlsx"),
    raw = '{"commodities":[],"subcommodities":[],"units":[],"kpved":[]}',
    mapping = new File([raw], "approved.json");
  Object.defineProperty(mapping, "text", { value: async () => raw });
  await user.upload(dlg.querySelector<HTMLInputElement>("#pub-file")!, book);
  await user.type(within(dlg).getByLabelText("Version name / date *"), "QA edition 2044");
  const opt = within(dlg).getByText("Workbook settings");
  await user.click(opt);
  await user.upload(dlg.querySelector<HTMLInputElement>('[accept="application/json,.json"]')!, mapping);
  const horizon = dlg.querySelector<HTMLInputElement>('[inputmode="numeric"]')!;
  await user.clear(horizon);
  await user.type(horizon, "2044");
  fireEvent.submit(dlg.querySelector("form")!);
  await within(dlg).findByText("QA entered commodity");
  expect(dlg.querySelector('[aria-current="step"]')?.textContent).toContain("Validate and preview");
  expect(within(dlg).getByText("Recognized columns (8)")).toBeTruthy();
  expect(within(dlg).getAllByText("Total through 2044").length).toBeGreaterThan(0);
  expect(within(dlg).queryByRole("button", { name: "Publish version" })).toBeNull();
  // A-22: before the server stores the preparation, the wizard says that «Next» saves a draft.
  expect(within(dlg).getByText(en.portalForecastEditions.stageHint)).toBeTruthy();
  await user.click(within(dlg).getByRole("checkbox"));
  await user.click(within(dlg).getByRole("button", { name: "Next" }));
  await within(dlg).findByText("Actual commodity");
  // A-22: the step-1 title is stored with the staged draft at once (revision 0), so it survives F5.
  await waitFor(() => {
    const put = calls.mock.calls.find(([u, o]) => String(u).endsWith("/" + version) && o?.method === "PUT");
    expect(put && JSON.parse(String(put[1]!.body))).toEqual({ title: "QA edition 2044", notes: "", revision: 0 });
  });
  expect(within(dlg).getByText(en.portalForecastEditions.laterHint)).toBeTruthy();
  expect(dlg.querySelector('[aria-current="step"]')?.textContent).toContain("Attach PDFs and publish");
  expect((within(dlg).getByRole("button", { name: "Publish version" }) as HTMLButtonElement).disabled).toBe(true);
  // Решение владельца 01.12.2026: a missing PDF is counted, not required.
  expect(within(dlg).getByText("PDF not attached")).toBeTruthy();
  expect(within(dlg).getByText(/Without a PDF: 1 commodity\. This does not block publication/)).toBeTruthy();
  expect(within(dlg).getByDisplayValue("QA edition 2044")).toBeTruthy();
  // Step 3 layout: labelled portal fields; attestation and publish sit in the window footer next to «Continue later»
  // (A-22: the draft is already stored, closing keeps it).
  expect((within(dlg).getByRole("textbox", { name: "Version name / date *" }) as HTMLInputElement).value).toBe("QA edition 2044");
  const footer = dlg.querySelector("footer")!;
  expect(within(footer).getByRole("button", { name: "Publish version" })).toBeTruthy();
  expect(within(footer).getByRole("button", { name: en.portalForecastEditions.later })).toBeTruthy();
  expect(within(footer).getByRole("checkbox")).toBeTruthy();
  expect(calls.mock.calls.some(([u]) => String(u).endsWith("/publish"))).toBe(false);
  // A-22: «Cancel import» asks first; «Keep it» writes nothing, the confirmation discards exactly this prepared book.
  const t = en.portalForecastEditions;
  await user.click(within(footer).getByRole("button", { name: t.discard }));
  expect(within(dlg).getByText(t.discardAsk)).toBeTruthy();
  await user.click(within(footer).getByRole("button", { name: t.discardKeep }));
  expect(within(dlg).queryByText(t.discardAsk)).toBeNull();
  expect(calls.mock.calls.some(([, o]) => o?.method === "DELETE")).toBe(false);
  await user.click(within(footer).getByRole("button", { name: t.discard }));
  await user.click(within(footer).getByRole("button", { name: t.discardConfirm }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const removed = calls.mock.calls.filter(([, o]) => o?.method === "DELETE");
  expect(removed.map(([u]) => new URL(String(u), window.location.origin).pathname)).toEqual([ep + "/" + version]);
  expect(new Headers(removed[0]![1]!.headers).get("x-imbc-forecast-account")).toBe(scope.expectedAccountId);
  expect(calls.mock.calls.some(([u]) => String(u).endsWith("/publish"))).toBe(false);
});

// FC-05, FC-10 / решение IMBC 01.12.2026: справочники утверждённой книги заводятся из неё самой, без JSON.
it("SME-06 / FC-10: one explicit upload reads the approved year, checks the book, and saves only an acknowledged draft", async () => {
  const scope = { expectedAccountId: id(1), expectedOrganizationId: id(2) },
    approvedAliases = {
      commodities: [{ source: "Synthetic Valves", dictionaryEntryId: id(31) }],
      subcommodities: [],
      units: [{ source: "PCS", dictionaryEntryId: id(32) }],
      kpved: [{ source: "28.14.13", dictionaryEntryId: id(33) }],
    };
  const inputs: Record<string, unknown>[] = [];
  const input = (init?: RequestInit) => JSON.parse(String((init?.body as FormData).get("input"))) as Record<string, unknown>;
  const calls = stubApi({
    "GET /api/auth/me": { body: me },
    ["GET " + ep]: { body: { current: null, items: [], total: 0, offset: 0 } },
    "GET /api/v1/imbc/forecast/versions": { body: { reviewer: scope, rows: [], nextBefore: null } },
    "POST /api/v1/imbc/forecast/intake/approve": {body: {reviewer:scope,sourceSha256:"a".repeat(64),referenceSha256:"b".repeat(64),horizonEndYear:2031,approvedBy:scope.expectedAccountId,approvalId:id(41),approvedAt:"2026-12-07T09:00:00.000Z",replayed:false}},
    "POST /api/v1/imbc/forecast/intake/stage": {body: {reviewer:scope,sourceSha256:"a".repeat(64),horizonEndYear:2031,sourceRows:3,draftRows:2,withheldRows:1,issueCount:1,versionId:id(42),preparationApprovalId:id(41),importedBy:scope.expectedAccountId,replayed:false}},
    "POST /api/v1/imbc/forecast/intake/references": (_u, init) => {
      inputs.push({ step: "references", ...input(init) });
      return Response.json({
        reviewer: scope, sourceSha256: "a".repeat(64), horizonEndYear: 2031, approvedAliases,
        created: { commodities: 1, units: 1, kpved: 1, tnVed: 2 }, retired: 0,
      });
    },
    "POST /api/v1/imbc/forecast/intake/review": (_u, init) => {
      inputs.push({ step: "review", ...input(init) });
      return Response.json({
        reviewer: scope, sourceSha256: "a".repeat(64), horizonEndYear: 2031, referenceSha256: "b".repeat(64),
        sourceRows: 3, draftRows: 2, withheldRows: 1, issueCount: 1, classificationLabels: [],
        preview: { hasGroup: true, book: true, rows: [{ group: "A", code: "28.14.13", commodity: "Synthetic Valves", subcategory: "Ball valve", unit: "PCS", total: "10" }] },
        sensitiveTerms: { rows: 1, terms: [{ term: "Tengiz", rows: 1 }], sample: [{ rowNumber: 2, field: "description", term: "Tengiz" }] },
      });
    },
  });
  const { user } = renderRoute("/imbc/forecast", { locale: "en" });
  await user.click(await screen.findByRole("button", { name: en.expertPublication.workbook }));
  const dlg = await screen.findByRole("dialog", {name: en.expertPublication.workbook});
  expect(dlg.querySelectorAll("input,textarea,select")).toHaveLength(1);
  expect(within(dlg).queryByText("Workbook settings")).toBeNull();
  await user.upload(within(dlg).getByLabelText(en.expertPublication.file), new File(["workbook"], "approved-book.xlsx"));
  expect(inputs).toEqual([]);
  await user.click(within(dlg).getByRole("button",{name:en.expertPublication.upload}));
  await within(dlg).findByText(/1 new categories/);
  expect(inputs).toEqual([
    { step: "references", ...scope },
    { step: "review", ...scope, horizonEndYear: 2031, approvedAliases },
  ]);
  expect(within(dlg).getByText(/1 new categories, 1 units, 1 KPVED codes and 2 TN VED codes added/)).toBeTruthy();
  expect(within(dlg).getByText("Possible operator, project or brand names: 1 row")).toBeTruthy();
  expect(within(dlg).getByText("Row 2, Full description: Tengiz")).toBeTruthy();
  const save = within(dlg).getByRole("button", {name:en.forecastAdmin.saveDraft}) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  expect(calls.mock.calls.some(([url])=>/\/(approve|stage|publish)$/.test(String(url)))).toBe(false);
  await user.click(within(dlg).getByRole("checkbox"));
  await user.click(save);
  expect((await within(dlg).findByRole("link",{name:en.forecastAdmin.openDraft})).getAttribute("href")).toBe("/imbc/forecast/publication/"+id(42));
  expect(calls.mock.calls.some(([url])=>String(url).endsWith("/publish") || String(url).includes("/v1/admin/"))).toBe(false);
});

it.each(["invalid", "stale", "changedAccount"] as const)("SME-06: %s workbook review cannot approve, stage or publish", async mode => {
  const scope = {expectedAccountId:id(1),expectedOrganizationId:id(2)};
  const base = {reviewer:scope,sourceSha256:"a".repeat(64),horizonEndYear:2047};
  const ep = "/api/v1/imbc/forecast/intake";
  const calls = stubApi({
    "GET /api/auth/me": {body:me},
    ["POST "+ep+"/references"]: mode==="invalid" ? problem(415,"invalid_forecast_xlsx") : {body:{...base,
      approvedAliases:{commodities:[],subcommodities:[],units:[],kpved:[]},created:{commodities:0,units:0,kpved:0,tnVed:0},retired:0}},
    ["POST "+ep+"/review"]: {body:{...base,reviewer:mode==="changedAccount"?{...scope,expectedAccountId:id(91)}:scope,
      sourceSha256:"c".repeat(64),referenceSha256:"b".repeat(64),sourceRows:3,draftRows:3,withheldRows:0,issueCount:0,classificationLabels:[]}},
  });
  const {user}=renderRoute("/imbc/forecast",{locale:"en"});
  await user.click(await screen.findByRole("button",{name:en.expertPublication.workbook}));
  const dlg=within(screen.getByRole("dialog"));
  await user.upload(dlg.getByLabelText(en.expertPublication.file),new File(["not a verified book"],"selection.xlsx"));
  await user.click(dlg.getByRole("button",{name:en.expertPublication.upload}));
  await screen.findByText(mode==="invalid"?en.forecastAdmin.invalidWorkbook:mode==="stale"?en.forecastAdmin.staleReview:en.forecastAdmin.forbidden);
  if (mode!=="changedAccount") expect(dlg.getByText("selection.xlsx")).toBeTruthy();
  expect(screen.queryByRole("button",{name:en.forecastAdmin.saveDraft})).toBeNull();
  expect(calls.mock.calls.some(([url])=>/\/(approve|stage|publish)$/.test(String(url)))).toBe(false);
});

it("SME-06: expert selects real XLSX and direction PDF workflows; standards show the publisher's verified filename", async () => {
  mockSmallScreen(false);
  const scope={expectedAccountId:id(1),expectedOrganizationId:id(2)};
  const calls=stubApi({
    "GET /api/auth/me": {body:me},
    "GET /api/v1/imbc/forecast/editions": {body:{current:null,items:[],total:0,offset:0}},
    "GET /api/v1/staff/technical-requirements": {body:{groups:[{id:id(20),label:"QA Pumps",products:[
      {id:id(21),label:"QA Component",files:[{id:id(22),kind:"str",publication:{filename:"confirmed-pump.pdf",uploadedAt:"2026-11-29T14:01:00Z"}}]}]}],nextCursor:null}},
    ["GET /api/v1/imbc/technical-requirements/products/"+id(21)]: {body:{mode:"product",reviewer:scope,nextAfter:null,history:[],
      product:{id:id(21),commodityGroupId:id(20),productLabel:"QA Component",createdAt:"2026-11-01T00:00:00Z",retiredAt:null,files:[{id:id(22),kind:"str",uploadedAt:"2026-11-29T14:01:00Z",removedAt:null}]}}},
    ["POST /api/v1/imbc/technical-requirements/products/"+id(21)+"/files/str/upload"]: {body:{productId:id(21),kind:"str",file:{id:id(23),kind:"str",uploadedAt:"2026-12-06T10:00:00Z",removedAt:null}}},
  });
  const {user,router}=renderRoute("/imbc/forecast",{locale:"en"});
  await user.click(await screen.findByRole("button",{name:"Upload forecast version (XLSX)"}));
  expect(await screen.findByRole("dialog")).toBeTruthy();
  await user.keyboard("{Escape}");
  await user.click(await screen.findByRole("button",{name:"Update commodity PDF"}));
  // Нет опубликованного выпуска — PDF направления добавить некуда (сервер хранит его в выпуске).
  expect(await screen.findByText("No published forecast")).toBeTruthy();
  await user.keyboard("{Escape}");
  await user.click(await screen.findByRole("tab",{name:/STR/}));
  expect(await screen.findByRole("heading",{name:"Group QA Pumps"})).toBeTruthy();
  expect(await screen.findByText("confirmed-pump.pdf")).toBeTruthy();
  expect(await screen.findByText(/Published,/)).toBeTruthy();
  // SME-06, флоу прототипа: «Документы» и переход на отдельную страницу нет; замена — окно из меню строки во вкладке.
  expect(screen.queryByRole("button",{name:/manage documents/i})).toBeNull();
  await user.click(await screen.findByRole("button",{name:/QA Component/i,expanded:false}));
  expect((await screen.findAllByRole("menuitem")).map(i=>i.textContent)).toEqual(["Open STR","Upload / replace STR","Upload / replace KTRE"]);
  await user.click(screen.getByRole("menuitem",{name:"Upload / replace STR"}));
  const dlg=within(await screen.findByRole("dialog",{name:"Upload / replace STR"}));
  expect(dlg.getByText("STR / QA Component")).toBeTruthy();
  await user.upload(dlg.getByLabelText(/Attachment/),new File(["%PDF-1.4\nsynthetic"],"next-str.pdf",{type:"application/pdf"}));
  await user.click(dlg.getByRole("checkbox"));
  await user.click(dlg.getByRole("button",{name:"Upload"}));
  expect(await screen.findByText("Saved")).toBeTruthy();
  await waitFor(()=>expect(screen.queryByRole("dialog")).toBeNull());
  expect(router.state.location.pathname).toBe("/imbc/forecast");
  const upload=calls.mock.calls.find(([url,init])=>String(url).includes("/files/str/upload")&&init?.method==="POST");
  expect(Object.fromEntries([...(upload![1]!.body as FormData).entries()].filter(([k])=>k!=="file"))).toEqual({...scope,expectedCurrentFileId:id(22),statement:"imbc_technical_requirements_prepared_pdf_v1"});
  expect(calls.mock.calls.some(([url])=>String(url).includes("/api/v1/imbc/forecast/editions"))).toBe(true);
});

it("SME-06 (решение владельца 06.12.2026, «как у Руслана»): one form — commodity and attachment, the current edition is taken by itself", async () => {
  mockSmallScreen(false);
  const release={id:id(30),versionId:id(32),previousId:null,restoredFrom:null,title:"Synthetic edition",notes:"",at:"2026-12-01T13:36:00Z",current:true,documents:1,rowCount:3};
  const desk=(attached:boolean)=>({versionId:id(32),state:"current",revision:3,title:"Synthetic edition",notes:"",items:[
    {commodityId:id(41),label:"Synthetic valves",available:attached,document:attached?{fileVersionId:id(51),name:"valves.pdf",sizeBytes:150}:null},
    {commodityId:id(42),label:"Synthetic cables",available:true,document:{fileVersionId:id(52),name:"cables.pdf",sizeBytes:150}},
  ]});
  const posted:string[]=[];
  dismissAllToasts();
  stubApi({
    "GET /api/auth/me": {body:me},
    "GET /api/v1/imbc/forecast/editions": {body:{current:release,items:[release],total:1,offset:0}},
    ["GET /api/v1/imbc/forecast/editions/"+id(32)]: {body:desk(false)},
    ["POST /api/v1/imbc/forecast/editions/"+id(32)+"/commodities/"+id(41)+"/pdf"]: (u,init)=>{
      posted.push(u.pathname+" r"+new Headers(init?.headers).get("x-imbc-forecast-revision"));
      return Response.json(desk(true));
    },
  });
  const {user}=renderRoute("/imbc/forecast",{locale:"en"});
  await user.click(await screen.findByRole("button",{name:"Update commodity PDF"}));
  const dialog=within(await screen.findByRole("dialog",{name:"Update commodity PDF"}));
  // Без шага выбора выпуска: ни радиокнопок, ни «Продолжить».
  const commodity=await dialog.findByRole("combobox",{name:/Commodity/});
  expect(dialog.queryAllByRole("radio")).toHaveLength(0);
  expect(dialog.queryByText(/Synthetic edition|Forecast through/)).toBeNull();
  expect(dialog.getByText(en.portalForecastEditions.pdfLater)).toBeTruthy();
  expect(dialog.getByRole("button",{name:en.portal.ui.cancel})).toBeTruthy();
  await user.click(dialog.getByRole("button",{name:"Upload"}));
  expect(dialog.getByText("Choose an item from the list",{selector:"p"})).toBeTruthy();
  expect(dialog.getByText(en.portalForecastEditions.badPdf)).toBeTruthy();
  expect(posted).toEqual([]);
  await user.click(commodity);
  const options=await screen.findAllByRole("option");
  // Sorted by name as in the prototype; a published PDF is not replaced, so its commodity cannot be chosen.
  expect(options.map(o=>o.textContent)).toEqual(["Synthetic cablesPDF already published","Synthetic valves"]);
  expect(options[0]!.getAttribute("aria-disabled")).toBe("true");
  await user.click(options[1]!);
  expect((commodity as HTMLInputElement).value).toBe("Synthetic valves");
  await user.upload(dialog.getByLabelText(/Attachment/),new File(["%PDF-1.4"],"valves.pdf",{type:"application/pdf"}));
  await user.click(dialog.getByRole("button",{name:"Upload"}));
  expect(await screen.findByText("Saved")).toBeTruthy();
  await waitFor(()=>expect(screen.queryByRole("dialog")).toBeNull());
  expect(posted).toEqual(["/api/v1/imbc/forecast/editions/"+id(32)+"/commodities/"+id(41)+"/pdf r3"]);
});
