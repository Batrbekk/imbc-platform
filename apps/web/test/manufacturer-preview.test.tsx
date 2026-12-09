// MFR-PREVIEW (P:187): the published profile is previewed as the operator card OP-03. Synthetic data only.
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { catalogVerifiedSectionsSchema, type ManufacturerPortal } from "@imbc/contracts";
import en from "../messages/en.json";
import { stubApi } from "./support/api";
import { mockSmallScreen } from "./support/media";
import { renderRoute } from "./support/render";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const accountId = uuid(1),
  organizationId = uuid(2),
  profileId = uuid(3);
const sections = catalogVerifiedSectionsSchema.parse({
  main_information: {
    legalInformation: {
      legalName: "Synthetic Preview LLP",
      alternativeName: "Synthetic Preview EN",
      legalForm: "LLP",
      directorFullName: "Synthetic Director",
      stateRegisteredOn: "2015-05-06",
      legalAddress: "Synthetic street 1",
      founders: [],
      oked: [],
    },
    website: null,
    companyPhone: "+7 700 000 00 01",
    contactEmail: "info@preview.local",
    registry: { registered: false, firstInclusionOn: null },
    regions: [],
    sites: [],
  },
  contacts: {
    contacts: [
      { fullName: "Synthetic Contact", position: "Engineer", email: "contact@preview.local", phone: "+7 701 000 00 01", roleId: null, role: null },
    ],
  },
  personnel: {
    managersCount: 1,
    engineersCount: 2,
    productionWorkersCount: 3,
    nonresidentCount: 0,
    totalHeadcount: 6,
    organisationCharts: [],
    cvs: [],
  },
  products: {
    lines: [
      {
        identityId: uuid(60), source: "manual", nameEn: "Synthetic valve", nameRu: null, commodityTypeId: null,
        tnVedCode: "8481800000", tnVedEntryId: null, kpved: [], capacityQuantity: null, capacityUnitId: null,
        capacityText: null, inCountryValueShare: null, enstruCode: null, enstruName: null,
        unifiedRegisterRegistrationNumber: null, unifiedRegisterActive: null, unifiedRegisterIncludedOn: null,
        productionSiteIdentityId: null, note: null, certificateIdentityIds: [],
      },
    ],
    selectedReferences: { commodityTypes: [], tnVed: [], kpved: [], units: [] },
    extract: null,
  },
  production: { areaSqm: null, workshopCount: null, utilisationPercent: null, processes: [], photos: [], equipment: [] },
  certificates: { certificates: [] },
  documents: { documents: [] },
});
const portal: ManufacturerPortal = {
  accountId,
  organizationId,
  profileId,
  organizationName: "Synthetic Preview",
  bin: "241200000061",
  lifecycle: "verified",
  published: true,
  visibleToOperators: true,
  expanded: true,
  currentNdaAccepted: true,
  tier: "tier_1",
  surveyed: false,
  agarProgramme: null,
  lastConfirmedAt: null,
  updatedAt: "2026-11-01T07:00:00.000Z",
  submittedAt: null,
  verifiedAt: "2026-11-01T07:00:00.000Z",
  asOfDate: "2026-11-02",
  certificates: [],
  remarks: [],
  history: [{ kind: "registered", at: "2026-10-01T07:00:00.000Z" }],
};
function stub(previewSections: unknown, value = portal, worksWithCount?: number) {
  return stubApi({
    "GET /api/auth/me": {
      body: {
        user: { id: accountId, organizationId, role: "manufacturer", organizationType: "manufacturer", locale: "en",
          email: "synthetic@preview.local" },
        gates: { mfa: true, responsibility: true },
        manufacturerProfilePublished: value.published,
        manufacturerExtendedAccess: value.expanded,
      },
    },
    "GET /api/v1/profiles/own/portal": { body: value },
    "GET /api/v1/profiles/own/portal/preview": {
      body: { accountId, organizationId, profileId, published: value.published, organizationName: value.organizationName,
        bin: value.bin, primaryContact:{fullName:"Primary Person",position:"Manager",email:"primary@preview.local",phone:"123"}, sections: previewSections, ...(worksWithCount === undefined ? {} : { worksWithCount }) },
    },
    "GET /api/v1/inquiries/badge": { body: { unreadRepliedCount: 0 } },
  });
}

describe("MFR-PREVIEW · as operators see it", () => {
  it("renders the published profile as the operator card OP-03, without the counter when the server omits it", async () => {
    mockSmallScreen(false);
    const api = stub(sections);
    renderRoute("/manufacturer/preview", { locale: "en" });
    // English shows the English name, as on the operator card.
    const card = await screen.findByRole("heading", { level: 1, name: "Synthetic Preview EN" });
    const page = card.closest<HTMLElement>('[data-screen="OP-03"]')!;
    expect(page).toBeTruthy();
    expect(screen.getByText(en.manufacturerPortal.previewPublished)).toBeTruthy();
    expect(screen.getByRole("link", { name: en.manufacturerPortal.previewBack }).getAttribute("href")).toBe("/profile");
    expect(within(page).getAllByText("Synthetic valve").length).toBeGreaterThan(0);
    expect(within(page.querySelector(".profile-statuses")!).getByText(en.portal.company.verifiedImbc)).toBeTruthy();
    expect(within(page).queryByText(en.portal.company.kv.largeOperators)).toBeNull();
    // Own preview: no operator actions and no catalogue requests.
    expect(within(page).queryByText(en.portal.company.requestData)).toBeNull();
    expect(api.mock.calls.some(([url]) => String(url).includes("/catalog/"))).toBe(false);
    expect(within(page).queryByRole("button", {name:en.portal.company.downloadAll})).toBeNull();
    expect(within(page).queryByText(en.profileDocuments.archivePreview)).toBeNull();
    expect(within(page).queryByRole("link", {name:en.profileDocuments.archivePreviewLink})).toBeNull();
  });

  it("uses the catalogue display name and groups while preserving the full registered names (DES-03.1)", async () => {
    mockSmallScreen(false);
    const reference = (n: number, code: string) => ({ id: uuid(n), code, retired: false, names: { en: code, ru: code, kk: code } });
    const types = ["B", "A", "B"].map((group, i) => ({ ...reference(140 + i, "type-" + i), group: reference(group === "A" ? 201 : 202, group) }));
    stub({ ...sections,
      main_information: { ...sections.main_information, legalInformation: {
        ...sections.main_information.legalInformation, legalName: "ТОО «Арна»", alternativeName: "Arna LLP",
      } },
      products: { ...sections.products, selectedReferences: { ...sections.products.selectedReferences, commodityTypes: types } },
    });
    renderRoute("/manufacturer/preview", { locale: "en" });
    await screen.findByRole("heading", { name: "Arna", level: 1 });
    const value = (label: string) => within(screen.getByText(label, { selector: ".kv-label" }).closest<HTMLElement>(".kv-row")!);
    expect(value(en.portal.company.kv.legalName).getByText("ТОО «Арна»")).toBeTruthy();
    expect(value(en.portal.company.kv.englishName).getByText("Arna LLP")).toBeTruthy();
    const groups = value(en.portal.company.kv.productGroups);
    expect(groups.getAllByText("Group B")).toHaveLength(1);
    expect(groups.getByText("Group A")).toBeTruthy();
  });

  it.each([true,false])("uses OP-03 for published=%s and counts the primary contact exactly once", async (published) => {
    mockSmallScreen(false);
    const regular = sections.contacts.contacts[0]!;
    stub({ ...sections, contacts:{ contacts:[regular, {...regular, fullName:"Second Person", email:"second@preview.local"}] } }, {...portal,published,lifecycle:published?"verified":"draft"});
    renderRoute("/manufacturer/preview", {locale:"en"});
    const first = await screen.findByText("Primary Person");
    const cards = first.closest("[data-profile-contacts]")!;
    expect(cards.querySelectorAll(".profile-contact-card")).toHaveLength(3);
    expect(cards.querySelectorAll(".profile-contact-primary")).toHaveLength(1);
    expect(cards.closest('[data-screen="OP-03"]')).toBeTruthy();
    expect(cards.querySelector(".profile-section-caption")?.textContent).toContain("3");
  });

  it("shows the public cooperation counter «N of 3» when the server sends it (OPR-19/20)", async () => {
    mockSmallScreen(false);
    stub(sections, portal, 2);
    renderRoute("/manufacturer/preview", { locale: "en" });
    const label = await screen.findByText(en.portal.company.kv.largeOperators);
    expect(label.closest(".kv-row")?.textContent).toContain(en.company.worksWithValue.replace("{count}", "2"));
  });

  it("keeps the same operator card while a section is missing", async () => {
    mockSmallScreen(false);
    const partial: Partial<typeof sections> = { ...sections };
    delete partial.documents;
    stub(partial);
    renderRoute("/manufacturer/preview", { locale: "en" });
    await screen.findByText(en.manufacturerPortal.previewPublished);
    expect(document.querySelector('[data-screen="OP-03"]')).toBeTruthy();
    expect(document.querySelector('[data-screen="MFR-PREVIEW"]')).toBeTruthy();
  });
});
