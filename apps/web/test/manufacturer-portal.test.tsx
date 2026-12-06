import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { catalogDownloadContext, type ManufacturerPortal } from "@imbc/contracts";
import en from "../messages/en.json";
import kk from "../messages/kk.json";
import { problem, stubApi } from "./support/api";
import { mockSmallScreen } from "./support/media";
import { overview } from "./support/profile-fixtures";
import { renderRoute } from "./support/render";
const accountId = "00000000-0000-4000-8000-000000000001",
  organizationId = "00000000-0000-4000-8000-000000000002",
  profileId = "00000000-0000-4000-8000-000000000003";
const portal: ManufacturerPortal = {
  accountId,
  organizationId,
  profileId,
  organizationName: "Synthetic Works",
  bin: null,
  lifecycle: "draft",
  published: false,
  visibleToOperators: false,
  expanded: false,
  currentNdaAccepted: false,
  tier: null,
  surveyed: false,
  agarProgramme: null,
  lastConfirmedAt: null,
  updatedAt: "2026-11-01T07:00:00.000Z",
  submittedAt: null,
  verifiedAt: null,
  asOfDate: "2026-11-02",
  certificates: [],
  remarks: [],
  history: [],
};
function stub(value: ManufacturerPortal) {
  return stubApi({
    "GET /api/auth/me": {
      body: {
        user: {
          id: accountId,
          organizationId,
          role: "manufacturer",
          organizationType: "manufacturer",
          locale: "en",
          email: "synthetic@qa.local",
        },
        gates: { mfa: true, responsibility: true },
        manufacturerProfilePublished: value.published,
        manufacturerExtendedAccess: value.expanded,
      },
    },
    "GET /api/v1/profiles/own/portal": { body: value },
    "GET /api/v1/profiles/own/portal/preview": {
      body: {
        accountId,
        organizationId,
        profileId,
        published: value.published,
        organizationName: value.organizationName,
        bin: value.bin,
        sections: {},
      },
    },
    "GET /api/v1/profiles/own/sections": {
      body: overview({ profileId, profileStatus: value.published ? "verified" : "draft", completenessPct: 42 }),
    },
    "GET /api/v1/inquiries/badge": { body: { unreadRepliedCount: 0 } },
  });
}
describe("MFR-01 · own lifecycle and protected development", () => {
  it("shows the actual company and all seven own section links without published KPIs", async () => {
    mockSmallScreen(false);
    stub(portal);
    renderRoute("/manufacturer/overview", { locale: "en" });
    await screen.findByRole("heading", { name: "Synthetic Works" });
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("42");
    const main = document.querySelector('[data-screen="MFR-01"]')!;
    expect(main.querySelectorAll('a[data-fa="manufacturer-section"]')).toHaveLength(7);
    expect(main.querySelector(".requests-kpis")).toBeNull();
    fireEvent.click(within(main as HTMLElement).getByRole("link", { name: "Preview company page" }));
    expect(await screen.findByText("Preview mode: your profile is awaiting publication")).toBeTruthy();
    expect(document.querySelector('[data-screen="MFR-PREVIEW"]')?.textContent).toContain("Synthetic Works");
  });
  it("P2-12: a returned profile shows «Needs revision» as its state and the earlier publication as a separate note", async () => {
    stub({ ...portal, published: true, visibleToOperators: true, lifecycle: "needs_revision",
      remarks: [{ kind: "contacts", comment: "Synthetic correction" }] });
    renderRoute("/manufacturer/overview", { locale: "en" });
    const status = await statusCard();
    expect(within(status).getByText(en.manufacturerPortal.state.needs_revision)).toBeTruthy();
    expect(within(status).queryByText(en.manufacturerPortal.published)).toBeNull();
    expect(within(status).getByText(en.manufacturerPortal.publishedEarlierNotice)).toBeTruthy();
    expect(within(status).getByRole("link", { name: en.manufacturerPortal.fixRemarks })).toBeTruthy();
    expect(screen.getByText(/Synthetic correction/)).toBeTruthy();
  });
  it("keeps the last publication separate from a returned review and hides unrelated development data on a direct link", async () => {
    mockSmallScreen(true);
    const api = stub({
      ...portal,
      published: true,
      visibleToOperators: true,
      lifecycle: "needs_revision",
      remarks: [{ kind: "contacts", comment: "Synthetic correction" }],
    });
    renderRoute("/manufacturer/development", { locale: "en" });
    expect((await screen.findByRole("link", { name: "Back to overview" })).getAttribute("href")).toBe(
      "/manufacturer/overview",
    );
    expect(
      api.mock.calls.filter(([url]) => String(url).includes("agar-cdp") || String(url).includes("site-survey")),
    ).toEqual([]);
  });
});

it("IMBC-11: a verified profile that operators do not see yet is not called published and gives no check details", async () => {
  mockSmallScreen(false);
  stubVisibility(false);
  renderRoute("/manufacturer/overview", { locale: "en" });
  const m = en.manufacturerPortal;
  const status = await statusCard();
  expect(await within(status).findByText(m.verifiedHiddenNotice)).toBeTruthy();
  expect(within(status).getByText(m.verifiedHidden)).toBeTruthy();
  expect(within(status).queryByText(m.published)).toBeNull();
  expect(status.textContent).not.toMatch(/\b(diligence|adata|red|amber|green)\b/i);
  fireEvent.click(within(status).getByRole("link", { name: m.viewAsOperator }));
  expect(await screen.findByText(m.previewHidden)).toBeTruthy();
});
it("IMBC-11: a profile in the operator catalogue is published", async () => {
  mockSmallScreen(false);
  stubVisibility(true);
  renderRoute("/manufacturer/overview", { locale: "en" });
  const m = en.manufacturerPortal;
  const status = await statusCard();
  expect(await within(status).findByText(m.published)).toBeTruthy();
  expect(within(status).queryByText(m.verifiedHiddenNotice)).toBeNull();
});
it("shows the expert's Tier 3 in both manufacturer overview indicators", async () => {
  mockSmallScreen(false);
  stub({ ...portal, published:true, visibleToOperators:true, expanded:true, lifecycle:"verified", tier:"tier_3" });
  renderRoute("/manufacturer/overview", {locale:"en"});
  await waitFor(() => expect(screen.getAllByText("Tier 3")).toHaveLength(2));
  expect(screen.queryByText("Tier 1")).toBeNull();
});
async function statusCard() {
  return waitFor(() => {
    const card = document.querySelector<HTMLElement>("[data-manufacturer-status]");
    expect(card).not.toBeNull();
    return card!;
  });
}
function stubVisibility(visibleToOperators: boolean) {
  const api = stub({ ...portal, published: true, visibleToOperators, expanded: true, lifecycle: "verified", tier: "tier_1" });
  return api;
}

it("renewing the Class F NDA keeps own development available; the agreement is reached from the protected sections", async () => {
  mockSmallScreen(false);
  const api = stub({ ...portal, published: true, visibleToOperators: true, expanded: true, lifecycle: "verified" });
  renderRoute("/manufacturer/development", { locale: "en" });
  await waitFor(() => expect(document.querySelector('[data-screen="MFR-DEVELOPMENT"]')).toBeTruthy());
  // MFR-DEVELOPMENT as in the prototype: no NDA link above the page; «Demand forecast» stays in the menu.
  expect(screen.queryByRole("link", { name: "Review the NDA" })).toBeNull();
  expect(screen.getAllByRole("link").some((link) => link.getAttribute("href") === "/manufacturer/forecast")).toBe(true);
  expect(api.mock.calls.some(([url]) => String(url).includes("site-survey"))).toBe(true);
  expect(api.mock.calls.some(([url]) => String(url).includes("/api/v1/forecast"))).toBe(false);
});

it("submits a site request only on confirmation and refreshes the scoped list", async () => {
  const v: ManufacturerPortal = {
    ...portal,
    published: true,
    visibleToOperators: true,
    expanded: true,
    lifecycle: "verified",
    currentNdaAccepted: true,
    tier: "tier_1",
  };
  const renewed = {
    id: "00000000-0000-4000-8000-000000000009",
    profileId,
    organizationId,
    organizationName: v.organizationName,
    requestedBy: accountId,
    requestedAt: "2026-11-02T10:00:00.000000Z",
  };
  let submitted = false,
    operationKey: string | null = null;
  const me = {
    user: {
      id: accountId,
      organizationId,
      role: "manufacturer",
      organizationType: "manufacturer",
      locale: "en",
      email: "synthetic@qa.local",
    },
    gates: { mfa: true, responsibility: true },
    manufacturerExtendedAccess: true,
    manufacturerProfilePublished: true,
  };
  const view = {
    accountId,
    profileId,
    organizationId,
    state: "active",
    anchorOn: "2026-11-02",
    currentQuarterOn: "2026-11-02",
    responseDueOn: null,
    outdatedByCertificate: false,
    missedQuarters: 0,
    generation: "1",
    version: 1,
    confirmedSections: [],
    updatedAt: renewed.requestedAt,
    canConfirm: false,
  };
  stubApi({
    "GET /api/auth/me": { body: me },
    "GET /api/v1/profiles/own/portal": { body: v },
    "GET /api/v1/inquiries/badge": { body: { unreadRepliedCount: 0 } },
    "GET /api/v1/profiles/own/sections/products/verified/agar-choices": {
      body: {
        reviewer: { expectedAccountId: accountId, expectedOrganizationId: organizationId },
        profileId,
        revisionId: renewed.id,
        mainRevisionId: renewed.id,
        items: [],
      },
    },
    "GET /api/v1/profiles/own/agar-cdp-statuses": { body: { profileId, items: [], total: 0, offset: 0, limit: 25 } },
    "GET /api/v1/profiles/own/freshness": { body: view },
    "GET /api/v1/profiles/own/freshness/history": { body: { items: [], total: 0 } },
    ["GET /api/v1/profiles/" + profileId + "/site-survey-requests"]: () =>
      Response.json({ total: submitted ? 1 : 0, offset: 0, limit: 1, items: submitted ? [{ ...renewed, outcome: null }] : [] }),
    ["GET /api/v1/profiles/" + profileId + "/site-survey-requests/sites"]: {
      body: {
        profileId,
        sites: [
          { siteId: profileId, revisionId: renewed.id, address: "North workshop", city: null },
          { siteId: renewed.id, revisionId: renewed.id, address: "South workshop", city: null },
        ],
      },
    },
    ["POST /api/v1/profiles/" + profileId + "/site-survey-requests"]: (_url, init) => {
      operationKey = new Headers(init?.headers).get("Idempotency-Key");
      expect(new Headers(init?.headers).get("x-imbc-catalog-context")).toBe(
        catalogDownloadContext({
          id: accountId,
          organizationId,
          role: "manufacturer",
          organizationType: "manufacturer",
        }),
      );
      expect(JSON.parse(String(init?.body))).toEqual({ site: { siteId: renewed.id, revisionId: renewed.id } });
      submitted = true;
      return Response.json(renewed);
    },
  });
  mockSmallScreen(false);
  const { user } = renderRoute("/manufacturer/development", { locale: "en" });
  await user.click(await screen.findByRole("button", { name: "Request a site inspection" }));
  expect(submitted).toBe(false);
  let dialog = within(await screen.findByRole("dialog"));
  expect((dialog.getByRole("button", { name: "Send inquiry" }) as HTMLButtonElement).disabled).toBe(true);
  // Prototype `mfr-survey-request`: the question as the title and the visit hint as the text.
  expect(dialog.getByRole("heading", { name: en.manufacturerPortal.development.surveyConfirm })).toBeTruthy();
  expect(dialog.getByText(en.manufacturerPortal.development.surveyHint)).toBeTruthy();
  // P2-07: an explicit «Cancel» closes the dialog without a request.
  await dialog.findByRole("button", { name: "Production site" });
  await user.click(dialog.getByRole("button", { name: en.portal.ui.cancel }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(submitted).toBe(false);
  await user.click(screen.getByRole("button", { name: "Request a site inspection" }));
  dialog = within(await screen.findByRole("dialog"));
  // P2-07, SYS-01: the site is chosen with the shared portal Choice (not a native <select>), by mouse or keyboard.
  const site = await dialog.findByRole("button", { name: "Production site" });
  expect(site.getAttribute("aria-haspopup")).toBe("listbox");
  await user.click(site);
  await user.click(await screen.findByRole("option", { name: "South workshop" }));
  expect(site.textContent).toContain("South workshop");
  await user.click(dialog.getByRole("button", { name: "Send inquiry" }));
  await waitFor(() => expect(submitted).toBe(true));
  await waitFor(() => expect(within(document.getElementById("sonner-toast")!).getByText(en.manufacturerPortal.development.surveyNotice)).toBeTruthy());
  await waitFor(() =>
    expect(document.querySelector(".mfr-dev-survey time")?.getAttribute("datetime")).toBe(renewed.requestedAt),
  );
  expect(submitted).toBe(true);
  expect(operationKey).toMatch(/^[0-9a-f-]{36}$/);
  expect(screen.queryByRole("button", { name: "Request a site inspection" })).toBeNull();
});

it("IMBC-25: without verified products the AGAR card explains what to do instead of a load error", async () => {
  const v: ManufacturerPortal = {
    ...portal,
    published: true,
    visibleToOperators: true,
    expanded: true,
    lifecycle: "verified",
    currentNdaAccepted: true,
    tier: "tier_1",
  };
  const unavailable = problem(409, "section_unavailable") as (url: URL, init?: RequestInit) => Response;
  const choices = vi.fn(unavailable);
  stubApi({
    "GET /api/auth/me": {
      body: {
        user: { id: accountId, organizationId, role: "manufacturer", organizationType: "manufacturer", locale: "kk", email: "synthetic@qa.local" },
        gates: { mfa: true, responsibility: true },
        manufacturerExtendedAccess: true,
        manufacturerProfilePublished: true,
      },
    },
    "GET /api/v1/profiles/own/portal": { body: v },
    "GET /api/v1/inquiries/badge": { body: { unreadRepliedCount: 0 } },
    "GET /api/v1/profiles/own/sections/products/verified/agar-choices": choices,
    "GET /api/v1/profiles/own/agar-cdp-statuses": { body: { profileId, items: [], total: 0, offset: 0, limit: 25 } },
    ["GET /api/v1/profiles/" + profileId + "/site-survey-requests"]: { body: { total: 0, offset: 0, limit: 3, items: [] } },
  });
  mockSmallScreen(false);
  renderRoute("/manufacturer/development", { locale: "kk" });
  const d = kk.manufacturerPortal.development;
  const title = await screen.findByText(d.noVerifiedProducts);
  const card = title.closest("section.imbc-card") as HTMLElement;
  expect(within(card).getByRole("heading", { name: d.agar })).toBeTruthy();
  expect(within(card).getByText(d.noVerifiedProductsHint)).toBeTruthy();
  expect(within(card).getByRole("link", { name: d.openProducts }).getAttribute("href")).toBe("/profile/products");
  expect(within(card).queryByRole("alert")).toBeNull();
  expect(within(card).queryByText(kk.portal.shell.loadError)).toBeNull();
  expect(choices).toHaveBeenCalled();
});

it("P1-11: after a reload «Развитие» shows how the SME closed the latest request, its visit date, and offers a new request", async () => {
  const v: ManufacturerPortal = {
    ...portal,
    published: true,
    visibleToOperators: true,
    expanded: true,
    lifecycle: "verified",
    currentNdaAccepted: true,
    tier: "tier_1",
  };
  let outcome: { result: "yes" | "no"; visitStartedOn: string; visitEndedOn: null; expiresOn?: string | null; completedAt: string } | null = null;
  const fresh = {
    accountId, profileId, organizationId, state: "active", anchorOn: "2026-12-02", currentQuarterOn: "2026-12-02",
    responseDueOn: null, outdatedByCertificate: false, missedQuarters: 0, generation: "2", version: 2,
    confirmedSections: [], updatedAt: "2026-12-02T08:00:00.000000Z", canConfirm: false,
  };
  const stateOf = (view: typeof fresh) => {
    const state: Partial<typeof fresh> = { ...view };
    delete state.accountId;
    delete state.canConfirm;
    return state;
  };
  const urls: string[] = [];
  stubApi({
    "GET /api/auth/me": {
      body: {
        user: { id: accountId, organizationId, role: "manufacturer", organizationType: "manufacturer", locale: "en", email: "synthetic@qa.local" },
        gates: { mfa: true, responsibility: true },
        manufacturerExtendedAccess: true,
        manufacturerProfilePublished: true,
      },
    },
    "GET /api/v1/profiles/own/portal": () => Response.json(v),
    "GET /api/v1/inquiries/badge": { body: { unreadRepliedCount: 0 } },
    "GET /api/v1/profiles/own/sections/products/verified/agar-choices": problem(409, "section_unavailable"),
    "GET /api/v1/profiles/own/agar-cdp-statuses": { body: { profileId, items: [], total: 0, offset: 0, limit: 25 } },
    "GET /api/v1/profiles/own/freshness": { body: fresh },
    // P2-14: one confirmation writes the act and the restarted quarter in one transaction — one line is shown.
    "GET /api/v1/profiles/own/freshness/history": {
      body: {
        total: 2,
        items: [
          { id: "00000000-0000-4000-8000-000000000031", actorId: accountId, at: "2026-12-02T08:00:00.000000Z", action: "profile.freshness.confirmed", before: stateOf(fresh), after: stateOf(fresh) },
          { id: "00000000-0000-4000-8000-000000000032", actorId: accountId, at: "2026-12-02T08:00:00.000000Z", action: "profile.update.confirmation", before: stateOf(fresh), after: stateOf(fresh) },
        ],
      },
    },
    ["GET /api/v1/profiles/" + profileId + "/site-survey-requests"]: (url) => {
      urls.push(url.search);
      return Response.json({
        total: 1,
        offset: 0,
        limit: 1,
        items: [
          {
            id: "00000000-0000-4000-8000-000000000019",
            profileId,
            organizationId,
            organizationName: v.organizationName,
            requestedBy: accountId,
            requestedAt: "2026-11-20T10:00:00.000000Z",
            outcome,
          },
        ],
      });
    },
  });
  mockSmallScreen(false);
  renderRoute("/manufacturer/development", { locale: "en" });
  const d = en.manufacturerPortal.development;
  const card = (await screen.findByRole("heading", { name: d.survey })).closest("section.imbc-card") as HTMLElement;
  expect(await within(card).findByText(d.sent, { selector: ".badge" })).toBeTruthy();
  expect(within(card).queryByRole("button", { name: d.surveyRequest })).toBeNull();
  expect(urls[0]).toContain("order=desc");
  cleanup();
  outcome = { result: "no", visitStartedOn: "2026-11-25", visitEndedOn: null, completedAt: "2026-11-26T09:00:00.000000Z" };
  renderRoute("/manufacturer/development", { locale: "en" });
  const after = (await screen.findByRole("heading", { name: d.survey })).closest("section.imbc-card") as HTMLElement;
  expect(await within(after).findByText(d.surveyUnconfirmed)).toBeTruthy();
  expect(within(after).queryByText(d.sent, { selector: ".badge" })).toBeNull();
  // Wave 2 (P1-11 retest): no «Запрос отправлен» is left over as the date label of a closed request.
  expect(within(after).queryByText(d.sent)).toBeNull();
  expect(after.querySelector('time[datetime="2026-11-20T10:00:00.000000Z"]')).toBeNull();
  expect(within(after).getByText(d.surveyPrevious)).toBeTruthy();
  expect(after.querySelector('time[datetime="2026-11-25"]')).toBeTruthy();
  expect(within(after).queryByText(en.smeField.validity)).toBeNull();
  expect(within(after).getByRole("button", { name: d.surveyRequest })).toBeTruthy();
  // B-32: «Запросить обследование» — простое окно 520 px с единым подвалом: «Отмена» слева, отправка справа.
  fireEvent.click(within(after).getByRole("button", { name: d.surveyRequest }));
  const request = await screen.findByRole("dialog", { name: d.surveyConfirm });
  expect(request.classList.contains("final-dialog-simple")).toBe(true);
  expect([...request.querySelectorAll(":scope > footer button")].map((button) => button.textContent?.trim())).toEqual([
    en.portal.ui.cancel,
    d.send,
  ]);
  fireEvent.click(within(request).getByRole("button", { name: en.portal.ui.cancel }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: d.surveyConfirm })).toBeNull());
  // A positive result shows its validity: a date, or «No expiry».
  for (const expiresOn of ["2027-11-25", null]) {
    cleanup();
    outcome = { result: "yes", visitStartedOn: "2026-11-25", visitEndedOn: null, expiresOn, completedAt: "2026-11-26T09:00:00.000000Z" };
    v.surveyed = true;
    renderRoute("/manufacturer/development", { locale: "en" });
    const positive = (await screen.findByRole("heading", { name: d.survey })).closest("section.imbc-card") as HTMLElement;
    expect(await within(positive).findByText(d.surveyConfirmed)).toBeTruthy();
    expect(within(positive).queryByText(d.sent)).toBeNull();
    expect(within(positive).getByText(en.smeField.validity)).toBeTruthy();
    if (expiresOn) expect(positive.querySelector('time[datetime="2027-11-25"]')).toBeTruthy();
    else expect(within(positive).getByText(en.smeField.indefinite)).toBeTruthy();
  }
  const history = (await screen.findByRole("heading", { name: d.freshHistory })).closest("section.imbc-card") as HTMLElement;
  await waitFor(() => expect(history.querySelectorAll(".mfr-dev-record")).toHaveLength(1));
});

it("SYS-07: «Подтвердить актуальность» — тост общего ToastStack, карточка и история сразу, одно нажатие — один запрос", async () => {
  const v: ManufacturerPortal = {
    ...portal, published: true, visibleToOperators: true, expanded: true, lifecycle: "verified", currentNdaAccepted: true,
    tier: "tier_1", lastConfirmedAt: "2026-12-05T20:56:54.000000Z",
  };
  const base = {
    profileId, organizationId, state: "active", anchorOn: "2026-12-06", currentQuarterOn: "2026-12-06",
    responseDueOn: null, outdatedByCertificate: false, missedQuarters: 0, confirmedSections: [],
  };
  let version = 5;
  const view = () => ({ ...base, accountId, generation: String(version), version, updatedAt: "2026-12-06T11:35:09.000000Z", canConfirm: true });
  const stateOf = (n: number) => ({ ...base, generation: String(n), version: n, updatedAt: "2026-12-06T11:35:09.000000Z" });
  // Два настоящих подтверждения одного дня по Алматы (01:56 и 16:35, версии 4→5 и 5→6), как у manufacturer2 на стенде 06.12.
  const rows = [{ id: "00000000-0000-4000-8000-000000000041", actorId: accountId, at: "2026-12-05T20:56:54.000000Z", action: "profile.update.confirmation", before: stateOf(4), after: stateOf(5) }];
  let release: () => void = () => {};
  const posts: unknown[] = [];
  stubApi({
    "GET /api/auth/me": {
      body: {
        user: { id: accountId, organizationId, role: "manufacturer", organizationType: "manufacturer", locale: "en", email: "synthetic@qa.local" },
        gates: { mfa: true, responsibility: true }, manufacturerExtendedAccess: true, manufacturerProfilePublished: true,
      },
    },
    "GET /api/v1/profiles/own/portal": () => Response.json(v),
    "GET /api/v1/inquiries/badge": { body: { unreadRepliedCount: 0 } },
    "GET /api/v1/profiles/own/sections/products/verified/agar-choices": problem(409, "section_unavailable"),
    "GET /api/v1/profiles/own/agar-cdp-statuses": { body: { profileId, items: [], total: 0, offset: 0, limit: 25 } },
    ["GET /api/v1/profiles/" + profileId + "/site-survey-requests"]: { body: { total: 0, offset: 0, limit: 1, items: [] } },
    "GET /api/v1/profiles/own/freshness": () => Response.json(view()),
    "GET /api/v1/profiles/own/freshness/history": () => Response.json({ total: rows.length, items: rows }),
    "POST /api/v1/profiles/own/freshness/confirm": async (_url, init) => {
      posts.push(JSON.parse(String(init?.body)));
      await new Promise<void>((resolve) => (release = resolve));
      rows.unshift({ id: "00000000-0000-4000-8000-000000000042", actorId: accountId, at: "2026-12-06T11:35:09.000000Z", action: "profile.update.confirmation", before: stateOf(5), after: stateOf(6) });
      version = 6;
      return Response.json({ operationId: "00000000-0000-4000-8000-000000000043", profileId, kind: "quarter", sectionKind: null, confirmedAt: "2026-12-06T11:35:09.000000Z", state: stateOf(6) });
    },
  });
  mockSmallScreen(false);
  renderRoute("/manufacturer/development", { locale: "en" });
  const d = en.manufacturerPortal.development;
  const card = (await screen.findByRole("heading", { name: d.freshness })).closest("section") as HTMLElement;
  const button = await within(card).findByRole("button", { name: d.freshConfirm });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
  fireEvent.click(button);
  // Запрос в пути: кнопка выключена, второе нажатие нового запроса не создаёт.
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(true));
  fireEvent.click(button);
  release();
  const stack = document.getElementById("sonner-toast")!;
  await waitFor(() => expect(within(stack).getByText(d.confirmed)).toBeTruthy());
  expect(posts).toHaveLength(1);
  // Текстового абзаца «Актуальность подтверждена» вне карточки больше нет.
  expect([...document.querySelectorAll('p[role="status"]')].some((p) => p.textContent === d.confirmed)).toBe(false);
  expect(card.querySelector("time")?.textContent).toBe("06.12.2026");
  const history = (await screen.findByRole("heading", { name: d.freshHistory })).closest("section.imbc-card") as HTMLElement;
  await waitFor(() => expect(history.querySelectorAll(".mfr-dev-record")).toHaveLength(2));
  // Две строки одного дня различаются временем по Алматы.
  expect([...history.querySelectorAll(".mfr-dev-record time")].map((time) => time.textContent)).toEqual(["06.12.2026, 16:35", "06.12.2026, 01:56"]);
});

it("IMBC-25: «Запросить AGAR» sends at once with the prototype toast; a failed attempt retries with the same key", async () => {
  const v: ManufacturerPortal = {
    ...portal, published: true, visibleToOperators: true, expanded: true, lifecycle: "verified", currentNdaAccepted: true, tier: "tier_1",
  };
  const product = "00000000-0000-4000-8000-000000000051",
    revision = "00000000-0000-4000-8000-000000000052",
    token = "b".repeat(64);
  const reviewer = { expectedAccountId: accountId, expectedOrganizationId: organizationId };
  const posts: (string | null)[] = [];
  let recorded = false;
  stubApi({
    "GET /api/auth/me": {
      body: {
        user: { id: accountId, organizationId, role: "manufacturer", organizationType: "manufacturer", locale: "en", email: "synthetic@qa.local" },
        gates: { mfa: true, responsibility: true }, manufacturerExtendedAccess: true, manufacturerProfilePublished: true,
      },
    },
    "GET /api/v1/profiles/own/portal": { body: v },
    "GET /api/v1/inquiries/badge": { body: { unreadRepliedCount: 0 } },
    "GET /api/v1/profiles/own/sections/products/verified/agar-choices": {
      body: { reviewer, profileId, revisionId: revision, mainRevisionId: revision,
        items: [{ productLineIdentityId: product, nameEn: "Synthetic gate valve", nameRu: null, tnVedCode: "8481808199", site: null }] },
    },
    ["GET /api/v1/profiles/own/agar-requests/" + product]: () =>
      Response.json({ reviewer, profileId, productLineIdentityId: product, status: recorded ? "already_recorded" : "eligible", eligibilityToken: recorded ? null : token }),
    ["POST /api/v1/profiles/own/agar-requests/" + product]: (_url, init) => {
      posts.push(new Headers(init?.headers).get("idempotency-key"));
      if (posts.length === 1) return Response.json({ code: "temporarily_unavailable" }, { status: 503 });
      recorded = true;
      return Response.json({ id: "00000000-0000-4000-8000-000000000053", profileId, productLineIdentityId: product, kind: "agar", status: "requested", disposition: "created" });
    },
    "GET /api/v1/profiles/own/agar-cdp-statuses": { body: { profileId, items: [], total: 0, offset: 0, limit: 25 } },
    "GET /api/v1/profiles/own/freshness": problem(503, "temporarily_unavailable"),
    "GET /api/v1/profiles/own/freshness/history": { body: { items: [], total: 0 } },
    ["GET /api/v1/profiles/" + profileId + "/site-survey-requests"]: { body: { total: 0, offset: 0, limit: 1, items: [] } },
  });
  mockSmallScreen(false);
  renderRoute("/manufacturer/development", { locale: "en" });
  const d = en.manufacturerPortal.development;
  const button = await screen.findByRole("button", { name: d.agarRequest });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
  // No confirmation window: the request leaves on the press.
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(document.querySelector("section.final-dialog")).toBeNull();
  const stack = document.getElementById("sonner-toast")!;
  await waitFor(() => expect(within(stack).getByText(en.agarRequests.cannotSend)).toBeTruthy());
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
  await waitFor(() => expect(within(stack).getByText(d.agarNotice)).toBeTruthy());
  expect(posts).toHaveLength(2);
  expect(posts[1]).toBe(posts[0]);
});
