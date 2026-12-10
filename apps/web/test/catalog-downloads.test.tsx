import { CATALOG_DOWNLOAD_CONTEXT_HEADER, catalogInternalCompanySchema, catalogPublicCompanySchema, SECTION_KINDS, type CompanyPage } from "@imbc/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { meKey, type Me } from "@/lib/session";
import { routes } from "@/router";

import en from "../messages/en.json";
import { problem, stubApi } from "./support/api";
import { renderRoute } from "./support/render";

const text = en.catalogDownload;
// Кнопка PDF в шапке профиля компании (OPR-13): подпись из `portal.company`, не из `catalogDownload`.
const pdfLabel = en.portal.company.downloadPdf;
const person = "00000000-0000-4000-8000-000000000001";
const org = "00000000-0000-4000-8000-000000000002";
const profile = "00000000-0000-4000-8000-000000000010";
const other = "00000000-0000-4000-8000-000000000011";
const companyPath = (id = profile) => `/companies/${id}`;
const companyApi = (id = profile) => `/api/v1/catalog${companyPath(id)}`;
const pdfApi = (id = profile) => `${companyApi(id)}/pdf`;
const exportApi = "/api/v1/catalog/exports";
const previewApi = `${exportApi}/preview`;
const exportLabel = en.portal.catalogue.export;
const dialogText = en.portal.catalogue.exportDialog;
// Предпросмотр выгрузки (OPR-14): счётчики диалога; сам файл формирует POST /exports.
const preview = (basis: "visible_verified_products" | "internal_matched_profiles_verified_products" = "visible_verified_products") => ({
  body: { contractVersion: 2, rowCount: 3, profileCount: 2, snapshotTime: "2026-11-18T10:00:00.000Z", selectionBasis: basis },
});
const pdf = "application/pdf";
const csv = "text/csv; charset=utf-8";
const xlsx = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const create = vi.fn(() => "blob:local-test");
const revoke = vi.fn();
let saved: string[];
const isDisabled = (button: HTMLElement) =>
  button.hasAttribute("disabled") || button.getAttribute("aria-disabled") === "true";
const searchPage = (name: string) => ({
  items: [{ ...company(), nameEn: name, nameRu: name, certificateTypes: [], siteSurveyed: false }],
  total: 1, page: 1, pageSize: 25,
});

function me(
  role: Me["user"]["role"],
  organizationType: Me["user"]["organizationType"] = role === "operator" ||
  role === "observer" ||
  role === "manufacturer"
    ? role
    : "imbc",
): Me {
  return {
    user: {
      id: person,
      email: "user@imbc.local",
      fullName: null,
      role,
      organizationId: org,
      organizationType,
      locale: "en",
    },
    gates: { mfa: true, responsibility: true },
    homePath: "/dashboard",
  };
}

function company(id = profile): CompanyPage {
  return {
    profileId: id,
    bin: "240100000001",
    nameEn: "Fixture company",
    nameRu: "Компания",
    region: "KZ-ATY",
    commodityGroups: [],
    tnvedCodes: [],
    mainTnved: null,
    headcountTotal: null,
    certificates: [],
    siteSurveyed: false,
    tier: "tier_1",
    unifiedRegister: false,
    worksWithCount: 0,
    updateStatus: "active",
    pendingChanges: false,
    verifiedAt: "2026-11-11T20:00:00Z",
    companyPhone: null,
    companyEmail: null,
  };
}

const attachment = (name: string, media: string) =>
  new Response(new Uint8Array([1, 2, 3]), {
    headers: {
      "content-type": media,
      "content-disposition": `attachment; filename="${name}"`,
    },
  });
const publicV2 = () =>
  catalogPublicCompanySchema.parse({
    ...company(),
    contractVersion: 2,
    view: "public",
    legalName: "Fixture legal name",
    suppliedNameEn: null,
    profileRegisteredAt: "2026-11-18T00:00:00.000Z",
    regions: ["KZ-ATY"],
    diligence: { checkedOn: "2026-11-15", enhancedDone: true },
    verifiedSections: {
      main_information: {
        legalInformation: {
          legalName: "Fixture legal name",
          alternativeName: null,
          legalForm: "LLP",
          directorFullName: null,
          stateRegisteredOn: null,
          legalAddress: "Fixture legal address",
          founders: [],
          oked: [],
        },
        website: null,
        companyPhone: null,
        contactEmail: null,
        registry: { registered: true, firstInclusionOn: null },
        regions: [],
        sites: [
          { identityId: other, address: "Fixture site address", city: null, regionId: null, regionCode: "KZ-ATY" },
        ],
      },
      contacts: {
        contacts: [
          {
            fullName: "Allowed business contact",
            position: null,
            email: "business@example.local",
            phone: null,
            roleId: null,
            role: null,
          },
        ],
      },
      personnel: {
        managersCount: 22,
        engineersCount: null,
        productionWorkersCount: null,
        nonresidentCount: null,
        totalHeadcount: 25,
        organisationCharts: [],
        cvs: [],
      },
      products: {
        lines: [
          {
            identityId: profile,
            source: "manual",
            nameEn: "Fixture verified product",
            nameRu: null,
            commodityTypeId: null,
            tnVedCode: null,
            tnVedEntryId: null,
            kpved: [],
            capacityQuantity: null,
            capacityUnitId: null,
            capacityText: null,
            inCountryValueShare: null,
            enstruCode: null,
            enstruName: null,
            unifiedRegisterRegistrationNumber: null,
            unifiedRegisterActive: null,
            unifiedRegisterIncludedOn: null,
            productionSiteIdentityId: other,
            note: null,
            certificateIdentityIds: [],
          },
        ],
        selectedReferences: { commodityTypes: [], tnVed: [], kpved: [], units: [] },
        extract: null,
      },
      production: {
        areaSqm: "101.1234",
        workshopCount: 12,
        utilisationPercent: null,
        processes: [],
        photos: [],
        equipment: [
          { name: "Fixture equipment", typeId: null, quantity: 1, productIdentityIds: [], type: null, photo: null },
        ],
      },
      certificates: {
        certificates: [
          {
            identityId: profile,
            group: "company",
            certificateType: null,
            customTypeName: "Fixture certificate",
            notHeld: false,
            number: "cert-001",
            issuingBody: null,
            issuedOn: null,
            expiresOn: null,
            verified: true,
            validity: "valid",
            file: null,
          },
        ],
      },
      documents: {
        documents: [
          {
            identityId: other,
            documentType: null,
            customName: "Fixture document",
            verified: true,
            file: {
              fileId: other,
              versionId: profile,
              versionNumber: 2,
              originalName: "fixture-doc.pdf",
              byteSize: 20,
              mediaType: pdf,
              contentAvailable: true,
              canDownload: true,
            },
          },
          {
            identityId: profile,
            documentType: null,
            customName: "Fixture unavailable document",
            verified: true,
            file: {
              fileId: profile,
              versionId: null,
              versionNumber: null,
              originalName: "no-access.pdf",
              byteSize: null,
              mediaType: null,
              contentAvailable: false,
              canDownload: false,
            },
          },
        ],
      },
    },
  });
const catalog = {
  "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 25 } },
  "GET /api/v1/dashboard": {
    body: {
      total: 0,
      byRegion: [],
      byCommodityGroup: [],
      siteSurveyed: 0,
      unifiedRegister: 0,
      updateStatus: { active: 0, outdated: 0, unresponsive: 0 },
      tier: { tier_1: 0, tier_2: 0 },
    },
  },
};
/** «Выгрузить» → диалог → формат → «Сформировать файл» (вместо прежнего меню CSV/XLSX). */
async function exportAs(user: UserEvent, format: "csv" | "xlsx") {
  await user.click(await screen.findByRole("button", { name: exportLabel }));
  const dialog = await screen.findByRole("dialog", { name: dialogText.title });
  await user.click(within(dialog).getByRole("radio", { name: format.toUpperCase() }));
  await user.click(within(dialog).getByRole("button", { name: dialogText.submit }));
}
const boundTo = (init: RequestInit | undefined, role: string, type: string) => {
  expect(new Headers(init?.headers).get(CATALOG_DOWNLOAD_CONTEXT_HEADER)).toBe(`${person}:${org}:${role}:${type}`);
  expect(init).toMatchObject({ credentials: "same-origin", cache: "no-store", redirect: "error" });
};

beforeEach(() => {
  saved = [];
  vi.stubGlobal(
    "URL",
    class TestUrl extends URL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    },
  );
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    if (this.protocol === "blob:") saved.push(this.download);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  create.mockClear();
  revoke.mockClear();
});

describe("catalog binary downloads (OPR-13, OPR-14)", () => {
  it.each([
    ["operator", "operator", "csv", csv],
    ["expert", "imbc", "xlsx", xlsx],
    ["expert", "imbc", "csv", csv],
  ] as const)("%s downloads the bound current filtered search", async (role, type, format, mime) => {
    const api = stubApi({
      ...catalog,
      "GET /api/auth/me": { body: me(role) },
      [`POST ${previewApi}`]: preview(),
      [`POST ${exportApi}`]: (_url, init) => {
        boundTo(init, role, type);
        expect(new Headers(init?.headers).get("accept-language")).toBe("en");
        expect(JSON.parse(String(init?.body))).toMatchObject({
          format,
          filters: { q: "steel", region: ["KZ-ATY"], surveyed: true, sort: "region" },
        });
        return attachment(`manufacturers-2026-11-18.${format}`, mime);
      },
    });
    const { user } = renderRoute("/catalog?q=steel&region=KZ-ATY&surveyed=true&sort=region", { locale: "en" });
    const button = await screen.findByRole("button", { name: exportLabel });
    await waitFor(() => expect(isDisabled(button)).toBe(false));
    await exportAs(user, format);
    await waitFor(() => expect(saved).toEqual([`manufacturers-2026-11-18.${format}`]));
    expect(api.mock.calls.filter(([url]) => url === exportApi)).toHaveLength(1);
    // Файл сохранён — диалог закрыт.
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([
    ["observer", "observer"],
    ["operator", "observer"],
    ["administrator", "imbc"],
  ] as const)("does not offer export to %s with organization type %s", async (role, type) => {
    const api = stubApi({ ...catalog, "GET /api/auth/me": { body: me(role, type) } });
    renderRoute("/catalog", { locale: "en" });
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/auth/me", expect.any(Object)));
    await screen.findByRole("main");
    expect(screen.queryByRole("button", { name: exportLabel })).toBeNull();
    expect(api.mock.calls.filter(([url]) => url === exportApi || url === previewApi)).toHaveLength(0);
  });

  // OP-03 (решение владельца 06.12.2026): PDF в шапке — у Наблюдателя и ГД, у Оператора — только «Запросить данные».
  it("offers the profile PDF to the operator; the header keeps «Request data» (OP-03)", async () => {
    const api = stubApi({ "GET /api/auth/me": { body: me("operator") }, [`GET ${companyApi()}`]: { body: company() } });
    renderRoute(companyPath(), { locale: "en" });
    expect((await screen.findAllByRole("button", { name: en.portal.company.requestData })).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: pdfLabel })).toBeTruthy();
    expect(api.mock.calls.filter(([url]) => url === pdfApi())).toHaveLength(0);
  });

  it.each(["observer","operator"] as const)("uses the authorized card PDF projection for %s", async (role) => {
    const api = stubApi({
      "GET /api/auth/me": { body: me(role) },
      [`GET ${companyApi()}`]: { body: company() },
      [`GET ${pdfApi()}`]: (_url, init) => {
        boundTo(init, role, role);
        return attachment("IMBC-240100000001-ru.pdf", pdf);
      },
    });
    const { user } = renderRoute(companyPath(), { locale: "en" });
    const button = await screen.findByRole("button", { name: pdfLabel });
    await waitFor(() => expect(isDisabled(button)).toBe(false));
    await user.click(button);
    await waitFor(() => expect(saved).toEqual(["IMBC-240100000001-ru.pdf"]));
    expect(api.mock.calls.filter(([url]) => url === pdfApi())).toHaveLength(1);
    expect(screen.queryByRole("button", { name: exportLabel })).toBeNull();
  });

  it("presents the observer's entire authorized v2 company card before offering its PDF", async () => {
    const projected = publicV2();
    stubApi({
      "GET /api/auth/me": { body: me("observer") },
      [`GET ${companyApi()}`]: { body: projected },
      [`GET ${pdfApi()}`]: () => attachment("company-240100000001.pdf", pdf),
      [`GET /api/v1/profiles/${profile}/portal-diligence`]: {body:{profileId:profile,access:"summary",checkedAt:"2026-11-15",enhanced:true,
        reports:[],report:null,request:null,canRequest:false,publication:{sourceVersion:null,canPublish:false}}},
    });
    const { user } = renderRoute(companyPath(), { locale: "en" });
    // Разделы профиля по прототипу: пять якорных разделов вместо семи карточек Release 2 (OPR-09).
    const company = en.portal.company;
    for (const name of [company.card.company, company.card.category, company.card.eondiris,
      company.tab.products, company.card.production, company.card.documents, company.tab.contacts])
      expect(await screen.findByRole("heading", { name, level: 2 })).toBeTruthy();
    for (const marker of [
      "Fixture legal address",
      "Allowed business contact",
      "25 total",
      "Fixture verified product",
      "Fixture equipment · 1",
      "Fixture certificate · cert-001",
      "Fixture document",
      en.portalDiligence.checked,
      en.portalDiligence.enhanced,
    ])
      expect(screen.getAllByText(marker).length).toBeGreaterThan(0);
    const fileLinks = screen
      .getAllByRole("link")
      .filter((link) => link.getAttribute("href")?.startsWith("/api/v1/files/"));
    expect(fileLinks.map((link) => link.getAttribute("href"))).toEqual([`/api/v1/files/${other}/content?version=2`]);
    expect(screen.queryByText(en.company.focalPoint)).toBeNull();
    await user.click(screen.getByRole("button", { name: pdfLabel }));
    await waitFor(() => expect(saved).toEqual(["company-240100000001.pdf"]));
  });

  it("rejects a mismatched v2 observer projection instead of displaying extra fields or a PDF button", async () => {
    stubApi({
      "GET /api/auth/me": { body: me("observer") },
      [`GET ${companyApi()}`]: {
        body: {
          ...publicV2(),
          focalPoint: {
            fullName: "Forbidden focal contact",
            position: "Staff",
            email: "focal@example.local",
            phone: "123",
          },
        },
      },
    });
    renderRoute(companyPath(), { locale: "en" });
    await screen.findByText(en.company.loadError);
    expect(screen.queryByText("Forbidden focal contact")).toBeNull();
    expect(screen.queryByRole("button", { name: pdfLabel })).toBeNull();
  });

  it("never displays a refused or mismatched company read", async () => {
    const api = stubApi({
      "GET /api/auth/me": { body: me("observer") },
      [`GET ${companyApi()}`]: problem(404, "not_found"),
      [`GET ${companyApi(other)}`]: { body: company() },
    });
    const { router } = renderRoute(companyPath(), { locale: "en" });
    await screen.findByText(en.company.notFound);
    expect(screen.queryByRole("button", { name: pdfLabel })).toBeNull();
    await act(() => router.navigate(companyPath(other)));
    await waitFor(() => expect(api.mock.calls.some(([url]) => url === companyApi(other))).toBe(true));
    await screen.findByText(en.company.notFound);
    expect(screen.queryByRole("heading", { name: company().nameEn })).toBeNull();
    expect(screen.queryByRole("button", { name: pdfLabel })).toBeNull();
    expect(api.mock.calls.filter(([url]) => String(url).endsWith("/pdf"))).toHaveLength(0);
  });

  it.each(["public", "internal card", "internal publication"] as const)("rejects a mismatched v2 %s profile id before rendering", async kind => {
    const visibleName = "Wrong company must stay private";
    const published = { ...publicV2(), nameEn: visibleName, profileId: kind === "internal card" ? profile : other };
    const card = kind === "public" ? published : catalogInternalCompanySchema.parse({
      contractVersion: 2, view: "internal", profileId: kind === "internal card" ? other : profile,
      organizationId: org, bin: published.bin, profileStatus: "verified", profileRegisteredAt: published.profileRegisteredAt,
      verifiedAt: published.verifiedAt, published,
      selectedSections: SECTION_KINDS.map(section => ({ kind: section, revisionId: null, basis: "missing", state: null, data: null })),
    });
    stubApi({
      "GET /api/auth/me": { body: me(kind === "public" ? "operator" : "expert") },
      [`GET ${companyApi()}`]: { body: card },
    });
    renderRoute(companyPath(), { locale: "en" });
    await screen.findByText(en.company.notFound);
    expect(screen.queryByText(visibleName)).toBeNull();
    expect(screen.queryByRole("button", { name: pdfLabel })).toBeNull();
  });

  it("requires a fresh read of the same card after a different account takes over", async () => {
    const next = me("observer");
    next.user.id = other;
    let switched = false;
    const api = stubApi({
      "GET /api/auth/me": () => Response.json(switched ? next : me("observer")),
      [`GET ${companyApi()}`]: () => (switched ? Response.json({}, { status: 404 }) : Response.json(company())),
    });
    const { queryClient } = renderRoute(companyPath(), { locale: "en" });
    await screen.findByRole("button", { name: pdfLabel });
    switched = true;
    await act(async () => {
      queryClient.setQueryData(meKey, next);
    });
    await screen.findByText(en.company.notFound);
    expect(screen.queryByRole("button", { name: pdfLabel })).toBeNull();
    expect(api.mock.calls.filter(([url]) => url === companyApi())).toHaveLength(2);
    expect(api.mock.calls.filter(([url]) => url === pdfApi())).toHaveLength(0);
  });

  it.each([403, 404])("hides the public card on PDF %s and rereads its shared visibility", async (status) => {
    let withdrawn = false;
    let releaseCard!: (response: Response) => void;
    const freshCard = new Promise<Response>(resolve => { releaseCard = resolve; });
    const api = stubApi({
      "GET /api/auth/me": { body: me("observer") },
      [`GET ${companyApi()}`]: () => withdrawn ? freshCard : Response.json(company()),
      [`GET ${pdfApi()}`]: () => {
        withdrawn = true;
        return Response.json({ code: status === 403 ? "forbidden" : "not_found" }, { status });
      },
    });
    const { user } = renderRoute(companyPath(), { locale: "en" });
    const button = await screen.findByRole("button", { name: pdfLabel });
    await user.click(button);
    await waitFor(() => expect(api.mock.calls.filter(([url]) => url === companyApi())).toHaveLength(2));
    expect(screen.queryByRole("heading", { name: company().nameEn })).toBeNull();
    expect(screen.queryByRole("button", { name: pdfLabel })).toBeNull();
    await act(async () => releaseCard(Response.json({}, { status: 404 })));
    await screen.findByText(en.company.notFound);
    expect(create).not.toHaveBeenCalled();
  });

  it("keeps a scope-specific export 403 local to the download control", async () => {
    const actor = me("expert");
    let attempts = 0;
    stubApi({
      ...catalog,
      "GET /api/auth/me": () => { attempts++; return Response.json(actor); },
      "GET /api/v1/catalog/search": { body: searchPage("Authorized search row") },
      [`POST ${previewApi}`]: preview("internal_matched_profiles_verified_products"),
      [`POST ${exportApi}`]: problem(403, "forbidden"),
    });
    const { user } = renderRoute("/catalog", { locale: "en" });
    await screen.findByRole("link", { name: "Authorized search row" });
    const button = screen.getByRole("button", { name: exportLabel });
    const before = attempts;
    await exportAs(user, "csv");
    expect((await screen.findByRole("alert")).textContent).toContain(text.notAvailable);
    // Отказ закрывает диалог: сообщение остаётся под кнопкой «Выгрузить».
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(isDisabled(button)).toBe(true);
    expect(screen.getByRole("link", { name: "Authorized search row" })).toBeTruthy();
    expect(attempts).toBe(before);
    expect(create).not.toHaveBeenCalled();
  });

  it.each(["csv", "pdf"] as const)("hides old content immediately on a stale %s response and confirms the new same-role owner", async format => {
    const binary = format === "csv" ? exportApi : pdfApi();
    const actor = me(format === "csv" ? "expert" : "observer");
    const next = { ...actor, user: { ...actor.user, id: other } };
    const old = "Old private display", recent = "New verified display";
    let stale = false;
    let confirmed = false;
    let refreshes = 0;
    let finishMe!: (response: Response) => void;
    const pendingMe = new Promise<Response>(resolve => { finishMe = resolve; });
    const bff = stubApi({
      ...catalog,
      "GET /api/auth/me": () => {
        if (!stale) return Response.json(actor);
        if (confirmed) return Response.json(next);
        refreshes++;
        return pendingMe;
      },
      "GET /api/v1/catalog/search": () => Response.json(searchPage(confirmed ? recent : old)),
      [`POST ${previewApi}`]: preview(),
      [`GET ${companyApi()}`]: () => Response.json({ ...company(), nameEn: confirmed ? recent : old }),
      [`${format === "csv" ? "POST" : "GET"} ${binary}`]: () => {
        stale = true;
        return Response.json({ code: format === "csv" ? "catalog_context_changed" : "session_expired" },
          { status: format === "csv" ? 409 : 401 });
      },
    });
    const { user, queryClient } = renderRoute(format === "csv" ? "/catalog" : companyPath(), { locale: "en" });
    const visible = format === "csv" ? "link" : "heading";
    const action = format === "csv" ? exportLabel : pdfLabel;
    await screen.findByRole(visible, { name: old });
    if (format === "csv") await exportAs(user, "csv");
    else await user.click(screen.getByRole("button", { name: action }));
    await waitFor(() => expect(refreshes).toBe(1));
    expect(queryClient.getQueryState(meKey)?.fetchStatus).toBe("fetching");
    expect(screen.queryByRole(visible, { name: old })).toBeNull();
    expect(screen.queryByRole("button", { name: action })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(saved).toEqual([]);
    await act(async () => { confirmed = true; finishMe(Response.json(next)); });
    await screen.findByRole(visible, { name: recent });
    expect(screen.queryByRole(visible, { name: old })).toBeNull();
    expect(bff.mock.calls.filter(([url]) => url === binary)).toHaveLength(1);
  });

  it.each([401, 409])("stops after one automatic same-owner recheck when search keeps returning %s", async status => {
    let reads = 0, rechecks = 0;
    stubApi({
      ...catalog,
      "GET /api/auth/me": () => { if (reads) rechecks++; return Response.json(me("expert")); },
      "GET /api/v1/catalog/search": () => {
        reads++;
        return Response.json({ code: status === 401 ? "session_expired" : "catalog_context_changed" }, { status });
      },
    });
    const { queryClient } = renderRoute("/catalog", { locale: "en" });
    await screen.findByRole("button", { name: en.common.retry });
    expect(queryClient.getQueryState(meKey)).toMatchObject({ status: "success", fetchStatus: "idle", isInvalidated: true });
    expect(reads).toBe(2);
    expect(rechecks).toBe(1);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button", { name: exportLabel })).toBeNull();
  });

  it("discards a finished response if the selected company changes during the download", async () => {
    let finish!: (response: Response) => void;
    let signal: AbortSignal | null | undefined;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    stubApi({
      "GET /api/auth/me": { body: me("observer") },
      [`GET ${companyApi()}`]: { body: company() },
      [`GET ${companyApi(other)}`]: { body: company(other) },
      [`GET ${pdfApi()}`]: (_url, init) => {
        signal = init?.signal;
        return pending;
      },
    });
    const { router, user } = renderRoute(companyPath(), { locale: "en" });
    const button = await screen.findByRole("button", { name: pdfLabel });
    await waitFor(() => expect(isDisabled(button)).toBe(false));
    await user.click(button);
    await screen.findByText(text.preparing);
    await act(() => router.navigate(companyPath(other)));
    const otherButton = await screen.findByRole("button", { name: pdfLabel });
    await waitFor(() => expect(isDisabled(otherButton)).toBe(false));
    await act(async () => {
      finish(attachment("company-240100000001.pdf", pdf));
      await pending;
    });
    expect(signal?.aborted).toBe(true);
    expect(saved).toEqual([]);
  });

  it.each(["filters", "actor"] as const)("discards an old export after %s change", async (changed) => {
    let finish!: (response: Response) => void;
    let signal: AbortSignal | null | undefined;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    stubApi({
      ...catalog,
      "GET /api/auth/me": { body: me("operator") },
      [`POST ${previewApi}`]: preview(),
      [`POST ${exportApi}`]: (_url, init) => {
        signal = init?.signal;
        return pending;
      },
    });
    const { user, queryClient } = renderRoute("/catalog?q=steel", { locale: "en" });
    const button = await screen.findByRole("button", { name: exportLabel });
    await waitFor(() => expect(isDisabled(button)).toBe(false));
    await exportAs(user, "csv");
    await screen.findByRole("button", { name: dialogText.submitting });
    if (changed === "filters") {
      await user.type(screen.getByPlaceholderText(en.portal.catalogue.search), " plate");
      await waitFor(() => expect(signal?.aborted).toBe(true));
    } else {
      const another = me("operator");
      another.user.id = other;
      await act(async () => {
        queryClient.setQueryData(meKey, another);
      });
    }
    await act(async () => {
      finish(attachment("manufacturers-2026-11-18.csv", csv));
      await pending;
    });
    expect(signal?.aborted).toBe(true);
    expect(saved).toEqual([]);
    // Окно не переживает смену фильтров или учётной записи (OPR-14): пока адрес не сменился, оно ждёт готовности.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  // The director has no catalogue export any more (prototype `rbac.js`), so a switch to another director is not an
  // export case; the IMBC export itself is covered by «expert downloads the bound current filtered search».
  it.each(["operator", "administrator"] as const)(
    "never reuses director rows and region facets after switching to %s",
    async (role) => {
      const next = me(role);
      next.user.id = other;
      let switched = false;
      let finishSearch!: (response: Response) => void;
      let finishRegions!: (response: Response) => void;
      const search = new Promise<Response>((resolve) => {
        finishSearch = resolve;
      });
      const regions = new Promise<Response>((resolve) => {
        finishRegions = resolve;
      });
      const row = (name: string) => ({
        ...company(),
        nameEn: name,
        nameRu: name,
        certificateTypes: [],
        siteSurveyed: false,
      });
      const data = (name: string) => ({ items: [row(name)], total: 1, page: 1, pageSize: 25 });
      const dashboard = (region: string) => ({
        ...catalog["GET /api/v1/dashboard"].body,
        byRegion: [{ region, count: 1 }],
      });
      const api = stubApi({
        "GET /api/auth/me": () => Response.json(switched ? next : me("director")),
        "GET /api/v1/catalog/search": (_url, init) => {
          expect(new Headers(init?.headers).get(CATALOG_DOWNLOAD_CONTEXT_HEADER)).toBe(
            switched ? `${other}:${org}:${role}:${next.user.organizationType}` : `${person}:${org}:director:imbc`,
          );
          return switched ? search : Response.json(data("Director-only manufacturer"));
        },
        "GET /api/v1/dashboard": () => (switched ? regions : Response.json(dashboard("Director-only region"))),
        [`POST ${previewApi}`]: preview(),
        [`POST ${exportApi}`]: () => attachment("manufacturers-2026-11-18.csv", csv),
      });
      const { user, queryClient } = renderRoute("/catalog", { locale: "en" });
      await screen.findByRole("link", { name: "Director-only manufacturer" });
      await user.click(screen.getByRole("button", { name: en.catalog.region }));
      await screen.findByText("Director-only region");
      switched = true;
      await act(async () => {
        queryClient.setQueryData(meKey, next);
      });
      await waitFor(() => expect(screen.queryAllByText("Director-only manufacturer")).toEqual([]));
      expect(screen.queryByText("Director-only region")).toBeNull();
      if (role !== "administrator") {
        const button = await screen.findByRole("button", { name: exportLabel });
        expect(isDisabled(button)).toBe(true);
        await user.click(button);
        expect(api.mock.calls.filter(([url]) => url === exportApi || url === previewApi)).toHaveLength(0);
        await act(async () => {
          finishSearch(Response.json(data("Current manufacturer")));
          finishRegions(Response.json(dashboard("Current region")));
          await Promise.all([search, regions]);
        });
        await screen.findByRole("link", { name: "Current manufacturer" });
        await waitFor(() => expect(isDisabled(button)).toBe(false));
        await user.click(screen.getByRole("button", { name: en.catalog.region }));
        await screen.findByText("Current region");
        expect(screen.queryByText("Director-only region")).toBeNull();
      } else {
        expect(screen.queryByRole("button", { name: exportLabel })).toBeNull();
        expect(api.mock.calls.filter(([url]) => String(url).startsWith("/api/v1/catalog/search"))).toHaveLength(1);
      }
      expect(saved).toEqual([]);
    },
  );

  it("does not save a search export when navigation is pending on a lazy route", async () => {
    let finishFile!: (response: Response) => void;
    const response = new Promise<Response>((resolve) => {
      finishFile = resolve;
    });
    let openRoute!: (value: { Component: () => null }) => void;
    const lazy = new Promise<{ Component: () => null }>((resolve) => {
      openRoute = resolve;
    });
    let signal: AbortSignal | null | undefined;
    stubApi({
      ...catalog,
      "GET /api/auth/me": { body: me("operator") },
      [`POST ${previewApi}`]: preview(),
      [`POST ${exportApi}`]: (_url, init) => {
        signal = init?.signal;
        return response;
      },
    });
    const { user, router } = renderRoute("/catalog", {
      locale: "en",
      routes: [
        { ...routes[0], index: false, children: [...routes[0]!.children!, { path: "pending-card", lazy: () => lazy }] },
      ],
    });
    const button = await screen.findByRole("button", { name: exportLabel });
    await waitFor(() => expect(isDisabled(button)).toBe(false));
    await exportAs(user, "csv");
    await screen.findByRole("button", { name: dialogText.submitting });
    let navigation!: Promise<void>;
    await act(async () => {
      navigation = router.navigate("/pending-card");
    });
    expect(router.state.location.pathname).toBe("/catalog");
    expect(router.state.navigation.state).toBe("loading");
    await act(async () => {
      finishFile(attachment("manufacturers-2026-11-18.csv", csv));
      await response;
    });
    expect(signal?.aborted).toBe(true);
    expect(saved).toEqual([]);
    await act(async () => {
      openRoute({ Component: () => null });
      await navigation;
    });
    expect(router.state.location.pathname).toBe("/pending-card");
  });

  it("refuses a misleading binary content type and allows retry", async () => {
    stubApi({
      "GET /api/auth/me": { body: me("observer") },
      [`GET ${companyApi()}`]: { body: company() },
      [`GET ${pdfApi()}`]: () => attachment("company-240100000001.pdf", "text/html"),
    });
    const { user } = renderRoute(companyPath(), { locale: "en" });
    const button = await screen.findByRole("button", { name: pdfLabel });
    await waitFor(() => expect(isDisabled(button)).toBe(false));
    await user.click(button);
    expect((await screen.findByRole("alert")).textContent).toContain(text.failed);
    expect(isDisabled(button)).toBe(false);
    expect(saved).toEqual([]);
  });
});
