// Разделы профиля компании (OP-03): «Сведения», «Продукция», «Производство», «Документы», «Контакты»
// (OPR-09, OPR-10, OPR-12, OPR-13, GEN-08, GEN-13, IMBC-22, NFR-14). Данные — свои, синтетические.
import {
  can,
  catalogDownloadContext,
  catalogInternalCompanySchema,
  catalogObserverCompanySchema,
  catalogPublicCompanySchema,
  companyPageSchema,
  SECTION_KINDS,
} from "@imbc/contracts";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { unzipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";

import { contactHref, fileUrl, profileRights, profileView } from "@/features/company-profile/profile-data";
import { meKey, type Me } from "@/lib/session";

import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { stubApi } from "./support/api";
import { mockSmallScreen } from "./support/media";
import { renderRoute } from "./support/render";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ID = uuid(10);
const API = `/api/v1/catalog/companies/${ID}`;
const P = en.portal.company;
/**
 * Подписи строк прототипа, которые без источника данных не выводятся (delta-v1.4, OPR-09); ключей сообщений у них нет,
 * поэтому тест ищет английский текст прототипа.
 */
const ABSENT = {
  ownedSites: "Owned Sites",
  about: "About the company",
  source: "Source",
  recordNumber: "Record Number",
  codes: "HS / Product Classification",
  binStatus: "BIN / Status",
  cooperation: "Operator Cooperation",
  site: "Site",
  capacities: "Production Capacity",
};
const PDF = "application/pdf";

type Role = "operator" | "observer" | "expert" | "director";

function me(role: Role): Me {
  return {
    user: {
      id: uuid(1),
      email: `${role}@example.local`,
      fullName: null,
      role,
      organizationId: uuid(2),
      organizationType: role === "operator" || role === "observer" ? role : "imbc",
      locale: "en",
    },
    gates: { mfa: true, responsibility: true },
    homePath: "/dashboard",
    otpDelivery: "email",
  };
}

const names = (en_: string, ru_: string | null = null) => ({ kk: null, ru: ru_, en: en_ });
const file = (n: number, over: Record<string, unknown> = {}) => ({
  fileId: uuid(100 + n),
  versionId: uuid(200 + n),
  versionNumber: n,
  originalName: `file-${n}.pdf`,
  byteSize: 2 * 1024 * 1024,
  mediaType: PDF,
  contentAvailable: true,
  canDownload: true,
  ...over,
});
const lockedFile = (n: number, over: Record<string, unknown> = {}) =>
  file(n, { versionId: null, versionNumber: null, contentAvailable: false, canDownload: false, byteSize: null, ...over });
const image = (n: number, name: string) => file(n, { originalName: name, mediaType: "image/png", byteSize: 1024 });

const line = (id: string, over: Record<string, unknown> = {}) => ({
  identityId: id,
  source: "manual" as const,
  nameEn: null,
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
  productionSiteIdentityId: null,
  note: null,
  certificateIdentityIds: [],
  ...over,
});
const group = { id: uuid(81), code: "A", names: names("Group A"), retired: false };
const TYPE = { id: uuid(80), code: "valves", names: names("Valves"), retired: false, group };
const UNIT = { id: uuid(82), code: "pcs", names: names("pcs per year"), retired: false };
const A = uuid(60);
const B = uuid(61);
const REMOVED = uuid(62);
const SITE = uuid(70);
const REGION = uuid(40);

const lines = () => [
  line(A, {
    nameEn: "Alpha valve",
    nameRu: "Задвижка Альфа",
    commodityTypeId: TYPE.id,
    tnVedCode: "8481800000",
    kpved: [{ code: "28.14", sourceName: "Taps", entryId: null }],
    capacityQuantity: "1500.5",
    capacityUnitId: UNIT.id,
    inCountryValueShare: "42.5",
    enstruCode: "E-1",
    enstruName: "Enstru name",
    unifiedRegisterRegistrationNumber: "REG-77",
    unifiedRegisterActive: true,
    unifiedRegisterIncludedOn: "2026-02-03",
    productionSiteIdentityId: SITE,
    note: "Synthetic note",
    certificateIdentityIds: [uuid(31)],
  }),
  line(B, { nameEn: "Beta pump", nameRu: null, capacityText: "by order" }),
];

const sections = (over: Record<string, unknown> = {}) => ({
  main_information: {
    legalInformation: {
      legalName: "Synthetic Works LLP",
      alternativeName: "Synthetic Works EN",
      legalForm: "LLP",
      directorFullName: "Director Person",
      stateRegisteredOn: "2015-05-06",
      legalAddress: "Legal street 1",
      founders: ["Founder One", "Founder Two"],
      oked: [{ code: "25.11", name: "Metal structures" }],
    },
    website: "https://works.example.org",
    companyPhone: "+7 700 000 00 01",
    contactEmail: "info@works.local",
    registry: { registered: true, firstInclusionOn: "2024-01-02" },
    regions: [{ id: REGION, code: "KZ-ATY", names: names("Atyrau Region") }],
    sites: [{ identityId: SITE, address: "Plant road 5", city: "Atyrau", regionId: REGION, regionCode: "KZ-ATY" }],
  },
  contacts: {
    contacts: Array.from({ length: 7 }, (_, i) => ({
      fullName: `Contact Person ${i + 1}`,
      position: `Position ${i + 1}`,
      email: i === 1 ? "bad@example.com" : `person${i + 1}@works.local`,
      phone: `+7 701 000 00 0${i + 1}`,
      roleId: null,
      role: i === 0 ? { id: uuid(90), code: "sales", names: names("Sales"), retired: false } : null,
    })),
  },
  personnel: {
    managersCount: 3,
    engineersCount: 20,
    productionWorkersCount: 100,
    nonresidentCount: 4,
    totalHeadcount: 123,
    organisationCharts: [file(1, { originalName: "chart.pdf" })],
    cvs: [lockedFile(2, { originalName: "cv.pdf" })],
  },
  products: {
    lines: lines(),
    selectedReferences: { commodityTypes: [TYPE], tnVed: [], kpved: [], units: [UNIT] },
    extract: file(3, { originalName: "extract.pdf" }),
  },
  production: {
    areaSqm: "1234.5",
    workshopCount: 4,
    utilisationPercent: "77.25",
    processes: [{ id: uuid(91), code: "weld", names: names("Welding"), retired: false }],
    photos: [image(4, "shop floor.png"), lockedFile(5, { originalName: "locked.png", mediaType: "image/png" }), file(6, { originalName: "plan.pdf" })],
    equipment: [
      {
        name: "Press 1",
        typeId: null,
        quantity: 2,
        productIdentityIds: [A],
        type: { id: uuid(92), code: "press", names: names("Press"), retired: false },
        photo: image(7, "press.png"),
      },
    ],
  },
  certificates: {
    certificates: [
      {
        identityId: uuid(31),
        group: "company",
        certificateType: null,
        customTypeName: "ISO 9001",
        notHeld: false,
        number: "C-1",
        issuingBody: "Issuer Body",
        issuedOn: "2025-01-02",
        expiresOn: "2027-11-12",
        verified: true,
        validity: "valid",
        file: file(8, { originalName: "iso.pdf" }),
      },
      {
        identityId: uuid(32),
        group: "product",
        certificateType: null,
        customTypeName: "Lapsed cert",
        notHeld: false,
        number: null,
        issuingBody: null,
        issuedOn: null,
        expiresOn: null,
        verified: false,
        validity: "expired",
        file: null,
      },
    ],
  },
  documents: {
    documents: [
      { identityId: uuid(33), documentType: null, customName: "Charter doc", verified: true, file: file(9, { originalName: "charter.docx", mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }) },
      { identityId: uuid(34), documentType: null, customName: "Hidden doc", verified: false, file: lockedFile(10) },
    ],
  },
  ...over,
});
const FOCAL = { fullName: "Focal Person", position: "Commercial director", email: "focal@works.local", phone: "+7 702 000 00 00" };
const base = (over: Record<string, unknown> = {}) => ({
  profileId: ID,
  bin: "900000000001",
  nameEn: "Synthetic Works EN",
  nameRu: "ТОО «Синтетик Воркс»",
  region: "KZ-ATY",
  commodityGroups: ["A", "C"],
  tnvedCodes: ["8481800000"],
  mainTnved: "8481800000",
  headcountTotal: 123,
  certificates: [],
  siteSurveyed: true,
  tier: "tier_2",
  unifiedRegister: true,
  worksWithCount: 2,
  updateStatus: "active",
  pendingChanges: false,
  verifiedAt: "2026-11-11T20:00:00Z",
  companyPhone: "+7 700 000 00 01",
  companyEmail: "info@works.local",
  focalPoint: FOCAL,
  diligence: { checkedOn: "2026-10-01", enhancedDone: true },
  siteSurvey: { visitStartedOn: "2026-09-01", visitEndedOn: "2026-09-03", expiresOn: null, report: { ...file(11, { originalName: "survey.pdf" }), uploadedAt: "2026-09-04T10:00:00.000Z" } },
  tier3Products: [
    { productLineIdentityId: A, nameEn: "Alpha valve", nameRu: null },
    { productLineIdentityId: REMOVED, nameEn: null, nameRu: null },
  ],
  contractVersion: 2,
  view: "public",
  legalName: "Synthetic Works LLP",
  suppliedNameEn: null,
  profileRegisteredAt: "2026-11-01T00:00:00.000Z",
  regions: ["KZ-ATY"],
  verifiedSections: sections(),
  ...over,
});
const operatorCard = (over: Record<string, unknown> = {}) => catalogPublicCompanySchema.parse(base(over));
const omit = (value: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
const observerCard = (over: Record<string, unknown> = {}) =>
  catalogObserverCompanySchema.parse(omit(base(over), ["focalPoint", "tier3Products"]));
const internalCard = (published: ReturnType<typeof operatorCard> | null) =>
  catalogInternalCompanySchema.parse({
    contractVersion: 2,
    view: "internal",
    profileId: ID,
    organizationId: uuid(3),
    bin: "900000000001",
    profileStatus: "verified",
    profileRegisteredAt: "2026-11-01T00:00:00.000Z",
    verifiedAt: "2026-11-11T20:00:00Z",
    published,
    selectedSections: SECTION_KINDS.map((kind) => ({ kind, revisionId: null, basis: "missing", state: null, data: null })),
  });

function open(role: Role, body: unknown, locale: "en" | "ru" | "kk" = "en") {
  stubApi({ "GET /api/auth/me": { body: me(role) }, [`GET ${API}`]: { body },
    [`GET /api/v1/profiles/${ID}/portal-diligence`]: {body: {profileId:ID,access:"summary",checkedAt:"2026-10-01",enhanced:true,
      report:null,reports:[],request:null,canRequest:false,publication:{canPublish:false,sourceVersion:null}}} });
  return renderRoute(`/companies/${ID}`, { locale });
}
const section = (tab: string) => document.getElementById(`sec-${tab}`) as HTMLElement;
const ready = () => screen.findByRole("heading", { level: 1 });
const kvValue = (root: HTMLElement, label: string) =>
  within(root).getByText(label, { selector: ".kv-label" }).nextElementSibling as HTMLElement;
const rowOf = (name: string) => screen.getByRole("button", { name }).closest("tr") as HTMLTableRowElement;
/** Карточка раздела «Сведения» по заголовку: подписи `leader` и `oked` есть в двух карточках. */
const cardOf = (title: string) =>
  within(section("about")).getByRole("heading", { level: 2, name: title }).closest(".profile-card") as HTMLElement;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("«Сведения»: карточки (OPR-09, OPR-10)", () => {
  it("строки карточек из verifiedSections; описания и собственных площадок нет; сноска об источнике без неподтверждённой ссылки на Adata", async () => {
    open("operator", operatorCard());
    await ready();
    const about = section("about");
    const grid = about.querySelector(".profile-info-grid") as HTMLElement;
    expect(grid).toBeTruthy();
    expect(Array.from(grid.querySelectorAll("h2")).map((h) => h.textContent)).toEqual([
      P.card.company, en.privateWork.quickTitle, P.card.category, en.portalDiligence.review.title, P.card.eondiris,
    ]);
    const k = P.kv;
    expect(kvValue(about, k.legalName).querySelector("[translate=no]")?.textContent).toBe("Synthetic Works LLP");
    expect(kvValue(about, k.englishName).textContent).toBe("Synthetic Works EN");
    expect(kvValue(about, k.bin).textContent).toContain("900000000001");
    expect(kvValue(cardOf(P.card.company), k.leader).textContent).toBe("Director Person");
    expect(kvValue(about, k.registeredOn).textContent).toBe("06.05.2015");
    expect(kvValue(about, k.activity).textContent).toBe("25.11 Metal structures");
    expect(kvValue(about, k.legalName).querySelector("span")?.getAttribute("translate")).toBe("no");
    expect(kvValue(about, k.legalAddress).textContent).toBe("Legal street 1");
    expect(kvValue(about, k.productionSite).textContent).toBe("Atyrau Region, Atyrau, Plant road 5");
    expect(kvValue(about, k.website).querySelector("a")).toBeNull();
    expect(kvValue(about, k.website).textContent).toContain(P.contactUnavailable);
    expect(kvValue(about, k.companyPhone).textContent).toContain("+7 700 000 00 01");
    expect(kvValue(about, k.contactEmail).querySelector("a")?.getAttribute("href")).toBe("mailto:info@works.local");
    const staff = kvValue(about, k.employees);
    expect(staff.textContent).toContain("123 total");
    expect(staff.textContent).toContain("Engineers: 20, production: 100");
    expect(staff.textContent).toContain(`${en.profilePersonnel.managersCount}: 3, ${en.profilePersonnel.nonresidentCount}: 4`);
    expect(Array.from(kvValue(about, k.productGroups).querySelectorAll(".badge")).map((b) => b.textContent)).toEqual([
      "Group A", "Group C",
    ]);
    // «Собственные площадки, шт.» — число площадок основного раздела; описания в данных нет — строки нет.
    expect(kvValue(cardOf(P.card.company), k.ownSites).textContent).toBe("1");
    expect(within(about).queryByText(ABSENT.about)).toBeNull();
    // Юридические сведения: ОПФ, ОКЭД, руководитель, учредители, сноска.
    const legalCard = cardOf(P.card.company);
    expect(within(about).queryByRole("heading",{name:P.card.legal})).toBeNull();
    expect(kvValue(legalCard, k.legalForm).textContent).toBe("LLP");
    expect(kvValue(legalCard, k.activity).textContent).toBe("25.11 Metal structures");
    expect(kvValue(legalCard, k.leader).textContent).toBe("Director Person");
    expect(legalCard.querySelector("p.profile-card-footnote")?.textContent).toBe(P.legalProfileSource);
    expect(kvValue(legalCard, en.profileEditor.founders).textContent).toBe("Founder One · Founder Two");
    // e-Ondiris.
    expect(kvValue(about, k.recordStatus).textContent).toBe(en.portal.catalogue.unifiedIn);
    expect(kvValue(about, k.includedOn).textContent).toBe("02.01.2024");
    // Строки прототипа по позициям e-Ondiris подтверждённой «Продукции» (номер записи, коды) и по БИН.
    const registry = cardOf(P.card.eondiris);
    expect(kvValue(registry, k.registrySource).textContent).toBe(k.registrySourceValue);
    expect(Array.from(registry.querySelectorAll(".kv-label")).map((label) => label.textContent)).toEqual(
      [k.registrySource, k.recordNumber, k.includedOn, k.recordStatus, k.codes, k.binStatus],
    );
    expect(kvValue(registry, k.recordNumber).textContent).toBe("REG-77");
    expect(kvValue(registry, k.codes).textContent).toContain("8481800000");
    expect(kvValue(registry, k.codes).textContent).toContain("28.14");
    expect(kvValue(registry, k.binStatus).textContent).toContain("900000000001");
    expect(kvValue(registry, k.binStatus).textContent).toContain(k.recordConfirmed);
    const extract = about.querySelector(".profile-doc-row") as HTMLElement;
    expect(extract.textContent).toContain("extract.pdf");
    expect(within(extract).getByRole("link").getAttribute("href")).toBe(`/api/v1/files/${uuid(103)}/content?version=3`);
  });

  it("сноска об источнике не выводится, если ОПФ, ОКЭД и руководитель не заданы", async () => {
    const empty = sections();
    empty.main_information.legalInformation = { ...empty.main_information.legalInformation, legalForm: null, directorFullName: null, oked: [] } as never;
    open("operator", operatorCard({ verifiedSections: empty }));
    await ready();
    expect(section("about").querySelector("p.profile-card-footnote")).toBeNull();
  });

  it("сводка DD, дата регистрации профиля и обследование с датами в «Категория и подтверждения» (OPR-10)", async () => {
    open("operator", operatorCard());
    await ready();
    const about = section("about");
    const k = P.kv;
    expect(kvValue(about, k.verified).textContent).toContain(P.verifiedImbc);
    expect(kvValue(about, k.verified).textContent).toContain("12.11.2026");
    expect(kvValue(about, k.tier).textContent).toBe("Tier 2");
    const survey = kvValue(about, k.survey);
    expect(survey.textContent).toContain(en.portal.catalogue.surveyed);
    expect(survey.textContent).toContain(`${en.siteSurvey.visitStartedOn}: 01.09.2026`);
    expect(survey.textContent).toContain(`${en.siteSurvey.visitEndLabel}: 03.09.2026`);
    expect(survey.textContent).toContain(`${en.siteSurvey.expiryLabel}: ${en.siteSurvey.noExpiry}`);
    expect(kvValue(about, k.largeOperators).textContent).toBe("2 of 3");
    expect(kvValue(about, k.profileUpdates).textContent).toContain(en.portal.catalogue.freshActive);
    expect(kvValue(about, k.profileUpdates).textContent).toContain("Updated 12.11.2026");
    expect(kvValue(about, en.profile.registeredAt).textContent).toBe("01.11.2026");
    const diligence = within(about.querySelector("[data-profile-diligence]")! as HTMLElement);
    expect(await diligence.findByText("01.10.2026")).toBeTruthy();
    expect(diligence.getByText(en.portalDiligence.enhanced).nextElementSibling?.textContent).toBe(en.common.yes);
    expect(within(about).queryByText(ABSENT.cooperation)).toBeNull();
  });

  it.each([true, false, null])("собственная отметка %s в категории оператора отделена от числа крупных операторов", async cooperation => {
    stubApi({ "GET /api/auth/me": {body: me("operator")}, [`GET ${API}`]: {body: operatorCard()},
      [`GET /api/v1/operator/companies/${ID}/work`]: {body:{cooperation, legacyPending:false, review:null,
        counts:{cooperation:0,visit:0,note:0},items:[]}} });
    renderRoute(`/companies/${ID}`, { locale:"en" }); await ready();
    const card=cardOf(P.card.category);
    await within(card).findByText(en.portal.catalogue.cooperation);
    expect(kvValue(card,en.portal.catalogue.cooperation).textContent).toBe(cooperation===true?P.kv.ownCooperation:cooperation===false?P.kv.noOwnCooperation:"—");
    expect(kvValue(card,P.kv.largeOperators).textContent).toBe("2 of 3");
    expect(kvValue(cardOf(P.card.company),en.profile.registeredAt).textContent).toBe("01.11.2026");
  });

  it("обследование без отчёта: «Проведено» / «Не проводилось» по признаку", async () => {
    open("operator", operatorCard({ siteSurvey: null, siteSurveyed: false }));
    await ready();
    expect(kvValue(section("about"), P.kv.survey).textContent).toBe(P.surveyUnconfirmed);
    cleanup();
    open("operator", operatorCard({ siteSurvey: null, siteSurveyed: false, siteSurveyRecorded: false }));
    await ready();
    expect(kvValue(section("about"), P.kv.survey).textContent).toBe(P.surveyNever);
    cleanup();
    open("operator", operatorCard({ siteSurvey: null, siteSurveyed: true }));
    await ready();
    expect(kvValue(section("about"), P.kv.survey).textContent).toBe(P.kv.surveyDone);
  });

  it("старая карточка без contractVersion — разделы с тем, что есть в companyPageSchema", async () => {
    const old = omit(
      base({ certificates: [{ type: "ISO 9001", validUntil: "2027-11-12" }, { type: "API 6D", validUntil: null }] }),
      ["contractVersion", "view", "legalName", "suppliedNameEn", "profileRegisteredAt", "regions", "verifiedSections"],
    );
    open("operator", companyPageSchema.parse(old));
    await ready();
    const about = section("about");
    expect(kvValue(about, P.kv.bin).textContent).toContain("900000000001");
    expect(kvValue(about, P.kv.companyPhone).textContent).toContain("+7 700 000 00 01");
    expect(kvValue(about, P.kv.contactEmail).textContent).toContain("info@works.local");
    expect(kvValue(about, P.kv.employees).textContent).toBe("123");
    expect(kvValue(about, P.kv.recordStatus).textContent).toBe(en.portal.catalogue.unifiedIn);
    // Продукция — коды ТН ВЭД одной строкой (основной первым), документы — типы сертификатов.
    expect(section("products").textContent).toContain("8481800000");
    const docs = section("docs");
    expect(within(docs).getByText("ISO 9001")).toBeTruthy();
    expect(within(docs).getByText("API 6D").closest("article")?.textContent).toContain(P.validityNone);
    expect(within(docs).getByText("ISO 9001").closest("article")?.textContent).toContain("Valid until 12.11.2027");
    expect(section("contacts").textContent).toContain(`${FOCAL.fullName}`);
  });
});

describe("«Продукция» (OPR-09, IMBC-22, GEN-08)", () => {
  it("сортировка, плашки групп и Tier 3 у оператора и директора", async () => {
    const { user } = open("operator", operatorCard());
    await ready();
    const products = section("products");
    const table = products.querySelector("table.profile-product-table") as HTMLTableElement;
    expect(table).toBeTruthy();
    const body = () => Array.from(table.tBodies[0]!.rows).map((r) => r.querySelector("button.profile-product-description")?.textContent ?? r.cells[0]!.textContent);
    expect(body()).toEqual(["Alpha valve", "Beta pump", `${en.agarCdp.removedProduct}Tier 3`]);
    const alpha = rowOf("Alpha valve");
    expect(Array.from(alpha.cells[0]!.querySelectorAll(".badge")).map((b) => b.textContent)).toEqual(["Group A", "Tier 3"]);
    expect(alpha.cells[1]!.textContent).toContain("Valves");
    expect(alpha.cells[1]!.textContent).toContain("8481800000");
    expect(alpha.cells[1]!.textContent).toContain("28.14");
    expect(alpha.cells[2]!.textContent).toBe("1,500.5 pcs per year");
    expect(Array.from(rowOf("Beta pump").cells[0]!.querySelectorAll(".badge"))).toHaveLength(0);
    expect(within(products).getByText(en.portal.company.tab.products, { selector: "h2" })).toBeTruthy();
    // Сортировка по «Мощность»: по возрастанию, затем в обратную сторону.
    const sortBy = (name: string) => within(table).getByRole("button", { name: en.portal.ui.sortByColumn.replace("{name}", name) });
    await user.click(sortBy(P.capacity));
    const capacityAsc = body();
    await user.click(sortBy(P.capacity));
    const capacityDesc = body();
    expect(capacityDesc.slice(0, 2)).toEqual([...capacityAsc.slice(0, 2)].reverse());
    expect(table.querySelectorAll("th[aria-sort=descending]")).toHaveLength(1);
    cleanup();

    for (const role of ["observer", "expert"] as const) {
      open(role, role === "observer" ? observerCard() : internalCard(operatorCard()));
      await ready();
      expect(within(section("products")).queryByText("Tier 3")).toBeNull();
      expect(within(section("products")).queryByText(en.agarCdp.removedProduct)).toBeNull();
      expect(within(section("products")).getByText("Alpha valve")).toBeTruthy();
      cleanup();
    }
    // Директор — как `showProductTier` прототипа (`manufacturer:read-all`).
    open("director", internalCard(operatorCard()));
    await ready();
    expect(Array.from(rowOf("Alpha valve").cells[0]!.querySelectorAll(".badge")).map((b) => b.textContent)).toEqual(["Group A", "Tier 3"]);
  });

  it("диалог продукции показывает все поля позиции и закрывается с возвратом фокуса", async () => {
    const { user } = open("operator", operatorCard());
    await ready();
    const opener = screen.getByRole("button", { name: "Alpha valve" });
    await user.click(opener);
    const dialog = await screen.findByRole("dialog");
    const text = dialog.textContent ?? "";
    for (const value of [
      "Alpha valve", "Group A", "Tier 3", "Valves", "1,500.5 pcs per year", "8481800000", "28.14 Taps", "Atyrau Region",
      "Задвижка Альфа", "42.5", "E-1 · Enstru name", "REG-77", "03.02.2026", "Synthetic note", "ISO 9001 · C-1",
      "Atyrau Region, Atyrau, Plant road 5", en.profileProducts.yes,
    ])
      expect(text).toContain(value);
    for (const label of [P.productType, P.capacity, P.kv.tnved, P.kv.kpved, P.productRegion, en.profileProducts.nameRu, en.profileProducts.dvc,
      en.profileProducts.enstru, en.profileProducts.registration, en.profileProducts.registerActive, en.profileProducts.includedOn,
      en.profileProducts.site, en.profileProducts.certificates, en.profileProducts.note])
      expect(within(dialog).getByText(label)).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: P.copyCode.replace("{label}", P.kv.tnved) })).toBeTruthy();
    await user.click(within(dialog).getAllByRole("button", { name: en.portal.ui.close })[0]!);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(opener);
    // Через меню строки то же окно.
    await user.click(screen.getByRole("button", { name: en.portal.ui.rowActions.forRow.replace("{name}", "Alpha valve") }));
    await user.click(await screen.findByRole("menuitem", { name: en.portal.ui.rowActions.product }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });
});

describe("«Производство» и галерея", () => {
  it("значения производства, десятичные числа через формат; оборудование с изделиями", async () => {
    open("operator", operatorCard(), "ru");
    await ready();
    const prod = section("production");
    expect(kvValue(prod, ru.profileProduction.areaSqm).textContent).toBe("1\u00a0234,5");
    expect(kvValue(prod, ru.profileProduction.workshopCount).textContent).toBe("4");
    expect(kvValue(prod, ru.profileProduction.utilisationPercent).textContent).toBe("77,25");
    expect(kvValue(prod, ru.profileProduction.processes).textContent).toBe("Welding");
    const equipment = kvValue(prod, ru.portal.company.kv.equipment).textContent ?? "";
    expect(equipment).toContain("Press 1 · Press · 2");
    expect(equipment).toContain(`${ru.profileProduction.products}: Задвижка Альфа`);
    expect(within(prod).queryByText(ABSENT.site)).toBeNull();
    expect(within(prod).queryByText(ABSENT.capacities)).toBeNull();
  });

  it("галерея: только изображения с доступным файлом; предыдущее и следующее по кругу", async () => {
    const { user } = open("operator", operatorCard());
    await ready();
    const grid = section("production").querySelector(".profile-gallery-grid") as HTMLElement;
    const previews = Array.from(grid.querySelectorAll<HTMLButtonElement>("button.profile-gallery-preview"));
    // «shop floor.png» и «press.png»; «locked.png» без доступа и PDF — не в галерее.
    expect(previews.map((b) => b.getAttribute("aria-label"))).toEqual([
      P.galleryOpen.replace("{name}", "shop floor.png"),
      P.galleryOpen.replace("{name}", "press.png"),
    ]);
    expect(previews.map((b) => b.dataset.fv)).toEqual(["0", "1"]);
    // Плитка без снимка (I1, R17): значок в рамке `.profile-gallery-art`, файл не читается до щелчка.
    expect(previews[0]!.querySelector(".profile-gallery-art .ph-image")).not.toBeNull();
    expect(previews[0]!.querySelector("img")).toBeNull();
    await user.click(previews[0]!);
    const dialog = await screen.findByRole("dialog");
    const view = () => dialog.querySelector(".profile-gallery-view img")?.getAttribute("src");
    expect(view()).toBe(`/api/v1/files/${uuid(104)}/content?version=4`);
    expect(dialog.textContent).toContain("1 / 2");
    await user.click(within(dialog).getByRole("button", { name: P.galleryNext }));
    expect(view()).toBe(`/api/v1/files/${uuid(107)}/content?version=7`);
    await user.click(within(dialog).getByRole("button", { name: P.galleryNext }));
    expect(view()).toBe(`/api/v1/files/${uuid(104)}/content?version=4`);
    await user.click(within(dialog).getByRole("button", { name: P.galleryPrev }));
    expect(view()).toBe(`/api/v1/files/${uuid(107)}/content?version=7`);
    await user.click(within(dialog).getAllByRole("button", { name: en.portal.ui.close })[0]!);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(previews[0]);
  });

  it("профиль не читает содержимое файлов без действия пользователя; просмотр грузит один снимок (OPR-12, I1)", async () => {
    // Чтение `/api/v1/files/…/content` пишет в аудит `file.downloaded` и ограничено двумя одновременными чтениями на
    // пользователя: три плитки сразу дали бы три записи «скачано» и 503 на третьей.
    const s = sections();
    s.production = { ...s.production, photos: [image(4, "shop floor.png"), image(12, "line.png"), image(13, "store.png")] } as never;
    s.production={...s.production,photoDetails:[{fileId:uuid(104),category:"outside",caption:"Accepted workshop"}]} as never;
    const { user } = open("operator", operatorCard({ verifiedSections: s }));
    await ready();
    const previews = section("production").querySelectorAll<HTMLButtonElement>("button.profile-gallery-preview");
    expect(previews).toHaveLength(4);
    expect(previews[0]!.getAttribute("aria-label")).toBe(P.galleryOpen.replace("{name}","Accepted workshop"));
    /** Элементы, которые запрашивают содержимое файла сами (не ссылки: `a[href]` грузит только по щелчку). */
    const loaders = () =>
      Array.from(document.querySelectorAll<HTMLElement>("*")).filter((el) => {
        if (el.tagName === "A") return false;
        return (
          Array.from(el.attributes).some((a) => a.value.includes("/api/v1/files/")) ||
          el.style.backgroundImage.includes("/api/v1/files/")
        );
      });
    expect(loaders()).toEqual([]);
    expect(section("production").querySelectorAll("img")).toHaveLength(0);
    await user.click(previews[1]!);
    const dialog = await screen.findByRole("dialog");
    const imgs = dialog.querySelectorAll("img");
    expect(imgs).toHaveLength(1);
    expect(imgs[0]!.getAttribute("src")).toBe(`/api/v1/files/${uuid(112)}/content?version=12`);
    // Вне окна просмотра по-прежнему ничего не грузится.
    expect(loaders().filter((el) => !dialog.contains(el))).toEqual([]);
  });

  it("без снимков — пустая галерея", async () => {
    const s = sections();
    s.production = { ...s.production, photos: [], equipment: [] } as never;
    open("operator", operatorCard({ verifiedSections: s }));
    await ready();
    expect(section("production").querySelector(".profile-gallery-empty")?.textContent).toContain(P.galleryEmpty);
  });
});

describe("«Документы» (OPR-13, GEN-08)", () => {
  it("ссылки на /api/v1/files/… только у доступных файлов, иначе «Файл недоступен»", async () => {
    open("operator", operatorCard());
    await ready();
    const docs = section("docs");
    const items = Array.from(docs.querySelectorAll("article.profile-document-item"));
    const titles = items.map((a) => a.querySelector("h3")?.textContent);
    expect(titles).toEqual([
      "ISO 9001 · C-1", "Lapsed cert", "Charter doc", "Hidden doc",
      en.profilePersonnel.organisationCharts, en.profilePersonnel.cvs,
      en.profileProduction.photos, en.profileProduction.photos, // снимок без доступа и PDF — не в галерее
      en.siteSurvey.report,
    ]);
    const links = Array.from(docs.querySelectorAll("a[data-fa=profile-document-download]"));
    expect(links.every((a) => a.tagName === "A" && !a.closest("button"))).toBe(true);
    const hrefs = links.map((a) => a.getAttribute("href"));
    expect(hrefs).toContain(`/api/v1/files/${uuid(108)}/content?version=8`);
    expect(hrefs).toContain(`/api/v1/files/${uuid(111)}/content?version=11`);
    expect(hrefs.every((h) => /^\/api\/v1\/files\/[0-9a-f-]+\/content\?version=\d+$/.test(h!))).toBe(true);
    expect(links[0]!.getAttribute("data-fv")).toBe(uuid(108));
    expect(links[0]!.className).toContain("button--secondary");
    expect(screen.queryByRole("button", { name: P.download })).toBeNull();
    const hidden = items.find((a) => a.querySelector("h3")?.textContent === "Hidden doc")!;
    expect(hidden.querySelector("a")).toBeNull();
    expect(hidden.querySelector(".profile-file-unavailable")?.textContent).toContain(P.fileUnavailable);
    expect(hidden.querySelector(".profile-file-unavailable")?.getAttribute("title")).toBe(P.fileUnavailableHint);
    const iso = items[0]!;
    expect(iso.textContent).toContain("Valid until 12.11.2027");
    // Подробности Release 2 — в подсказке карточки, видимых строк две, как в прототипе (delta v1.4).
    expect(iso.querySelectorAll("p > span.block").length).toBe(1);
    expect(iso.getAttribute("title")).toContain(`${en.profileCertificates.issuer}: Issuer Body`);
    expect(iso.getAttribute("title")).toContain(`${en.profileCertificates.issuedOn}: 02.01.2025`);
    expect(iso.getAttribute("title")).toContain("iso.pdf");
    expect(iso.textContent).toContain("PDF");
    // NFR-14, OPR-09: подробности не только в подсказке — кнопка раскрывает их по нажатию, и на телефоне тоже.
    expect(iso.querySelector("dl.profile-document-details")).toBeNull();
    expect(iso.textContent).not.toContain("Issuer Body");
    const toggle = within(iso as HTMLElement).getByRole("button", { name: P.documentDetails.replace("{name}", "ISO 9001 · C-1") });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("true"));
    const details = iso.querySelector("dl.profile-document-details") as HTMLElement;
    const pairs = Array.from(details.querySelectorAll("div")).map((row) => [row.querySelector("dt")?.textContent, row.querySelector("dd")?.textContent]);
    expect(pairs).toContainEqual([en.profileCertificates.issuer, "Issuer Body"]);
    expect(pairs).toContainEqual([en.profileCertificates.issuedOn, "02.01.2025"]);
    expect(pairs).toContainEqual([en.catalogCompany.verified, en.common.yes]);
    expect(pairs).toContainEqual([P.documentFileName, "iso.pdf"]);
    expect(toggle.getAttribute("aria-controls")).toBe(details.id);
    fireEvent.click(toggle);
    await waitFor(() => expect(iso.querySelector("dl.profile-document-details")).toBeNull());
    expect(iso.textContent).toContain("2 MB");
    expect(items[1]!.textContent).toContain(en.catalogCompany.certificateValidity.expired);
    expect(items[2]!.textContent).toContain("DOCX");
    // `profileDocuments`: не все файлы доступны — «Доступно для скачивания: N из M» и «Уточнить данные».
    expect(docs.querySelector(".profile-documents-toolbar > span")?.textContent).toBe("Available to download: 5 of 9");
    expect(docs.querySelector(".profile-documents-toolbar > button.profile-section-clarify")?.textContent).toBe(P.clarify);
    expect(items[8]!.textContent).toContain("01.09.2026 — 03.09.2026");
    expect(items[8]!.textContent).toContain("survey.pdf");
    expect(items[8]!.textContent).toContain("9/4/26");
  });

  it("счётчики навигации равны числу позиций, документов и контактов", async () => {
    open("operator", operatorCard());
    await ready();
    const counts = Array.from(document.querySelectorAll('[data-profile-tabs="main"] a')).map((a) => a.textContent);
    const docCount = section("docs").querySelectorAll("article.profile-document-item").length;
    const contactCount = section("contacts").querySelectorAll("article.profile-contact-card").length;
    const productRows = section("products").querySelectorAll("tbody tr").length;
    expect(counts).toContain(`${P.tab.products} (${productRows})`);
    expect(counts).toContain(`${P.tab.docs} (${docCount})`);
    expect(counts).toContain(`${P.tab.contacts} (${contactCount})`);
    expect(contactCount).toBe(8); // основной + 7
    cleanup();
    open("observer", observerCard());
    await ready();
    const obs = Array.from(document.querySelectorAll('[data-profile-tabs="main"] a')).map((a) => a.textContent);
    expect(obs).toContain(`${P.tab.contacts} (7)`);
    expect(obs).toContain(`${P.tab.products} (2)`);
    expect(profileView(operatorCard(), "en", { focalPoint: true, tier3: true }).counts.contacts).toBe(8);
    expect(profileView(operatorCard(), "en").counts.contacts).toBe(7);
  });
});

describe("«Контакты» (GEN-08, GEN-13)", () => {
  it("основной первым, шесть видны, остальные по кнопке; mailto только для допустимого адреса", async () => {
    const { user } = open("operator", operatorCard());
    await ready();
    const contacts = section("contacts");
    const root = contacts.querySelector("[data-profile-contacts]") as HTMLElement;
    expect(root.querySelector(".profile-section-heading h2")?.textContent).toBe(P.tab.contacts);
    const cards = () => Array.from(root.querySelectorAll("article.profile-contact-card"));
    const visible = Array.from(root.querySelectorAll(":scope > .profile-contacts-grid article.profile-contact-card"));
    expect(visible).toHaveLength(6);
    expect(cards()[0]!.classList.contains("profile-contact-primary")).toBe(true);
    expect(cards()[0]!.querySelector(".profile-contact-primary-badge")?.textContent).toBe(P.focal);
    expect(cards()[0]!.querySelector("h3")?.textContent).toBe(FOCAL.fullName);
    expect(cards()[0]!.querySelector(".profile-contact-avatar")?.textContent).toBe("FP");
    const extra = root.querySelector("[data-contacts-extra]") as HTMLElement;
    expect(extra.hasAttribute("hidden")).toBe(true);
    expect(extra.hasAttribute("inert")).toBe(true);
    const toggle = within(root).getByRole("button", { name: P.showAllContacts.replace("{count}", "2") });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-controls")).toBe(extra.id);
    await user.click(toggle);
    expect(extra.hasAttribute("hidden")).toBe(false);
    expect(extra.hasAttribute("inert")).toBe(false);
    expect(within(root).getByRole("button", { name: P.collapse }).getAttribute("aria-expanded")).toBe("true");
    // Адрес на example.com: «Контакт недоступен», без «Написать».
    const bad = cards().find((c) => c.querySelector("h3")?.textContent === "Contact Person 2")!;
    expect(bad.textContent).not.toContain(P.contactUnavailable);
    expect(bad.querySelector("a[href^=mailto]")).toBeNull();
    expect(within(bad as HTMLElement).queryByText(P.write)).toBeNull();
    const good = cards().find((c) => c.querySelector("h3")?.textContent === "Contact Person 1")!;
    expect(within(good as HTMLElement).getByText(P.write).closest("a")?.getAttribute("href")).toBe("mailto:person1@works.local");
    expect(good.querySelector("p")?.textContent).toBe("Position 1 · Sales");
    await user.click(within(good as HTMLElement).getByRole("button", { name: P.copyPhoneNumber }));
    expect(await navigator.clipboard.readText()).toBe("+77010000001");
  });

  it("контактное лицо — только роли с focal_point.read и ответ с ключом focalPoint", async () => {
    open("operator", operatorCard());
    await ready();
    expect(within(section("contacts")).getByText(FOCAL.fullName)).toBeTruthy();
    cleanup();
    // Наблюдатель: ключа нет (GEN-13); даже если сервер ошибочно прислал — матрица прав прячет.
    open("observer", observerCard());
    await ready();
    expect(screen.queryByText(FOCAL.fullName)).toBeNull();
    expect(section("contacts").querySelector(".profile-contact-primary")).toBeNull();
    // Эксперт: право на чтение контакта решает матрица; ответ внутренней карточки с ключом focalPoint.
    cleanup();
    open("expert", internalCard(operatorCard()));
    await ready();
    // Эксперту IMBC право `focal_point.read` выдано: основной контакт показан.
    expect(can("expert", "focal_point.read")).not.toBeNull();
    expect(screen.getByText(FOCAL.fullName)).toBeTruthy();
  });

  it("нет контактов — «Контактные лица» с пояснением", async () => {
    const s = sections();
    s.contacts = { contacts: [] };
    open("operator", operatorCard({ verifiedSections: s, focalPoint: null }));
    await ready();
    expect(section("contacts").textContent).toContain(P.contactsEmpty);
    expect(section("contacts").textContent).toContain(P.contactsEmptyHint);
  });
});

describe("contactHref и fileUrl", () => {
  it("contactHref отклоняет javascript:, логин в адресе и зарезервированные хосты", () => {
    expect(contactHref("javascript:alert(1)", "website")).toBe("");
    expect(contactHref("https://user:pw@works.local", "website")).toBe("");
    expect(contactHref("https://works.example.com", "website")).toBe("");
    expect(contactHref("works.localhost", "website")).toBe("");
    expect(contactHref("ftp://works.local", "website")).toBe("");
    expect(contactHref("a@example.org", "email")).toBe("");
    expect(contactHref("a@host.test", "email")).toBe("");
    expect(contactHref("a b@works.local", "email")).toBe("");
    expect(contactHref("a@works.local\nbcc:x@y.local", "email")).toBe("");
    expect(contactHref(null, "email")).toBe("");
    expect(contactHref("works.local", "website")).toBe("https://works.local/");
    expect(contactHref("a@works.local", "email")).toBe("mailto:a@works.local");
  });

  it("fileUrl — только скачиваемый и доступный файл с закреплённой версией", () => {
    const f = file(5) as never;
    expect(fileUrl(f)).toBe(`/api/v1/files/${uuid(105)}/content?version=5`);
    expect(fileUrl(file(5, { canDownload: false }) as never)).toBeNull();
    expect(fileUrl(file(5, { contentAvailable: false, canDownload: false }) as never)).toBeNull();
    expect(fileUrl(lockedFile(5) as never)).toBeNull();
    expect(fileUrl(null)).toBeNull();
  });
});

describe("телефон (NFR-14)", () => {
  it("продукция карточками, в профиле нет table", async () => {
    mockSmallScreen(true);
    open("operator", operatorCard());
    await ready();
    const main = document.getElementById("main-content") as HTMLElement;
    expect(main.querySelector("table")).toBeNull();
    const viewport = section("products").querySelector(".profile-card [data-mobile-cards-viewport]") as HTMLElement;
    expect(viewport).toBeTruthy();
    const cards = Array.from(viewport.querySelectorAll("li.mobile-row-card"));
    expect(cards.length).toBe(3);
    expect(cards[0]!.textContent).toContain(P.capacity);
    // Подпись карточки телефона — «Категория», как в `mobile-cards.js` прототипа.
    expect(cards[0]!.textContent).toContain(P.kv.productCategoryShort);
    expect(cards[0]!.textContent).toContain("Valves");
    expect(Array.from(cards[0]!.querySelectorAll(".badge")).map((b) => b.textContent)).toEqual(["Group A", "Tier 3"]);
    expect(cards[0]!.querySelector("button.mobile-card-open")?.getAttribute("data-fa")).toBe("profile-product-details");
    // B-25: на телефоне один переход — нажатие по карточке; меню с тем же «Карточка товара» не дублируется.
    expect(cards[0]!.querySelector("[data-row-menu]")).toBeNull();
  });
});

describe("тексты на трёх языках", () => {
  it("kk и ru: даты и название разделов", async () => {
    open("operator", operatorCard(), "kk");
    await ready();
    expect(kvValue(section("about"), kk.portal.company.kv.registeredOn).textContent).toBe("06.05.2015");
    cleanup();
    open("operator", operatorCard(), "ru");
    await ready();
    expect(within(section("products")).getByText(ru.portal.company.tab.products, { selector: "h2" })).toBeTruthy();
  });
});

describe("раунд 1: факты Release 2 не теряются (OPR-10, OPR-12)", () => {
  const withSections = (patch: (value: ReturnType<typeof sections>) => void) => {
    const value = sections();
    patch(value);
    return operatorCard({ verifiedSections: value });
  };
  const docItem = (title: string) =>
    within(section("docs")).getByText(title, { selector: "h3" }).closest("article") as HTMLElement;

  it("имя файла сертификата и документа; без имени — запасной текст; версия в имени ссылки", async () => {
    open("operator", withSections((v) => {
      v.documents.documents[0]!.file = { ...v.documents.documents[0]!.file!, originalName: null } as never;
    }));
    await ready();
    expect(docItem("ISO 9001 · C-1").getAttribute("title")).toContain("iso.pdf");
    expect(docItem("Charter doc").getAttribute("title")).toContain(en.profileAttachments.unnamed);
    const link = docItem("ISO 9001 · C-1").querySelector("a")!;
    expect(link.textContent).toBe(P.download);
    expect(link.getAttribute("aria-label")).toBe(`${en.profileAttachments.download.replace("{version}", "8")}: ISO 9001 · C-1`);
  });

  it("статус сертификата сохраняется со сроком и без него", async () => {
    const cert = (id: number, name: string, validity: string, expiresOn: string | null) => ({
      identityId: uuid(id), group: "company", certificateType: null, customTypeName: name, notHeld: false, number: null,
      issuingBody: null, issuedOn: null, expiresOn, verified: true, validity, file: null,
    });
    const V = en.catalogCompany.certificateValidity;
    open("operator", withSections((v) => {
      v.certificates.certificates = [
        cert(41, "C valid open", "valid", null),
        cert(42, "C valid dated", "valid", "2027-01-02"),
        cert(43, "C expired dated", "expired", "2025-01-02"),
        cert(44, "C expired open", "expired", null),
        cert(45, "C absence", "absence", null),
        cert(46, "C unverified", "unverified", "2027-03-04"),
      ] as never;
    }));
    await ready();
    expect(docItem("C valid open").textContent).toContain(`${V.valid} · ${P.validityNone}`);
    expect(docItem("C valid dated").textContent).toContain("Valid until 02.01.2027");
    expect(docItem("C expired dated").textContent).toContain(V.expired);
    expect(docItem("C expired dated").textContent).toContain(`${en.profileCertificates.expiresOn}: 02.01.2025`);
    expect(docItem("C expired open").textContent).toContain(V.expired);
    expect(docItem("C absence").textContent).toContain(V.absence);
    expect(docItem("C unverified").textContent).toContain(V.unverified);
    expect(docItem("C unverified").textContent).toContain(`${en.profileCertificates.expiresOn}: 04.03.2027`);
  });

  it("выписка реестра: имя, размер и ссылка со своей подписью; без имени — «unnamed»", async () => {
    open("operator", operatorCard());
    await ready();
    const row = section("about").querySelector(".profile-doc-row") as HTMLElement;
    expect(row.textContent).toContain("extract.pdf");
    expect(row.textContent).toContain("2 MB");
    // Имя ссылки — без «(необязательно)» из подписи поля загрузки (OPR-09, OPR-13).
    const label = within(row).getByRole("link").getAttribute("aria-label");
    expect(label).toBe(`${en.profileAttachments.download.replace("{version}", "3")}: ${P.registryExtract}`);
    expect(label).not.toMatch(/optional/i);
    for (const locale of [en, ru, kk]) expect(locale.portal.company.registryExtract).not.toMatch(/optional|необязательно|міндетті емес/i);
    cleanup();
    open("operator", withSections((v) => {
      v.products.extract = { ...v.products.extract!, originalName: null } as never;
    }));
    await ready();
    const unnamed = section("about").querySelector(".profile-doc-row") as HTMLElement;
    expect(unnamed.textContent).toContain(en.profileAttachments.unnamed);
    expect(unnamed.querySelector(".profile-file-unavailable")).toBeNull();
  });

  it("разбивка персонала выводится и без общей численности; строка скрыта, когда нет ни одного числа", async () => {
    open("operator", { ...withSections((v) => { (v.personnel as { totalHeadcount: number | null }).totalHeadcount = null; }), headcountTotal: null });
    await ready();
    const staff = kvValue(section("about"), P.kv.employees).textContent ?? "";
    expect(staff).toContain("Engineers: 20, production: 100");
    expect(staff).not.toContain("total");
    cleanup();
    open("operator", { ...withSections((v) => {
      Object.assign(v.personnel as Record<string, unknown>, { totalHeadcount: null, managersCount: null, engineersCount: null, productionWorkersCount: null, nonresidentCount: null });
    }), headcountTotal: null });
    await ready();
    expect(within(section("about")).queryByText(P.kv.employees, { selector: ".kv-label" })).toBeNull();
  });

  it("коды ТН ВЭД компании: основной первым, в карточке «О компании»", async () => {
    open("operator", operatorCard({ tnvedCodes: ["111", "222", "333"], mainTnved: "222" }));
    await ready();
    expect(kvValue(cardOf(P.card.company), en.company.tnved).textContent).toBe("222, 111, 333");
  });

  it("карточка v2 без кодов ТН ВЭД: строка остаётся, значение — прочерк (OPR-09, OPR-10)", async () => {
    open("operator", operatorCard({ tnvedCodes: [], mainTnved: null }));
    await ready();
    const value = kvValue(cardOf(P.card.company), en.company.tnved);
    expect(value.textContent).toBe("—");
    expect(value.querySelector(".catalogue-missing")).toBeTruthy();
  });

  it("галерея: размер и ссылка «Скачать» для текущего снимка", async () => {
    const { user } = open("operator", operatorCard());
    await ready();
    await user.click(section("production").querySelector("button.profile-gallery-preview") as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    // Меньше 1 МБ — в КБ (замечание владельца 06.12.2026, lib/file-size).
    expect(dialog.textContent).toContain("1 KB");
    const link = within(dialog).getByRole("link", { name: new RegExp(en.profileAttachments.download.replace("{version}", "4")) });
    expect(link.getAttribute("href")).toBe(`/api/v1/files/${uuid(104)}/content?version=4`);
    expect(link.tagName).toBe("A");
  });

  it("пустые значения источника показывают прочерк", async () => {
    const v = sections();
    v.main_information.legalInformation = { ...v.main_information.legalInformation, legalName: null, alternativeName: null, directorFullName: null, legalAddress: null } as never;
    open("operator", operatorCard({ verifiedSections: v, legalName: null, nameRu: "ТОО Имя", nameEn: "Name EN" }));
    await ready();
    expect(kvValue(cardOf(P.card.company), P.kv.leader).textContent).toBe("—");
    expect(kvValue(cardOf(P.card.company), P.kv.legalAddress).textContent).toBe("—");
    expect(kvValue(cardOf(P.card.company), P.kv.leader).querySelector(".catalogue-missing")).toBeTruthy();
  });

  it("права: Tier 3 — оператор организации-оператора и директор IMBC (`showProductTier`); контакт — по матрице", () => {
    const card = operatorCard();
    expect(profileRights(card, { role: "operator", organizationType: "operator" })).toEqual({ focalPoint: true, tier3: true });
    expect(profileRights(card, { role: "operator", organizationType: "imbc" }).tier3).toBe(false);
    expect(profileRights(card, { role: "expert", organizationType: "imbc" })).toEqual({ focalPoint: true, tier3: false });
    expect(profileRights(card, { role: "director", organizationType: "imbc" }).tier3).toBe(true);
    expect(profileRights(card, { role: "director", organizationType: "operator" }).tier3).toBe(false);
    expect(profileRights(card, undefined)).toEqual({ focalPoint: false, tier3: false });
    const observer = observerCard();
    expect(profileRights(observer, { role: "observer", organizationType: "observer" })).toEqual({ focalPoint: false, tier3: false });
    // Оператор не-оператор-организации не видит плашку: строки продукции без Tier 3 (виды строк — по правам).
    expect(profileView(card, "en", { focalPoint: false, tier3: false }).counts.products).toBe(2);
  });
});


describe("published company document ZIP", () => {
  function smallPublishedCard() {
    const card = operatorCard({ siteSurvey: null });
    const sections = card.verifiedSections;
    sections.personnel.organisationCharts = [];
    sections.personnel.cvs = [];
    sections.production.photos = [];
    sections.production.equipment = [];
    sections.certificates.certificates[0]!.file!.byteSize = 2;
    sections.documents.documents[0]!.file!.byteSize = 2;
    return card;
  }
  function downloads() {
    const make = vi.fn<(blob: Blob) => string>().mockReturnValue("blob:imbc-zip");
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL = make;
      static revokeObjectURL = vi.fn();
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    return { make, click };
  }
  const fileEndpoint = (n: number) => `/api/v1/files/${uuid(100 + n)}/content?version=${n}`;
  const binary = (n: number) => new Response(Uint8Array.from([n, n + 1]), { headers: { "content-type": "application/octet-stream" } });

  it("downloads only exact published files, including for staff with private working sections", async () => {
    const { make, click } = downloads();
    const card = internalCard(smallPublishedCard());
    const docs = card.selectedSections.find(section => section.kind === "documents")!;
    Object.assign(docs, { basis: "working", state: "working", revisionId: uuid(404), data: {
      documents: [{ ...card.published!.verifiedSections.documents.documents[0]!, file: file(47, { originalName: "private.pdf" }) }],
    }});
    // A second published row referencing the very same version gets no second ZIP entry.
    card.published!.verifiedSections.documents.documents.push({ ...card.published!.verifiedSections.documents.documents[0]!, identityId: uuid(333) });
    const contexts: (string | null)[] = [];
    const fetcher = stubApi({
      "GET /api/auth/me": { body: me("director") },
      [`GET ${API}`]: (_url, init) => {
        contexts.push(new Headers(init?.headers).get("x-imbc-catalog-context"));
        return Response.json(card);
      },
      [`GET ${fileEndpoint(8)}`]: () => binary(8), [`GET ${fileEndpoint(9)}`]: () => binary(9),
    });
    renderRoute(`/companies/${ID}`, { locale: "en" });
    await ready();
    const button = within(section("docs")).getByRole("button", { name: P.downloadAll });
    expect(button.getAttribute("data-fa")).toBe("profile-documents-archive");
    fireEvent.click(button);
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    const reads = fetcher.mock.calls.filter(([url]) => String(url).includes("/api/v1/files/"));
    expect(reads.map(([url]) => String(url))).toEqual([fileEndpoint(8), fileEndpoint(9)]);
    expect(reads.every(([, opts]) => opts?.cache === "no-store" && opts.credentials === "same-origin")).toBe(true);
    expect(contexts.length).toBeGreaterThanOrEqual(3);
    expect(contexts.every(ctx => ctx === catalogDownloadContext(me("director").user))).toBe(true);
    const blob = make.mock.calls[0]![0];
    expect(blob.type).toBe("application/zip");
    const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader(); reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = reject; reader.readAsArrayBuffer(blob);
    });
    const files = unzipSync(new Uint8Array(buffer));
    expect(Object.keys(files)).toEqual(["001_iso.pdf", "002_charter.docx"]);
    expect(Object.values(files).map(bytes => [...bytes])).toEqual([[8, 9], [9, 10]]);
  });

  it("aborts a pending download on account switch, even if the request eventually succeeds", async () => {
    const { make, click } = downloads();
    const card = smallPublishedCard();
    let release!: () => void;
    let signal: AbortSignal | null | undefined;
    const reachedFile = new Promise<void>(resolve => { release = resolve; });
    let finish!: (response: Response) => void;
    const bytes = new Promise<Response>(resolve => { finish = resolve; });
    stubApi({
      "GET /api/auth/me": { body: me("operator") },
      [`GET ${API}`]: { body: card },
      [`GET ${fileEndpoint(8)}`]: (_url, init) => { signal = init?.signal; release(); return bytes; },
      [`GET ${fileEndpoint(9)}`]: () => binary(9),
    });
    const { queryClient } = renderRoute(`/companies/${ID}`, { locale: "en" });
    await ready();
    fireEvent.click(within(section("docs")).getByRole("button", { name: P.downloadAll }));
    await reachedFile;
    await act(async () => { queryClient.setQueryData(meKey, me("observer")); });
    expect(signal?.aborted).toBe(true);
    await act(async () => { finish(binary(8)); });
    expect(make).not.toHaveBeenCalled(); expect(click).not.toHaveBeenCalled();
  });

  it.each([["ru", ru.portal.company.downloadAll], ["kk", kk.portal.company.downloadAll], ["en", P.downloadAll]] as const)(
    "keeps the toolbar and disabled localized action for an empty public card (%s)", async (locale, label) => {
      open("observer", companyPageSchema.parse({ ...base(), certificates: [], siteSurvey: null }), locale);
      await ready();
      const button = within(section("docs")).getByRole("button", { name: label }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(button.parentElement?.firstElementChild?.tagName).toBe("SPAN");
    }
  );

  it.each(["denied-file", "changed-publication", "other-company"] as const)(
    "discards the ZIP if %s is detected without releasing any partial download", async reason => {
      const { make, click } = downloads();
      const card = smallPublishedCard();
      let reads = 0;
      const fetcher = stubApi({
        "GET /api/auth/me": { body: me("operator") },
        [`GET ${API}`]: () => {
          reads++;
          if (reason === "other-company" && reads === 2) return Response.json({ ...card, profileId: uuid(411) });
          if (reason === "changed-publication" && reads === 3) {
            const replacement = smallPublishedCard();
            replacement.verifiedSections.documents.documents[0]!.file!.versionId = uuid(412);
            return Response.json(replacement);
          }
          return Response.json(card);
        },
        [`GET ${fileEndpoint(8)}`]: () => binary(8),
        [`GET ${fileEndpoint(9)}`]: () => reason === "denied-file" ? new Response(null, { status: 403 }) : binary(9),
      });
      renderRoute(`/companies/${ID}`, { locale: "en" });
      await ready();
      fireEvent.click(within(section("docs")).getByRole("button", { name: P.downloadAll }));
      expect((await within(section("docs")).findByRole("alert")).textContent).toBe(en.profileDocuments.archiveFailed);
      expect(make).not.toHaveBeenCalled();
      expect(click).not.toHaveBeenCalled();
      expect(fetcher.mock.calls.filter(([url]) => String(url).includes("/api/v1/files/"))).toHaveLength(reason === "other-company" ? 0 : 2);
    }
  );
});
