// Проход по перенесённым экранам на телефоне (≤768 px): таблиц нет ни на странице, ни в диалогах, действия только для
// компьютера помечены (NFR-14, OPR-02, OPR-05, OPR-09, OPR-13). Это проверка прохода, а не новая функция: временное
// правило overrides.css «таблицы видны на телефоне» перенесённых экранов не касается, потому что таблиц на них нет.
import { catalogPublicCompanySchema, type CatalogPage } from "@imbc/contracts";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { Me } from "@/lib/session";

import en from "../messages/en.json";
import { stubApi } from "./support/api";
import { mockSmallScreen } from "./support/media";
import { renderRoute } from "./support/render";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ID = uuid(10);

function me(role: "operator" | "observer" | "expert"): Me {
  return {
    user: {
      id: uuid(1),
      email: `${role}@example.local`,
      fullName: null,
      role,
      organizationId: uuid(2),
      organizationType: role === "expert" ? "imbc" : role,
      locale: "en",
    },
    gates: { mfa: true, responsibility: true },
    homePath: "/dashboard",
    otpDelivery: "email",
  };
}

const row = {
  profileId: ID,
  bin: "900000000001",
  nameEn: "Synthetic Works LLP",
  nameRu: "ТОО Синтетик",
  region: "KZ-ATY",
  regions: ["KZ-ATY"],
  view: "public",
  commodityGroups: ["A"],
  mainTnved: "8481",
  certificateTypes: [],
  siteSurveyed: true,
  tier: "tier_1",
  verifiedAt: "2026-11-11T20:00:00Z",
  updateStatus: "active",
  pendingChanges: false,
  worksWithCount: 0,
  productSummary: { count: 1, first: { nameRu: "ТОО Синтетик", nameEn: "Valve", commodityType: null } },
};
const page = (items: object[]) =>
  ({ contractVersion: 2, view: "public", items, total: items.length, page: 1, pageSize: 10 }) as unknown as CatalogPage;

function stubCatalogue(role: "operator" | "observer" | "expert", body: CatalogPage) {
  return stubApi({
    "GET /api/auth/me": { body: me(role) },
    "GET /api/v1/catalog/search": () => Response.json(body),
    "GET /api/v1/dashboard": { body: { total: 1, byRegion: [], byCommodityGroup: [], siteSurveyed: 0, unifiedRegister: 0, updateStatus: { active: 0, outdated: 0, unresponsive: 0 }, tier: { tier_1: 1, tier_2: 0 }, generatedAt: "2026-11-11T10:00:00Z" } },
  });
}

const png = {
  fileId: uuid(104),
  versionId: uuid(204),
  versionNumber: 4,
  originalName: "shop.png",
  byteSize: 1024,
  mediaType: "image/png",
  contentAvailable: true,
  canDownload: true,
};
const card = catalogPublicCompanySchema.parse({
  profileId: ID,
  bin: "900000000001",
  nameEn: "Synthetic Works LLP",
  nameRu: "ТОО Синтетик",
  region: "KZ-ATY",
  commodityGroups: [],
  tnvedCodes: [],
  mainTnved: null,
  headcountTotal: null,
  certificates: [],
  siteSurveyed: false,
  tier: "tier_2",
  unifiedRegister: false,
  worksWithCount: 0,
  updateStatus: "active",
  pendingChanges: false,
  verifiedAt: "2026-11-11T20:00:00Z",
  companyPhone: null,
  companyEmail: null,
  contractVersion: 2,
  view: "public",
  legalName: "Synthetic Works LLP",
  suppliedNameEn: null,
  profileRegisteredAt: "2026-11-01T00:00:00.000Z",
  regions: ["KZ-ATY"],
  verifiedSections: {
    main_information: {
      legalInformation: { legalName: "Synthetic Works LLP", alternativeName: null, legalForm: null, directorFullName: null, stateRegisteredOn: null, legalAddress: null, founders: [], oked: [] },
      website: null,
      companyPhone: null,
      contactEmail: null,
      registry: { registered: true, firstInclusionOn: null },
      regions: [],
      sites: [],
    },
    contacts: { contacts: [] },
    personnel: { managersCount: null, engineersCount: null, productionWorkersCount: null, nonresidentCount: null, totalHeadcount: null, organisationCharts: [], cvs: [] },
    products: {
      lines: [
        {
          identityId: uuid(60),
          source: "manual",
          nameEn: "Alpha valve",
          nameRu: "ТОО Синтетик",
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
          productionSiteIdentityId: null,
          note: null,
          certificateIdentityIds: [],
        },
      ],
      selectedReferences: { commodityTypes: [], tnVed: [], kpved: [], units: [] },
      extract: null,
    },
    production: { areaSqm: null, workshopCount: null, utilisationPercent: null, processes: [], photos: [png], equipment: [] },
    certificates: { certificates: [] },
    documents: { documents: [] },
  },
});

function openProfile(role: "operator" | "observer") {
  stubApi({ "GET /api/auth/me": { body: me(role) }, [`GET /api/v1/catalog/companies/${ID}`]: { body: card } });
  return renderRoute(`/companies/${ID}`, { locale: "en" });
}
const noTables = () => expect(document.querySelectorAll("#main-content table, #final-overlay table")).toHaveLength(0);

describe("перенесённые экраны на телефоне не рисуют таблиц (NFR-14)", () => {
  it("каталог: результаты, пустой результат и загрузка — без table", async () => {
    mockSmallScreen(true);
    stubCatalogue("operator", page([row]));
    renderRoute("/catalog", { locale: "en" });
    await screen.findByRole("link", { name: /ТОО Синтетик/ });
    noTables();
    cleanup();

    stubCatalogue("operator", page([]));
    renderRoute("/catalog?q=none", { locale: "en" });
    expect(await screen.findByText(en.portal.catalogue.emptyTitle)).toBeTruthy();
    noTables();
    cleanup();

    stubApi({
      "GET /api/auth/me": { body: me("operator") },
      "GET /api/v1/catalog/search": () => new Promise<Response>(() => {}) as unknown as Response,
      "GET /api/v1/dashboard": { body: {} },
    });
    renderRoute("/catalog", { locale: "en" });
    await screen.findByRole("status", { name: en.portal.ui.loading });
    noTables();
  });

  it("профиль: страница, диалог продукции и галерея — без table", async () => {
    mockSmallScreen(true);
    const { user } = openProfile("operator");
    await screen.findByRole("heading", { level: 1 });
    noTables();

    await user.click(document.querySelector('button.mobile-card-open[data-fa="profile-product-details"]') as HTMLElement);
    await screen.findByRole("dialog");
    noTables();
    await user.click(screen.getAllByRole("button", { name: en.portal.ui.close })[0]!);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await user.click(document.querySelector("button.profile-gallery-preview") as HTMLElement);
    await screen.findByRole("dialog");
    noTables();
  });
});

describe("действия только для компьютера помечены (NFR-14)", () => {
  it("каталог: «Выгрузить» и «Создать подписку» — data-mobile-desktop-only; меню строки без «Запросить данные»", async () => {
    mockSmallScreen(true);
    stubCatalogue("operator", page([row]));
    const { user } = renderRoute("/catalog", { locale: "en" });
    const exportButton = await screen.findByRole("button", { name: en.portal.catalogue.export });
    expect(exportButton.hasAttribute("data-mobile-desktop-only")).toBe(true);
    expect(screen.getByRole("button", { name: en.portal.catalogue.subscribe }).hasAttribute("data-mobile-desktop-only")).toBe(true);

    await user.click(await screen.findByRole("button", { name: en.portal.ui.rowActions.forRow.replace("{name}", "ТОО Синтетик") }));
    expect(await screen.findByRole("menuitem", { name: en.portal.ui.rowActions.profile })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: en.portal.ui.rowActions.requestData })).toBeNull();
  });

  it("профиль: «Запросить данные» — .profile-primary без data-fa профильного PDF (его прячет mobile-cards.css), PDF — нет", async () => {
    mockSmallScreen(true);
    openProfile("operator");
    await screen.findByRole("heading", { level: 1 });
    const request = screen.getAllByRole("button", { name: en.portal.company.requestData })[0]!;
    expect(request.classList.contains("profile-primary")).toBe(true);
    expect(request.getAttribute("data-fa")).not.toBe("profile-pdf-download");
    const pdf = screen.getAllByRole("button", { name: en.portal.company.downloadPdf, hidden: true })[0]!;
    expect(pdf.getAttribute("data-fa")).toBe("profile-pdf-download");
    expect(pdf.closest("[data-mobile-desktop-only]")).toBeNull();
  });
});
