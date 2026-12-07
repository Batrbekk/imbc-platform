import { forecastPreparationStatement, forecastPublicationStatement, forecastResolutionStatement } from "@imbc/contracts";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { Me } from "@/lib/session";

import en from "../messages/en.json";
import ru from "../messages/ru.json";
import { stubApi } from "./support/api";
import { renderRoute } from "./support/render";
import { mockSmallScreen } from "./support/media";

const id = (offset: number) => `00000000-0000-4000-8000-${String(offset).padStart(12, "0")}`;
const scope = { expectedAccountId: id(1), expectedOrganizationId: id(2) };
const session: Me = {
  user: { id: scope.expectedAccountId, role: "expert", email: "administrator@forecast.local",
    organizationId: scope.expectedOrganizationId, organizationType: "imbc", fullName: null, locale: "en" },
  gates: { mfa: true, responsibility: true }, homePath: "/imbc/overview",
};
const sourceSha256 = "a".repeat(64);
const referenceSha256 = "b".repeat(64);
const route = "/imbc/forecast/publication";
const endpoint = "/api/v1/imbc/forecast";
const versionId = id(3);
const versionPath = `${endpoint}/versions/${versionId}`;
const edition = { versionId, scopeSha256: "f".repeat(64), horizonEndYear: 2031, sourceRows: 1,
  eligibleRows: 1, correctedRows: 0, withheldRows: 0, unresolvedRows: 0, excludedRows: 0 };
const preview = { ...edition, expectedCurrentVersionId: id(4), classificationLabels: {}, reviewer: scope,
  state: "draft", publishedAt: null };
const issuePage = { versionId, reviewer: scope, nextAfterRow: null, kind: "issues", rows: [] };
const label = en.forecastAdmin;
const timestamp = "2026-11-18T00:00:00Z";
const refocus = () => act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); });
function deferResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(complete => { resolve = complete; });
  return { promise, resolve };
}

describe("IMBC forecast administration", () => {
  it("ADM-04: direct mobile edition displays the actual issue and decision without permitting a write", async () => {
    const device = mockSmallScreen(true);
    const calls = stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${versionPath}/preview`]: { body: preview },
      [`GET ${versionPath}/rows`]: { body: { ...issuePage, rows: [{ rowNumber: 3, decision: "withhold",
        issues: [{ field: "unit", problem: "unmapped_alias", sourceCell: { kind: "text", value: "Synthetic unit marker" }, resolvedAt: null }],
        negativeAcceptanceLine: null }] }},
    });
    renderRoute(`${route}/${versionId}`, { locale: "en" });
    const cards = await screen.findByRole("list", { name: label.issues });
    expect(within(cards).getByText("Synthetic unit marker")).toBeTruthy();
    expect(within(cards).getByText(label.decisions.withhold)).toBeTruthy();
    expect(screen.queryByRole("button", { name: label.publishVersion })).toBeNull();
    device.set(false);
    await screen.findByRole("button", { name: label.publishVersion });
    device.set(true);
    await waitFor(() => expect(screen.queryByRole("button", { name: label.publishVersion })).toBeNull());
    expect(calls.mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
  });

  it("the legacy administrator import stages the reviewed workbook and mapping only after explicit confirmation", async () => {
    const endpoint = "/api/v1/admin/forecast", route = "/admin/content/forecast";
    const session = {user:{id:scope.expectedAccountId,organizationId:scope.expectedOrganizationId,organizationType:"imbc",role:"administrator",email:"admin@forecast.local",fullName:null,locale:"en"},
      gates:{mfa:true,responsibility:true},homePath:"/admin/overview"};
    const approvedAliases = { commodities: [], subcommodities: [], units: [], kpved: [] };
    const book = new File(["synthetic workbook"], "forecast.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const raw = JSON.stringify(approvedAliases);
    const mapping = new File([raw], "approved.json", { type: "application/json" });
    Object.defineProperty(mapping, "text", { value: async () => raw });
    const counts = { sourceRows: 3, draftRows: 2, withheldRows: 1, issueCount: 2 };
    const receipt = { reviewer: scope, sourceSha256, horizonEndYear: 2031 };
    const writes: { name: string; input: unknown }[] = [];
    function respond(name: string, response: unknown) {
      return (_url: URL, init?: RequestInit) => {
        const body = init?.body;
        if (!(body instanceof FormData)) throw new Error("Expected form data");
        expect(body.get("file")).toMatchObject({ name: book.name, size: book.size, type: book.type });
        writes.push({ name, input: JSON.parse(String(body.get("input"))) });
        return Response.json(response);
      };
    }
    const api = stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${endpoint}/versions`]: { body: { rows: [], nextBefore: null, reviewer: scope } },
      [`POST ${endpoint}/intake/review`]: respond("review", { ...receipt, ...counts, referenceSha256, classificationLabels: [] }),
      [`POST ${endpoint}/intake/approve`]: respond("approve", { ...receipt, referenceSha256, approvalId: id(5),
        approvedBy: scope.expectedAccountId, approvedAt: timestamp, replayed: false }),
      [`POST ${endpoint}/intake/stage`]: respond("stage", { ...receipt, ...counts, versionId, preparationApprovalId: id(5),
        importedBy: scope.expectedAccountId, replayed: false }),
    });
    const { user } = renderRoute(route, { locale: "en" });
    await user.click(await screen.findByRole("button",{name:en.adminContent.importVersion}));
    await user.upload(await screen.findByLabelText(label.book), book);
    await user.upload(screen.getByLabelText(label.mapping), mapping);
    const form = screen.getByRole("button", { name: label.reviewBook }).closest("form");
    if (!form) throw new Error("Missing review form");
    // jsdom does not include user-event's mocked FileList in native required-field validation.
    fireEvent.submit(form);
    await screen.findByText(label.summary);
    const submit = screen.getByRole<HTMLButtonElement>("button", { name: label.saveDraft });
    expect(submit.disabled).toBe(true);
    expect(writes.map(value => value.name)).toEqual(["review"]);
    await user.click(screen.getByRole("checkbox", { name: label.attestation }));
    await user.click(submit);
    const draft = await screen.findByRole("link", { name: label.openDraft });
    expect(draft.getAttribute("href")).toBe(`${route}/${versionId}`);
    expect(screen.getByText(label.draftNotPublished)).toBeTruthy();
    const base = { ...scope, approvedAliases, horizonEndYear: 2031 };
    expect(writes).toEqual([
      { name: "review", input: base },
      { name: "approve", input: { ...base, statement: forecastPreparationStatement,
        reviewedSourceSha256: sourceSha256, reviewedReferenceSha256: referenceSha256 } },
      { name: "stage", input: { ...base, preparationApprovalId: id(5) } },
    ]);
    expect(api.mock.calls.some(([url]) => String(url).endsWith("/publish"))).toBe(false);
  });

  it("requires new publication confirmation when the reviewed edition changes", async () => {
    let digest = edition.scopeSha256;
    let published = false;
    const writes: Array<{ operationKey: string; reviewedScopeSha256: string }> = [];
    stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${versionPath}/preview`]: () => Response.json({ ...preview, scopeSha256: digest,
        state: published ? "current" : "draft", publishedAt: published ? timestamp : null,
        expectedCurrentVersionId: published ? versionId : preview.expectedCurrentVersionId }),
      [`GET ${versionPath}/rows`]: { body: issuePage },
      [`POST ${versionPath}/publish`]: (_url, init) => {
        writes.push(JSON.parse(String(init?.body)));
        if (writes.length === 1) {
          digest = "e".repeat(64);
          return Response.json({ code: "forecast_edition_changed" }, { status: 409 });
        }
        published = true;
        return Response.json({ ...edition, scopeSha256: digest, previousVersionId: preview.expectedCurrentVersionId,
          publishedBy: scope.expectedAccountId, publishedAt: timestamp, replayed: false });
      },
    });
    const { user } = renderRoute(`${route}/${versionId}`, { locale: "en" });
    const button = () => screen.getByRole<HTMLButtonElement>("button", { name: label.publishVersion });
    const checkbox = () => screen.getByRole("checkbox", { name: label.publishAttestation });
    await screen.findByRole("button", { name: label.publishVersion });
    expect(button().disabled).toBe(true);
    await user.click(checkbox());
    await user.click(button());
    await screen.findByText(label.staleReview);
    expect(checkbox().getAttribute("aria-checked")).toBe("false");
    expect(button().disabled).toBe(true);
    await user.click(checkbox());
    await user.click(button());
    await screen.findByText(label.published.replace("{year}", "2031"));
    const expected = { ...scope, expectedCurrentVersionId: preview.expectedCurrentVersionId, statement: forecastPublicationStatement };
    expect(writes).toEqual([
      { ...expected, operationKey: expect.any(String), reviewedScopeSha256: edition.scopeSha256 },
      { ...expected, operationKey: expect.any(String), reviewedScopeSha256: digest },
    ]);
    expect(writes[0]?.operationKey).not.toBe(writes[1]?.operationKey);
  });

  it("requires confirmation again when focus reveals a different current edition with the same draft digest", async () => {
    let currentId = preview.expectedCurrentVersionId;
    let published = false;
    let previewReads = 0;
    const writes: unknown[] = [];
    stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${versionPath}/preview`]: () => {
        previewReads++;
        return Response.json({ ...preview, state: published ? "current" : "draft", publishedAt: published ? timestamp : null,
          expectedCurrentVersionId: published ? versionId : currentId });
      },
      [`GET ${versionPath}/rows`]: { body: issuePage },
      [`POST ${versionPath}/publish`]: (_url, init) => {
        writes.push(JSON.parse(String(init?.body)));
        published = true;
        return Response.json({ ...edition, previousVersionId: currentId, publishedBy: scope.expectedAccountId,
          publishedAt: timestamp, replayed: false });
      },
    });
    const { user } = renderRoute(`${route}/${versionId}`, { locale: "en" });
    const button = () => screen.getByRole<HTMLButtonElement>("button", { name: label.publishVersion });
    const checkbox = () => screen.getByRole("checkbox", { name: label.publishAttestation });
    await screen.findByRole("button", { name: label.publishVersion });
    await user.click(checkbox());
    expect(button().disabled).toBe(false);
    const priorReads = previewReads;
    currentId = id(7);
    try {
      await refocus();
      await waitFor(() => expect(previewReads).toBeGreaterThan(priorReads));
      await screen.findByRole("button", { name: label.publishVersion });
      expect(checkbox().getAttribute("aria-checked")).toBe("false");
      expect(button().disabled).toBe(true);
      await user.click(button());
      expect(writes).toEqual([]);
      await user.click(checkbox());
      await user.click(button());
      await screen.findByText(label.published.replace("{year}", "2031"));
      expect(writes).toEqual([{ ...scope, expectedCurrentVersionId: currentId, statement: forecastPublicationStatement,
        operationKey: expect.any(String), reviewedScopeSha256: edition.scopeSha256 }]);
    } finally {
      focusManager.setFocused(undefined);
    }
  });

  it("reopens a previous publication from a fresh session without showing draft controls", async () => {
    const currentId = id(4);
    const currentPath = `${endpoint}/versions/${currentId}`;
    const reads: URL[] = [];
    const history = { horizonEndYear: 2031, importedAt: timestamp, publishedAt: timestamp, sourceRows: 1 };
    stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${endpoint}/versions`]: url => {
        reads.push(url);
        return Response.json(url.searchParams.get("before") === currentId
          ? { rows: [{ ...history, id: versionId, state: "superseded" }], nextBefore: null, reviewer: scope }
          : { rows: [{ ...history, id: currentId, state: "current" }], nextBefore: currentId, reviewer: scope });
      },
      [`GET ${currentPath}/preview`]: { body: { ...preview, versionId: currentId, state: "current", publishedAt: timestamp } },
      [`GET ${versionPath}/preview`]: url => {
        reads.push(url);
        return Response.json({ ...preview, state: "superseded", publishedAt: timestamp });
      },
      [`GET ${versionPath}/rows`]: url => {
        reads.push(url);
        return Response.json({ ...issuePage, rows: [{ rowNumber: 2, decision: null, issues: [{ field: "unit",
          problem: "unmapped_alias", sourceCell: { kind: "text", value: "Synthetic unresolved unit" }, resolvedAt: null }],
        negativeAcceptanceLine: null }] });
      },
    });
    const { user } = renderRoute(route, { locale: "en" });
    await screen.findByText(label.versionStates.current);
    await user.click(screen.getByRole("button", { name: label.next }));
    await screen.findByText(label.versionStates.superseded);
    await user.click(screen.getByRole("link", { name: /Open forecast through/ }));
    await screen.findByText(label.supersededEdition.replace("{year}", "2031"));
    await screen.findByText("Synthetic unresolved unit");
    expect(screen.queryByRole("button", { name: label.publishVersion })).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: label.withhold }).disabled).toBe(true);
    expect(reads).toHaveLength(4);
    expect(reads.every(url => url.searchParams.get("expectedAccountId") === scope.expectedAccountId &&
      url.searchParams.get("expectedOrganizationId") === scope.expectedOrganizationId)).toBe(true);
  });

  it("keeps the correction for the same reviewer while refocusing and preserves its exact decimal", async () => {
    const commodity = { id: id(11), dictionary: "forecast_commodity", code: "cat", parent: null, names: { en: "Pump category" }, approvedSource: null };
    const subcommodity = { id: id(12), dictionary: "forecast_subcommodity", code: "sub", parent: commodity.id, names: { en: "Pumps" }, approvedSource: null };
    const unit = { id: id(13), dictionary: "unit", code: "each", parent: null, names: { en: "Counted item" }, approvedSource: null };
    const original = { sourceId: "retained-source", kpvedName: null, kpvedCode: null, kpvedEntryId: null,
      tnVedCode: "008319", commodityId: commodity.id, subcommodityId: subcommodity.id,
      description: "Synthetic pump", totalQuantity: "1234567890.123456789" };
    const writes: unknown[] = [];
    const options: URL[] = [];
    let corrected = false;
    let holdEvidence: ReturnType<typeof deferResponse> | undefined;
    let evidenceReads = 0;
    const evidence = { versionId, rowNumber: 3, reviewer: scope, defaults: original, selected: [commodity, subcommodity], retained: [] };
    stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${versionPath}/preview`]: { body: preview },
      [`GET ${versionPath}/rows`]: () => Response.json({ ...issuePage, rows: [{ rowNumber: 3, decision: corrected ? "correct" : null,
        issues: [{ field: "unit", problem: "unmapped_alias", sourceCell: { kind: "text", value: "unknown unit" }, resolvedAt: null }],
        negativeAcceptanceLine: null }] }),
      [`GET ${versionPath}/rows/3/correction`]: () => { evidenceReads++; return holdEvidence?.promise ?? Response.json(evidence); },
      [`POST ${versionPath}/rows/3/correction/recheck`]: (_url, init) => {
        const request = JSON.parse(String(init?.body));
        expect(request.selection).toContainEqual({ id: unit.id, dictionary: unit.dictionary, parent: null, approvedSource: null });
        evidenceReads++;
        return holdEvidence?.promise ?? Response.json({ ...evidence, retained: [commodity.dictionary, subcommodity.dictionary, unit.dictionary] });
      },
      [`GET ${versionPath}/correction-options`]: url => {
        options.push(url);
        const kind = url.searchParams.get("kind");
        const items = [commodity, subcommodity, unit].filter(option => option.dictionary === kind);
        return Response.json({ versionId, kind, parent: url.searchParams.get("parent"), reviewer: scope, items, nextAfter: null });
      },
      [`POST ${versionPath}/decisions`]: (_url, init) => {
        writes.push(JSON.parse(String(init?.body)));
        corrected = true;
        return Response.json({ decisionId: id(15), versionId, rowNumber: 3, kind: "correct",
          decidedBy: scope.expectedAccountId, decidedAt: timestamp, replayed: false });
      },
    });
    const { user } = renderRoute(`${route}/${versionId}`, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: label.correct }));
    expect((await screen.findByLabelText<HTMLInputElement>(label.fields.total_quantity)).value).toBe(original.totalQuantity);
    expect(screen.getByLabelText<HTMLInputElement>(label.fields.tn_ved_code).value).toBe(original.tnVedCode);
    await user.type(screen.getByLabelText(label.decisionReason), "Approved equivalent unit");
    const unitList = screen.getByRole("combobox", { name: label.fields.unit });
    await user.click(unitList);
    await user.click(await screen.findByRole("option", { name: /Counted item/ }));
    const before = evidenceReads;
    holdEvidence = deferResponse();
    try {
      await refocus();
      await waitFor(() => expect(evidenceReads).toBeGreaterThan(before));
      expect(screen.queryByLabelText(label.decisionReason)).toBeNull();
      expect(screen.queryByRole("button", { name: label.saveDecision })).toBeNull();
    } finally {
      const pending = holdEvidence;
      holdEvidence = undefined;
      await act(async () => { pending.resolve(Response.json({ ...evidence, retained: [commodity.dictionary, subcommodity.dictionary, unit.dictionary] })); });
      focusManager.setFocused(undefined);
    }
    expect((await screen.findByLabelText<HTMLInputElement>(label.decisionReason)).value).toBe("Approved equivalent unit");
    expect(screen.getByRole("combobox", { name: label.fields.unit }).textContent).toContain("Counted item");
    await user.click(screen.getByRole("button", { name: label.saveDecision }));
    await screen.findByText(label.decisions.correct);
    expect(writes).toEqual([{ ...scope, rowNumber: 3, kind: "correct", operationKey: expect.any(String),
      reason: "Approved equivalent unit", statement: forecastResolutionStatement, line: { ...original, unitId: unit.id } }]);
    expect(options.some(request => request.searchParams.get("kind") === "forecast_subcommodity" &&
      request.searchParams.get("parent") === commodity.id)).toBe(true);
  });

  it("hides correction fields while the identity check is offline and discards them after a switch", async () => {
    let active = session;
    const currentScope = () => ({ ...scope, expectedAccountId: active.user!.id });
    const bound = (url: URL, data: unknown) => url.searchParams.get("expectedAccountId") === active.user!.id
      ? Response.json(data) : Response.json({ code: "forecast_reviewer_changed" }, { status: 409 });
    const issue = { rowNumber: 3, decision: null, issues: [{ field: "unit", problem: "unmapped_alias", sourceCell: null, resolvedAt: null }],
      negativeAcceptanceLine: null };
    stubApi({
      "GET /api/auth/me": () => Response.json(active),
      [`GET ${versionPath}/preview`]: url => bound(url, { ...preview, reviewer: currentScope() }),
      [`GET ${versionPath}/rows`]: url => bound(url, { ...issuePage, reviewer: currentScope(), rows: [issue] }),
      [`GET ${versionPath}/rows/3/correction`]: url => bound(url, { versionId, rowNumber: 3, reviewer: currentScope(), defaults: null, selected: [], retained: [] }),
      [`GET ${versionPath}/correction-options`]: url => bound(url, { versionId, reviewer: currentScope(), kind: url.searchParams.get("kind"),
        parent: url.searchParams.get("parent"), items: [], nextAfter: null }),
    });
    const { user } = renderRoute(`${route}/${versionId}`, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: label.correct }));
    const reason = await screen.findByLabelText<HTMLInputElement>(label.decisionReason);
    await user.type(reason, "First reviewer only");
    expect(reason.value).toBe("First reviewer only");
    active = { ...session, user: { ...session.user!, id: id(8) } };
    try {
      await act(async () => { onlineManager.setOnline(false); });
      await refocus();
      await waitFor(() => expect(screen.queryByLabelText(label.decisionReason)).toBeNull());
      expect(screen.queryByRole("button", { name: label.publishVersion })).toBeNull();
      await act(async () => { onlineManager.setOnline(true); });
      await user.click(await screen.findByRole("button", { name: label.correct }));
      expect((await screen.findByLabelText<HTMLInputElement>(label.decisionReason)).value).toBe("");
    } finally {
      onlineManager.setOnline(true);
      focusManager.setFocused(undefined);
    }
  });

  it.each(["replace", "remove", "continue without"] as const)("requires an explicit choice to %s a retired KP VED selection", async action => {
    const commodity = { id: id(11), dictionary: "forecast_commodity", code: "cat", parent: null, names: {}, approvedSource: null };
    const subcommodity = { id: id(12), dictionary: "forecast_subcommodity", code: "sub", parent: commodity.id, names: {}, approvedSource: null };
    const unit = { id: id(13), dictionary: "unit", code: "each", parent: null, names: {}, approvedSource: null };
    const selected = [commodity, subcommodity, unit];
    const replacement = { id: id(14), dictionary: "kpved", code: "0041", parent: null, names: {}, approvedSource: "Exact replacement" };
    const sourceCode = "Retired source";
    const sourceId = id(15);
    const sourcePresent = action !== "continue without";
    const original = { sourceId: null, kpvedCode: sourcePresent ? sourceCode : null, kpvedName: null,
      kpvedEntryId: sourcePresent ? sourceId : null, tnVedCode: "008319", commodityId: commodity.id, subcommodityId: subcommodity.id,
      unitId: unit.id, description: "Synthetic pump", totalQuantity: "15.0001" };
    const originalOption = { ...replacement, id: sourceId, approvedSource: sourceCode };
    let retired = false;
    const continuation = "a".repeat(64);
    const writes: unknown[] = [];
    const rechecks: unknown[][] = [];
    stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${versionPath}/preview`]: { body: preview },
      [`GET ${versionPath}/rows`]: () => Response.json({ ...issuePage, rows: [{ rowNumber: 3, decision: writes.length ? "correct" : null,
        issues: [{ field: "description", problem: "invalid_text", sourceCell: null, resolvedAt: null }], negativeAcceptanceLine: null }] }),
      [`GET ${versionPath}/rows/3/correction`]: () => Response.json({ versionId, rowNumber: 3, reviewer: scope, defaults: original,
        selected: retired || !sourcePresent ? selected : [...selected, originalOption], retained: [] }),
      [`POST ${versionPath}/rows/3/correction/recheck`]: (_url, init) => {
        const requested = JSON.parse(String(init?.body)).selection as Array<{ dictionary: string }>;
        rechecks.push(requested);
        return Response.json({ versionId, rowNumber: 3, reviewer: scope, defaults: original, selected,
          retained: requested.map(item => item.dictionary).filter(dictionary => dictionary !== "kpved" || !retired) });
      },
      [`GET ${versionPath}/correction-options`]: url => {
        const kind = url.searchParams.get("kind");
        const after = url.searchParams.get("after");
        const items = kind === "kpved" ? [after === continuation ? replacement
          : retired ? { ...replacement, approvedSource: "First page value" } : originalOption]
          : selected.filter(option => option.dictionary === kind);
        return Response.json({ versionId, kind, parent: url.searchParams.get("parent"), reviewer: scope, items,
          nextAfter: kind === "kpved" && !after ? continuation : null });
      },
      [`POST ${versionPath}/decisions`]: (_url, init) => {
        writes.push(JSON.parse(String(init?.body)));
        return Response.json({ decisionId: id(16), versionId, rowNumber: 3, kind: "correct",
          decidedBy: scope.expectedAccountId, decidedAt: timestamp, replayed: false });
      },
    });
    const { user } = renderRoute(`${route}/${versionId}`, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: label.correct }));
    if (sourcePresent) await screen.findByText(label.originalKpved.replace("{code}", sourceCode));
    else {
      const choices = await screen.findByRole<HTMLButtonElement>("combobox", { name: label.fields.kpved_code });
      await waitFor(() => expect(choices.disabled).toBe(false));
      await user.click(choices);
      await user.click(await screen.findByRole("option", { name: sourceCode }));
      expect(choices.textContent).toContain(sourceCode);
    }
    await user.type(screen.getByLabelText(label.decisionReason), "Checked against workbook");
    expect(screen.queryByText(label.confirmOriginalKpved)).toBeNull();
    retired = true;
    try {
      await refocus();
      const pickedValue = { id: originalOption.id, dictionary: "kpved", parent: null, approvedSource: originalOption.approvedSource };
      await waitFor(() => expect(rechecks.at(-1)).toContainEqual(pickedValue));
      expect((await screen.findByLabelText<HTMLInputElement>(label.decisionReason)).value).toBe("Checked against workbook");
      await screen.findByText(label.selectedMappingsChanged);
    } finally {
      focusManager.setFocused(undefined);
    }
    if (!sourcePresent) await user.type(screen.getByLabelText(label.fields.description), " updated");
    const submit = screen.getByRole<HTMLButtonElement>("button", { name: label.saveDecision });
    expect(submit.disabled).toBe(true);
    await user.click(submit);
    expect(writes).toEqual([]);
    if (action === "replace") {
      const nav = await screen.findByRole("navigation", { name: label.mappingPages.replace("{field}", label.fields.kpved_code) });
      await user.click(within(nav).getByRole("button", { name: label.next }));
      const choices = screen.getByRole<HTMLButtonElement>("combobox", { name: label.fields.kpved_code });
      await waitFor(() => expect(choices.disabled).toBe(false));
      await user.click(choices);
      await user.click(await screen.findByRole("option", { name: replacement.approvedSource }));
    } else {
      await user.click(screen.getByRole("checkbox", { name: sourcePresent ? label.removeOriginalKpved : label.continueWithoutKpved }));
      if (!sourcePresent) {
        retired = false;
        const priorRechecks = rechecks.length;
        try {
          await refocus();
          await waitFor(() => expect(rechecks.length).toBeGreaterThan(priorRechecks));
          expect(rechecks.at(-1)).not.toContainEqual(expect.objectContaining({ dictionary: "kpved" }));
          const removal = await screen.findByRole("checkbox", { name: label.continueWithoutKpved });
          expect(removal.getAttribute("aria-checked")).toBe("true");
        } finally {
          focusManager.setFocused(undefined);
        }
      }
    }
    await user.click(screen.getByRole("button", { name: label.saveDecision }));
    await screen.findByText(label.decisions.correct);
    expect(writes).toEqual([{ ...scope, rowNumber: 3, kind: "correct", operationKey: expect.any(String),
      reason: "Checked against workbook", statement: forecastResolutionStatement,
      ...(action === "remove" ? { confirmedClearKpved: true } : {}), line: { ...original,
        description: sourcePresent ? original.description : `${original.description} updated`,
        kpvedCode: action === "replace" ? replacement.approvedSource : null, kpvedEntryId: action === "replace" ? replacement.id : null } }]);
  });

  it("does not request protected draft rows after another reviewer is returned", async () => {
    const api = stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${versionPath}/preview`]: { body: { ...preview, reviewer: { ...scope, expectedAccountId: id(8) } } },
    });
    renderRoute(`${route}/${versionId}`, { locale: "ru" });
    await screen.findByText(ru.forecastAdmin.forbidden);
    expect(screen.queryByRole("button", { name: ru.forecastAdmin.publishVersion })).toBeNull();
    expect(api.mock.calls.some(([url]) => String(url).includes(`${versionPath}/rows`))).toBe(false);
  });
});
