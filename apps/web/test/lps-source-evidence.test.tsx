import type { LpsEntryRead, LpsSourceResolution, LpsSourceResolutionWrite } from "@imbc/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { meKey } from "@/lib/session";
import { LpsPage } from "@/routes/app/lps";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import kk from "../messages/kk.json";
import { problem } from "./support/api";
import { LPS_ENTRY, lpsId, lpsMe, stubLps } from "./support/lps";
import { renderRoute } from "./support/render";

const routes = [{ path: "/lps", Component: LpsPage }];
const entry: LpsEntryRead & { rowNumber?: number } = { ...LPS_ENTRY };
delete entry.rowNumber;
const detailPath = "/api/v1/lps/entries/" + entry.id;
const evidencePath = detailPath + "/source-evidence";
const firstRow = lpsId(120);
const secondRow = lpsId(121);
const historyPath = (rowId: string) => evidencePath + "/" + rowId + "/resolutions";
const source = (rowId = firstRow, workbook = "import-a.xlsx", number = 2) => ({
  rowId, batchId: lpsId(72), sourceFilename: workbook, sourceSha256: "a".repeat(64), rawSha256: "b".repeat(64),
  raw: { sheet: "Incoming LPS", row: number, bin: null, flags: ["synthetic_flag"], cells: [
    { address: "B2", type: "n", value: "  9007199254740993.12500\n", numericLexical: "9007199254740993.12500",
      numberFormat: "0.00000", formula: '<unsafe data-cell="original">', comment: "Original workbook comment",
      hyperlink: "https://example.invalid/synthetic" },
  ] },
  acceptedPlan: { id: lpsId(1200), outcome: "flagged", reason: "Accepted plan reason", evidenceCells: ["B2", "G2"] },
  currentResolution: null,
});
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json" },
});
const pagination = (url: URL) => ({ offset: Number(url.searchParams.get("offset")), limit: Number(url.searchParams.get("limit")) });
function evidence(url: URL, rows: ReturnType<typeof source>[], total = rows.length) {
  return response({ entryId: entry.id, ...pagination(url), total, items: rows });
}
function history(url: URL, decisions: LpsSourceResolution[], rowId = firstRow) {
  const { offset, limit } = pagination(url);
  return response({ entryId: entry.id, rowId, offset, limit, items: decisions.slice(offset, offset + limit), total: decisions.length });
}
function stored(revision: number, decision: string, supersedesId: string | null): LpsSourceResolution {
  return { id: lpsId(400 + revision), revision, decision, supersedesId, recordedAt: "2026-11-15T13:55:00Z", recordedBy: lpsId(1) };
}
const messages = { en, ru, kk };
type Interactor = ReturnType<typeof renderRoute>["user"];
async function openCard(user: Interactor, locale: keyof typeof messages = "en") {
  const labels = messages[locale].lps;
  await user.click(within(await screen.findByRole("table")).getByRole("button", { name: labels.openDetails.replace("{company}", entry.company.name) }));
  const dialog = within(await screen.findByRole("dialog", { name: labels.detailsTitle }));
  await dialog.findByRole("button", { name: labels.sourceEvidence.open });
  return dialog;
}
async function openEvidence(user: Interactor, dialog: Awaited<ReturnType<typeof openCard>>, locale: keyof typeof messages = "en") {
  const labels = messages[locale].lps.sourceEvidence;
  await user.click(dialog.getByRole("button", { name: labels.open }));
  return within(await dialog.findByRole("region", { name: labels.title }));
}

describe("LPS import evidence and append-only resolutions", () => {
  it.each([
    ["expert", "en"], ["administrator", "ru"], ["expert", "kk"],
  ] as const)("%s can inspect original cells and record a decision in %s", async (role, locale) => {
    const received: LpsSourceResolutionWrite[] = [];
    const decisions: LpsSourceResolution[] = [];
    const calls = stubLps(role, {
      ["GET " + detailPath]: { body: entry },
      ["GET " + evidencePath]: url => evidence(url, [source()]),
      ["GET " + historyPath(firstRow)]: url => history(url, decisions),
      ["POST " + historyPath(firstRow)]: (_url, init) => {
        const body = JSON.parse(String(init?.body)) as LpsSourceResolutionWrite;
        received.push(body);
        decisions.push(stored(1, body.decision, body.supersedesId));
        return response(decisions[0], 201);
      },
    });
    const { user } = renderRoute("/lps", { locale, routes });
    const dialog = await openCard(user, locale);
    expect(calls.mock.calls.some(([url]) => String(url).includes("/source-evidence"))).toBe(false);
    const panel = await openEvidence(user, dialog, locale);
    const labels = messages[locale].lps.sourceEvidence;
    const plain = await panel.findByText('<unsafe data-cell="original">');
    expect(plain.tagName).toBe("DD");
    expect(plain.closest("[data-cell]")).toBeNull();
    expect(panel.getByText("https://example.invalid/synthetic").closest("a")).toBeNull();
    expect(panel.getByText("9007199254740993.12500", { normalizer: text => text }).closest("dd")).toBeTruthy();
    expect(panel.getByText("  9007199254740993.12500\n", { normalizer: text => text }).textContent).toBe("  9007199254740993.12500\n");
    expect(panel.getByText("Accepted plan reason")).toBeTruthy();
    expect(panel.getByText("B2, G2")).toBeTruthy();
    const field = await panel.findByRole("textbox", { name: labels.decision });
    await user.type(field, "  Confirmed in supplier review.  ");
    await user.click(panel.getByRole("button", { name: labels.recordDecision }));
    await panel.findByText(labels.saved);
    expect(received).toMatchObject([{ supersedesId: null, decision: "Confirmed in supplier review.",
      expectedAccountId: lpsId(1), expectedOrganizationId: lpsId(2), expectedRole: role }]);
    expect(received[0]?.operationKey).toMatch(/^[a-f0-9-]{36}$/);
    expect(panel.getByText("Confirmed in supplier review.")).toBeTruthy();
    expect(panel.getByText("Accepted plan reason")).toBeTruthy();
    expect(calls.mock.calls.filter(([, init]) => (init?.method ?? "GET") !== "GET")).toHaveLength(1);
  });

  // P1-01 (owner decision 05.12.2026, instead of the director's decisions of GEN-04/LPS-03): the director inspects the
  // original cells and the decision history but has no form to record a decision.
  it("director inspects original cells in kk without a decision form", async () => {
    const calls = stubLps("director", {
      ["GET " + detailPath]: { body: entry },
      ["GET " + evidencePath]: url => evidence(url, [source()]),
      ["GET " + historyPath(firstRow)]: url => history(url, []),
    });
    const { user } = renderRoute("/lps", { locale: "kk", routes });
    const dialog = await openCard(user, "kk");
    const panel = await openEvidence(user, dialog, "kk");
    expect(await panel.findByText('<unsafe data-cell="original">')).toBeTruthy();
    expect(panel.queryByRole("textbox", { name: kk.lps.sourceEvidence.decision })).toBeNull();
    expect(panel.queryByRole("button", { name: kk.lps.sourceEvidence.recordDecision })).toBeNull();
    expect(calls.mock.calls.every(([, init]) => (init?.method ?? "GET") === "GET")).toBe(true);
  });

  it.each(["operator", "observer", "manufacturer"] as const)("does not request internal evidence for %s", async role => {
    const calls = stubLps(role);
    renderRoute("/lps", { routes, locale: "en" });
    await screen.findByText(en.lps.errors.forbidden);
    expect(screen.queryByRole("button", { name: en.lps.sourceEvidence.open })).toBeNull();
    expect(calls.mock.calls.some(([url]) => String(url).includes("/v1/lps/"))).toBe(false);
  });

  it("pages source rows and historical decisions independently and hides the append form on earlier pages", async () => {
    const decisions = Array.from({ length: 11 }, (_, index) => {
      const revision = 11 - index;
      return stored(revision, "Decision " + revision, revision === 1 ? null : lpsId(400 + revision - 1));
    });
    const calls = stubLps("expert", {
      ["GET " + detailPath]: { body: entry },
      ["GET " + evidencePath]: url => evidence(url, pagination(url).offset ? [source(secondRow, "import-b.xlsx", 19)]
        : Array.from({ length: 10 }, (_, index) => source(index === 0 ? firstRow : lpsId(210 + index), "import-a.xlsx", index + 2)), 11),
      ["GET " + historyPath(firstRow)]: url => history(url, []),
      ["GET " + historyPath(secondRow)]: url => history(url, decisions, secondRow),
    });
    const { user } = renderRoute("/lps", { routes, locale: "en" });
    const panel = await openEvidence(user, await openCard(user));
    await panel.findByText("Accepted plan reason");
    const sourcePages = panel.getByRole("navigation", { name: en.lps.sourceEvidence.sourcePages });
    await user.click(within(sourcePages).getByRole("button", { name: en.lps.next }));
    await panel.findByText("import-b.xlsx");
    await panel.findByText("Decision 11");
    expect(panel.queryByText("Decision 1")).toBeNull();
    const historyPages = panel.getByRole("navigation", { name: en.lps.sourceEvidence.historyPages });
    await user.click(within(historyPages).getByRole("button", { name: en.lps.next }));
    await panel.findByText("Decision 1");
    expect(panel.queryByRole("textbox", { name: en.lps.sourceEvidence.decision })).toBeNull();
    expect(panel.queryByText("Decision 11")).toBeNull();
    await user.click(within(panel.getByRole("navigation", { name: en.lps.sourceEvidence.historyPages })).getByRole("button", { name: en.lps.previous }));
    await panel.findByText("Decision 11");
    expect(panel.getByRole("textbox", { name: en.lps.sourceEvidence.decision })).toBeTruthy();
    expect(calls.mock.calls.some(([url]) => String(url).includes(historyPath(secondRow) + "?offset=10&limit=10"))).toBe(true);
  });

  it("retries the identical operation after a lost response, without adding a second record", async () => {
    let result: LpsSourceResolution | undefined;
    const sent: string[] = [];
    stubLps("expert", {
      ["GET " + detailPath]: { body: entry },
      ["GET " + evidencePath]: url => evidence(url, [source()]),
      ["GET " + historyPath(firstRow)]: url => history(url, result ? [result] : []),
      ["POST " + historyPath(firstRow)]: (_url, init) => {
        sent.push(String(init?.body));
        if (!result) {
          const body = JSON.parse(sent[0]!) as LpsSourceResolutionWrite;
          result = stored(1, body.decision, body.supersedesId);
          return Promise.reject(new TypeError("synthetic reply dropped after commit"));
        }
        return response(result, 201);
      },
    });
    const { user } = renderRoute("/lps", { routes, locale: "en" });
    const panel = await openEvidence(user, await openCard(user));
    const labels = en.lps.sourceEvidence;
    await user.type(await panel.findByRole("textbox", { name: labels.decision }), "Decision committed on first request");
    await user.click(panel.getByRole("button", { name: labels.recordDecision }));
    await panel.findByText(labels.uncertain);
    expect(panel.getByRole("textbox", { name: labels.decision })).toHaveProperty("disabled", true);
    await user.click(panel.getByRole("button", { name: labels.retrySame }));
    await panel.findByText(labels.saved);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toBe(sent[0]);
    expect(panel.getByText("Decision committed on first request")).toBeTruthy();
  });

  it.each(["before first send", "before replay"] as const)("fails closed when another tab replaces the live cookie %s while Me is stale", async timing => {
    const originalAccount = lpsId(1), anotherStaffAccount = lpsId(999);
    let cookieAccount = originalAccount;
    const saved: LpsSourceResolution[] = [];
    const sent: { body: string; actor: string }[] = [];
    stubLps("expert", {
      ["GET " + detailPath]: { body: entry },
      ["GET " + evidencePath]: url => evidence(url, [source(firstRow, "Original account workbook.xlsx")]),
      ["GET " + historyPath(firstRow)]: url => history(url, saved),
      ["POST " + historyPath(firstRow)]: (_url, init) => {
        sent.push({ body: String(init?.body), actor: cookieAccount });
        const body = JSON.parse(String(init?.body)) as LpsSourceResolutionWrite;
        if (body.expectedAccountId && body.expectedAccountId !== cookieAccount)
          return response({ code: "lps_evidence_session_changed" }, 403);
        const result = { ...stored(saved.length + 1, body.decision, body.supersedesId), recordedBy: cookieAccount };
        saved.push(result);
        if (timing === "before replay" && saved.length === 1) return Promise.reject(new TypeError("reply dropped after commit"));
        return response(result, 201);
      },
    });
    const { user, queryClient } = renderRoute("/lps", { routes, locale: "en" });
    const dialog = await openCard(user);
    const panel = await openEvidence(user, dialog);
    const labels = en.lps.sourceEvidence, decision = "Only the original account prepared this";
    await user.type(await panel.findByRole("textbox", { name: labels.decision }), decision);
    if (timing === "before replay") {
      await user.click(panel.getByRole("button", { name: labels.recordDecision }));
      await panel.findByText(labels.uncertain);
    }
    cookieAccount = anotherStaffAccount; // HttpOnly cookie changed; this tab has not fetched Me again.
    expect(queryClient.getQueryData(meKey)).toEqual(lpsMe("expert"));
    await user.click(panel.getByRole("button", { name: timing === "before replay" ? labels.retrySame : labels.recordDecision }));
    await waitFor(() => expect(dialog.getByRole("alert").textContent).toContain(en.lps.errors.sessionChanged));
    expect(sent.map(call => call.actor)).toEqual(timing === "before replay" ? [originalAccount, anotherStaffAccount] : [anotherStaffAccount]);
    expect(JSON.parse(sent.at(-1)!.body)).toMatchObject({
      expectedAccountId: originalAccount, expectedOrganizationId: lpsId(2), expectedRole: "expert", decision,
    });
    if (timing === "before replay") expect(sent[1]?.body).toBe(sent[0]?.body);
    expect(saved.map(result => result.recordedBy)).toEqual(timing === "before replay" ? [originalAccount] : []);
    expect(screen.queryByText("Original account workbook.xlsx")).toBeNull();
    expect(screen.queryByDisplayValue(decision)).toBeNull();
    expect(screen.queryByText(labels.saved)).toBeNull();
    expect(screen.queryByRole("button", { name: labels.retrySame })).toBeNull();
  });

  it("hides the editor instead of reporting success when an append receipt has a different author", async () => {
    let historyReads = 0;
    stubLps("expert", {
      ["GET " + detailPath]: { body: entry },
      ["GET " + evidencePath]: url => evidence(url, [source(firstRow, "Private source.xlsx")]),
      ["GET " + historyPath(firstRow)]: url => { historyReads++; return history(url, []); },
      ["POST " + historyPath(firstRow)]: () => response({ ...stored(1, "Private draft", null), recordedBy: lpsId(999) }, 201),
    });
    const { user } = renderRoute("/lps", { routes, locale: "en" });
    const dialog = await openCard(user);
    const panel = await openEvidence(user, dialog);
    const labels = en.lps.sourceEvidence;
    await user.type(await panel.findByRole("textbox", { name: labels.decision }), "Private draft");
    await user.click(panel.getByRole("button", { name: labels.recordDecision }));
    await waitFor(() => expect(dialog.getByRole("alert").textContent).toContain(en.lps.errors.sessionChanged));
    expect(historyReads).toBe(1);
    expect(screen.queryByText("Private source.xlsx")).toBeNull();
    expect(screen.queryByDisplayValue("Private draft")).toBeNull();
    expect(screen.queryByText(labels.saved)).toBeNull();
    expect(screen.queryByRole("button", { name: labels.retrySame })).toBeNull();
  });

  it("forces a fresh history review after a 409 and waits for an explicit new append", async () => {
    const initial = stored(1, "First reviewer’s decision", null);
    const concurrent = stored(2, "New decision by another reviewer", initial.id);
    const decisions = [initial];
    const writes: LpsSourceResolutionWrite[] = [];
    let historyReads = 0;
    stubLps("administrator", {
      ["GET " + detailPath]: { body: entry },
      ["GET " + evidencePath]: url => evidence(url, [source()]),
      ["GET " + historyPath(firstRow)]: url => { historyReads++; return history(url, decisions); },
      ["POST " + historyPath(firstRow)]: (_url, init) => {
        const body = JSON.parse(String(init?.body)) as LpsSourceResolutionWrite;
        writes.push(body);
        if (writes.length === 1) {
          decisions.unshift(concurrent);
          return response({ code: "lps_evidence_conflict" }, 409);
        }
        const appended = stored(3, body.decision, body.supersedesId);
        decisions.unshift(appended);
        return response(appended, 201);
      },
    });
    const { user } = renderRoute("/lps", { routes, locale: "en" });
    const panel = await openEvidence(user, await openCard(user));
    const labels = en.lps.sourceEvidence;
    await user.type(await panel.findByRole("textbox", { name: labels.decision }), "My separate revision");
    await user.click(panel.getByRole("button", { name: labels.recordDecision }));
    await panel.findByText(labels.conflict);
    expect(panel.queryByRole("button", { name: labels.recordDecision })).toBeNull();
    expect(historyReads).toBe(1);
    await user.click(panel.getByRole("button", { name: labels.reviewLatest }));
    await panel.findByText(concurrent.decision);
    expect(writes).toHaveLength(1);
    expect(panel.getByRole("textbox", { name: labels.decision })).toHaveProperty("value", "My separate revision");
    await user.click(panel.getByRole("button", { name: labels.recordDecision }));
    await panel.findByText(labels.saved);
    expect(writes.map(value => value.supersedesId)).toEqual([initial.id, concurrent.id]);
    expect(writes[1]?.operationKey).not.toBe(writes[0]?.operationKey);
    expect(panel.getByText(initial.decision)).toBeTruthy();
    expect(panel.getByText(concurrent.decision)).toBeTruthy();
  });

  it("discards a late read after elapsed dialog lifetime and fetches the row anew", async () => {
    let release!: () => void;
    let aborted!: AbortSignal;
    let reads = 0;
    stubLps("expert", {
      ["GET " + detailPath]: { body: entry },
      ["GET " + evidencePath]: (url, init) => {
        reads++;
        if (reads > 1) return evidence(url, [source(firstRow, "Fresh workbook.xlsx")]);
        aborted = init?.signal as AbortSignal;
        return new Promise(resolve => { release = () => resolve(evidence(url, [source(firstRow, "Retired workbook.xlsx")])); });
      },
      ["GET " + historyPath(firstRow)]: url => history(url, []),
    });
    const { user } = renderRoute("/lps", { routes, locale: "en" });
    const dialog = await openCard(user);
    await openEvidence(user, dialog);
    await waitFor(() => expect(reads).toBe(1));
    await user.click(dialog.getByRole("button", { name: en.lps.close }));
    await waitFor(() => expect(aborted.aborted).toBe(true));
    await act(async () => release());
    expect(screen.queryByText("Retired workbook.xlsx")).toBeNull();
    const next = await openEvidence(user, await openCard(user));
    await next.findByText("Fresh workbook.xlsx");
    expect(reads).toBe(2);
    expect(next.queryByText("Retired workbook.xlsx")).toBeNull();
  });

  it("aborts an in-flight decision and hides every source and draft after the session changes", async () => {
    let complete!: () => void;
    let writeSignal!: AbortSignal;
    let writes = 0;
    stubLps("expert", {
      ["GET " + detailPath]: { body: entry },
      ["GET " + evidencePath]: url => evidence(url, [source(firstRow, "Private original.xlsx")]),
      ["GET " + historyPath(firstRow)]: url => history(url, []),
      ["POST " + historyPath(firstRow)]: (_url, init) => {
        writes++;
        writeSignal = init?.signal as AbortSignal;
        return new Promise(resolve => { complete = () => resolve(response(stored(1, "Private draft", null), 201)); });
      },
    });
    const { user, queryClient } = renderRoute("/lps", { routes, locale: "en" });
    const panel = await openEvidence(user, await openCard(user));
    const labels = en.lps.sourceEvidence;
    await user.type(await panel.findByRole("textbox", { name: labels.decision }), "Private draft");
    await user.click(panel.getByRole("button", { name: labels.recordDecision }));
    await waitFor(() => expect(writes).toBe(1));
    await act(async () => { queryClient.setQueryData(meKey, lpsMe("operator")); });
    await screen.findByText(en.lps.errors.forbidden);
    expect(writeSignal.aborted).toBe(true);
    await act(async () => complete());
    expect(screen.queryByText("Private original.xlsx")).toBeNull();
    expect(screen.queryByDisplayValue("Private draft")).toBeNull();
    expect(screen.queryByText(labels.saved)).toBeNull();
  });

  it("handles a live staff evidence denial without showing stale business or source data", async () => {
    stubLps("expert", { ["GET " + detailPath]: { body: entry }, ["GET " + evidencePath]: problem(403, "forbidden") });
    const { user } = renderRoute("/lps", { routes, locale: "en" });
    const dialog = await openCard(user);
    await user.click(dialog.getByRole("button", { name: en.lps.sourceEvidence.open }));
    await dialog.findByText(en.lps.errors.forbidden);
    expect(dialog.queryByText(entry.company.name)).toBeNull();
    expect(dialog.queryByRole("region", { name: en.lps.sourceEvidence.title })).toBeNull();
  });

  it("does not latch a late decision refusal after the user closes its evidence panel", async () => {
    let complete!: () => void;
    let signal!: AbortSignal;
    stubLps("expert", {
      ["GET " + detailPath]: { body: entry },
      ["GET " + evidencePath]: url => evidence(url, [source()]),
      ["GET " + historyPath(firstRow)]: url => history(url, []),
      ["POST " + historyPath(firstRow)]: (_url, init) => {
        signal = init?.signal as AbortSignal;
        return new Promise(resolve => { complete = () => resolve(response({ code: "forbidden" }, 403)); });
      },
    });
    const { user } = renderRoute("/lps", { routes, locale: "en" });
    const dialog = await openCard(user);
    const panel = await openEvidence(user, dialog);
    const labels = en.lps.sourceEvidence;
    await user.type(await panel.findByRole("textbox", { name: labels.decision }), "Draft from the closed panel");
    await user.click(panel.getByRole("button", { name: labels.recordDecision }));
    await waitFor(() => expect(signal).toBeDefined());
    await user.click(dialog.getByRole("button", { name: labels.hide }));
    expect(signal.aborted).toBe(true);
    await act(async () => complete());
    expect(dialog.queryByText(en.lps.errors.forbidden)).toBeNull();
    expect(dialog.getByText(entry.company.name)).toBeTruthy();
    const reopened = await openEvidence(user, dialog);
    expect(await reopened.findByRole("textbox", { name: labels.decision })).toHaveProperty("value", "");
  });
});
