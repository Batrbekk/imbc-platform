import { type SectionKind, type SectionRead, type ProductsRead, type ProfileProductWrite } from "@imbc/contracts";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { ProfileReferencePicker } from "@/features/profile/reference-picker";
import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
const messages = { en, kk, ru };
import { stubApi, type ApiReply } from "./support/api";
import { MANUFACTURER, mainSection, overview, ownProfile, uuid } from "./support/profile-fixtures";
import { renderRoute } from "./support/render";

const id = uuid(501); const second = uuid(502);
function sectionApi(kind: SectionKind, data: unknown, replies: Record<string, ApiReply> = {}, overrides: Partial<SectionRead<unknown>> = {}) {
  let current: SectionRead<unknown> = { ...mainSection(), kind, data, ...overrides };
  const writes: { editVersion: number; data: Record<string, unknown> }[] = [];
  const path = `/api/v1/profiles/own/sections/${kind}`;
  const requests = stubApi({
    "GET /api/auth/me": { body: MANUFACTURER }, "GET /api/v1/profiles/own": { body: ownProfile() },
    "GET /api/v1/profiles/own/sections": { body: overview() }, [`GET ${path}`]: () => Response.json(current),
    [`PUT ${path}`]: (_url, init) => {
      const body = JSON.parse(String(init?.body)); writes.push(body);
      current = { ...current, editVersion: current.editVersion + 1, data: { ...(current.data as object), editable: body.data } };
      return Response.json(current);
    }, ...replies,
  });
  return { writes, requests };
}
const emptyPersonnel = { editable: { managersCount: null, engineersCount: null, productionWorkersCount: null, nonresidentCount: null, organisationChartIds: [], cvFileIds: [] },
  totalHeadcount: null, organisationCharts: [], cvs: [] };
const emptyProducts: ProductsRead = { editable: { products: [], unifiedRegisterExtractId: null }, lines: [], extract: null,
  selectedReferences: { commodityTypes: [], tnVed: [], kpved: [], units: [] }, relatedChoices: { sites: [], productCertificates: [] } };
const choices = { items: [], total: 0, page: 1, pageSize: 100 };
const productReplies = {
  "GET /api/v1/profiles/own/sections/products/choices": { body: emptyProducts.relatedChoices },
  ...Object.fromEntries(["commodity_type", "tn_ved", "kpved", "unit"].map((kind) => [`GET /api/v1/dictionaries/${kind}/choices`, { body: choices }])),
};

describe("additional profile editors", () => {
  it("frozen registry facts show available classification names, commodity group and exact capacity unit without current lookups", async () => {
    const names = (en: string) => ({ en, ru: null, kk: null });
    const type = { id: uuid(510), code: "valve", names: names("Valves"), retired: false,
      group: { id: uuid(511), code: "A", names: names("Group A"), retired: false } };
    const tnVed = { id: uuid(512), code: "0000000001", names: names("Classified valve"), retired: false };
    const kpved = { id: uuid(513), code: "25.11", names: names("Metal structures"), retired: false };
    const unit = { id: uuid(514), code: "pieces", names: names("Pieces"), retired: false };
    const row: ProfileProductWrite = { kind: "registry", identityId: id, productionSiteIdentityId: null, note: null, certificateIdentityIds: [] };
    const line: ProductsRead["lines"][number] = { identityId: id, source: "e_ondiris", nameEn: "Registry valve", nameRu: null,
      commodityTypeId: type.id, tnVedCode: tnVed.code, tnVedEntryId: tnVed.id, kpved: [{ code: kpved.code, sourceName: null, entryId: kpved.id }],
      capacityQuantity: "9007199254740993.25", capacityUnitId: unit.id, capacityText: null, inCountryValueShare: "12.5",
      enstruCode: null, enstruName: null, unifiedRegisterRegistrationNumber: "R-1", unifiedRegisterActive: true,
      unifiedRegisterIncludedOn: "2026-01-01", productionSiteIdentityId: null, note: null, certificateIdentityIds: [] };
    const api = sectionApi("products", { ...emptyProducts, editable: { products: [row], unifiedRegisterExtractId: null }, lines: [line], relatedChoices: null,
      selectedReferences: { commodityTypes: [type], tnVed: [tnVed], kpved: [kpved], units: [unit] } }, {}, { profileStatus: "verified", revisionState: "verified" });
    const {user}=renderRoute("/profile/products", { locale: "en" });
    // MFR-02 read view (PP:538): the e-Ondiris card lists the line; «View» opens its details (PP:1005).
    const card=await screen.findByRole("region",{name:en.profileView.registrySource});
    await user.click(within(card).getByRole("button"));expect(screen.queryByRole("menuitem",{name:en.manufacturerProfileWorkspace.rowEdit})).toBeNull();
    await user.click(await screen.findByRole("menuitem",{name:en.profileView.view}));
    const dialog=within(await screen.findByRole("dialog"));
    expect(dialog.getByText("0000000001 — Classified valve")).toBeTruthy();
    expect(dialog.getByText("25.11 — Metal structures")).toBeTruthy();
    // MAN-23: group code and the type name, not the internal type code.
    expect(dialog.getByText("A · Valves")).toBeTruthy();
    // Exact numeric capacity with the unit name (no floating-point rounding).
    expect(dialog.getByText("9,007,199,254,740,993.25 Pieces")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: en.profileProducts.nameEn })).toBeNull();
    expect(api.requests.mock.calls.some(([url]) => String(url).includes("/choices") || String(url).includes("/adata"))).toBe(false);
  });

  it("personnel computes the total and saves a partial draft with optional CVs empty", async () => {
    const api = sectionApi("personnel", emptyPersonnel);
    const { user } = renderRoute("/profile/personnel", { locale: "en" });
    await user.type(await screen.findByRole("spinbutton", { name: en.profilePersonnel.managersCount }), "4");
    await user.type(screen.getByRole("spinbutton", { name: en.profilePersonnel.engineersCount }), "5");
    await user.type(screen.getByRole("spinbutton", { name: en.profilePersonnel.productionWorkersCount }), "6");
    // MFR-01 / P2-10 (wave 2): the manufacturer enters non-citizens, as in the prototype; citizens = total − non-citizens.
    const foreign = screen.getByRole("spinbutton", { name: en.profilePersonnel.nonCitizenCount });
    // PP:479: итог и доля граждан — плашки `<output>` (роль status), не поля ввода (живая сверка 07.12.2026, п. 5).
    const share = screen.getByRole("status", { name: en.profilePersonnel.citizenSharePct });
    expect(share.textContent).toBe("—");
    await user.type(foreign, "15"); expect(share.textContent).toContain("0%");
    await user.clear(foreign); await user.type(foreign, "6"); expect(share.textContent).toContain("60%");
    expect(screen.getByRole("status", { name: en.profilePersonnel.totalHeadcount }).textContent).toBe("15");
    // P1-№6 (designer pack 1): one non-citizen field only — «Of whom non-residents» is gone, and the write omits the
    // residency count so the server keeps the stored value.
    expect(screen.queryByRole("spinbutton", { name: en.profileView.nonResidents })).toBeNull();
    expect(screen.queryByText(en.profileView.nonResidents)).toBeNull();
    await user.click(screen.getByRole("button", { name: en.profileEditor.save })); await screen.findByText(en.profileEditor.saved);
    const editable: Record<string, unknown> = { ...emptyPersonnel.editable };
    delete editable.nonresidentCount;
    expect(api.writes[0].data).toEqual({ ...editable, managersCount: 4, engineersCount: 5, productionWorkersCount: 6, citizenCount:9 });
    expect(api.writes[0].data).not.toHaveProperty("nonresidentCount");
    expect(api.writes[0].data).not.toHaveProperty("totalHeadcount");
    expect(api.writes[0].data).not.toHaveProperty("citizenSharePct");
  });

  it("MFR-01: more non-citizens than staff shows a localized error under the field; equal is allowed; categories keep the entered non-citizens", async () => {
    for (const locale of ["ru", "kk", "en"] as const) {
      const m = messages[locale];
      sectionApi("personnel", { ...emptyPersonnel, editable: { ...emptyPersonnel.editable, managersCount: 1, engineersCount: 2, productionWorkersCount: 3, citizenCount: 4, nonresidentCount: 1 }, totalHeadcount: 6 });
      const view = renderRoute("/profile/personnel", { locale });
      const foreign = await screen.findByRole("spinbutton", { name: m.profilePersonnel.nonCitizenCount });
      // Stored citizens 4 of 6 → 2 non-citizens; the stored residency count is not shown (P1-№6).
      expect((foreign as HTMLInputElement).value).toBe("2");
      expect(screen.queryByRole("spinbutton", { name: m.profileView.nonResidents })).toBeNull();
      await view.user.clear(foreign); await view.user.type(foreign, "7");
      expect(await screen.findByText(m.profileEditor.errors.noncitizen_exceeds_total)).toBeTruthy();
      expect(foreign.getAttribute("aria-invalid")).toBe("true");
      await view.user.clear(foreign); await view.user.type(foreign, "6");
      expect(screen.queryByText(m.profileEditor.errors.noncitizen_exceeds_total)).toBeNull();
      // A bigger category keeps 6 non-citizens: citizens follow the total.
      const managers = screen.getByRole("spinbutton", { name: m.profilePersonnel.managersCount });
      await view.user.clear(managers); await view.user.type(managers, "5");
      expect((foreign as HTMLInputElement).value).toBe("6");
      expect(screen.getByRole("status", { name: m.profilePersonnel.totalHeadcount }).textContent).toBe("10");
      cleanup();
    }
  });

  it("documents honor the dictionary custom-name flag and save only editable fields", async () => {
    // MAN-37: дополнительный документ правится в окне записи (`showRowForm`) карточки «Дополнительные документы»;
    // файл в окне обязателен, поэтому строка берётся сохранённой — с файлом и без типа.
    const file = { fileId: second, versionId: uuid(503), versionNumber: 1, originalName: "evidence.pdf", byteSize: 2048,
      mediaType: "application/pdf", contentAvailable: true, uploadedAt: "2026-11-20T10:00:00Z", canDownload: true };
    const saved = { identityId: uuid(504), documentTypeId: null, customName: null, fileId: second };
    const api = sectionApi("documents", { editable: { documents: [saved] }, documents: [{ identityId: saved.identityId, documentType: null, status: "uploaded", file }], requiredTypes: [], requirementSource: "current" }, {
      "GET /api/v1/dictionaries/document_type/choices": { body: { ...choices, total: 1, items: [{ id, code: "named", name: "Named document", parentCode: null, customNameAllowed: true }] } },
    });
    const { user } = renderRoute("/profile/documents", { locale: "en" });
    // Строка файла: имя, размер в КБ и действия «Просмотреть / Заменить / Удалить» (замечание владельца 06.12.2026).
    const line = (await screen.findAllByText("evidence.pdf"))[0]!.closest(".mfr-file") as HTMLElement;
    expect(line.textContent).toContain("2 KB");
    expect(within(line).getByRole("button", { name: en.profileView.view })).toBeTruthy();
    await user.click(within(line).getByRole("button", { name: en.profileView.replace }));
    const dialog = within(await screen.findByRole("dialog"));
    await waitFor(() => expect((dialog.getByRole("button", { name: en.profileDocuments.type }) as HTMLButtonElement).disabled).toBe(false));
    expect(dialog.queryByRole("textbox", { name: en.profileDocuments.name })).toBeNull();
    await user.click(dialog.getByRole("button", { name: en.profileDocuments.type })); await user.click(await screen.findByRole("option", { name: "Named document" }));
    await user.type(await dialog.findByRole("textbox", { name: en.profileDocuments.name }), "Additional evidence");
    await user.click(dialog.getByRole("button", { name: en.manufacturerProfileWorkspace.rowApply }));
    await user.click(screen.getByRole("button", { name: en.profileEditor.save })); await screen.findByText(en.profileEditor.saved);
    const row = (api.writes[0].data.documents as Record<string, unknown>[])[0];
    expect(row).toMatchObject({ documentTypeId: id, customName: "Additional evidence", fileId: second });
    expect(Object.keys(row).sort()).toEqual(["identityId", "documentTypeId", "customName", "fileId"].sort());
  });

  it("ISO absence clears held fields and stays an explicit declaration in the write DTO", async () => {
    const iso = { id, code: "ISO 9001", names: { en: "ISO 9001", ru: null, kk: null }, customNameAllowed: false };
    const row = { identityId: second, group: "company", certificateTypeId: id, customTypeName: null, notHeld: false, number: "N-1", issuingBody: "Body", issuedOn: "2026-01-01", expiresOn: null, fileId: null };
    const api = sectionApi("certificates", { editable: { certificates: [row] }, certificates: [{ ...row, certificateType: iso, status: "uploaded", file: null }], requiredTypes: [iso], requirementSource: "current" }, {
      "GET /api/v1/dictionaries/certificate_type/choices": { body: { ...choices, total: 1, items: [{ id, code: "ISO 9001", name: "ISO 9001", parentCode: null }] } },
    });
    const { user } = renderRoute("/profile/certificates", { locale: "en" });
    await user.click(await screen.findByRole("checkbox", { name: en.profileCertificates.notHeld }));
    let prompt=within(await screen.findByRole("alertdialog"));
    await user.click(prompt.getByRole("button",{name:en.portal.ui.cancel}));
    // PP:518: у ISO строка файла с номером сертификата; после отмены она на месте, флажок снят.
    expect(screen.getByText("N-1").closest(".mfr-file")).toBeTruthy();
    expect((screen.getByRole("checkbox",{name:en.profileCertificates.notHeld}) as HTMLInputElement).checked).toBe(false);
    await user.click(screen.getByRole("checkbox",{name:en.profileCertificates.notHeld}));
    prompt=within(await screen.findByRole("alertdialog"));await user.click(prompt.getByRole("button",{name:en.profileCertificates.confirmAbsent}));
    expect(screen.queryByText("N-1")).toBeNull();
    expect((screen.getByRole("checkbox",{name:en.profileCertificates.notHeld}) as HTMLInputElement).checked).toBe(true);
    // PP:521: отсутствие видно по флажку; в шапке карточки снова «Добавить сертификат», без отдельной плашки.
    expect(screen.queryByText(en.profileRecords.status.not_held)).toBeNull();
    const isoCard = screen.getByRole("checkbox", { name: en.profileCertificates.notHeld }).closest(".mfr-card") as HTMLElement;
    expect(within(isoCard).getByRole("button", { name: en.profileCertificates.add })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: en.profileEditor.save })); await screen.findByText(en.profileEditor.saved);
    expect((api.writes[0].data.certificates as unknown[])[0]).toEqual({ ...row, notHeld: true, number: null, issuingBody: null, issuedOn: null });
  });

  it("shows the current linked product names on a product certificate without exposing technical identifiers",async()=>{
    const row:import("@imbc/contracts").CertificatesWrite["certificates"][number]={identityId:second,group:"product",certificateTypeId:null,customTypeName:null,notHeld:false,number:"T-1",issuingBody:null,issuedOn:null,expiresOn:null,fileId:null};
    sectionApi("certificates",{editable:{certificates:[row]},certificates:[{identityId:second,certificateType:null,status:"missing",file:null}],requiredTypes:[],requirementSource:"current"},{
      "GET /api/v1/profiles/own/sections/certificates/choices":{body:{requiredTypes:[],productLinks:[{certificateIdentityId:second,productIdentityId:id,nameEn:"Valve assembly",nameRu:"Клапан"}]}},
      "GET /api/v1/dictionaries/certificate_type/choices":{body:choices},
    });
    renderRoute("/profile/certificates",{locale:"en"});expect(await screen.findByText("Valve assembly")).toBeTruthy();expect(screen.queryByText(id)).toBeNull();
  });

  it("MAN-23/33: changing the products of a certificate stays in the dialog until Save and pins the displayed product revision", async () => {
    const type={id,code:"ASME",names:{en:"ASME",ru:null,kk:null},customNameAllowed:false};
    const row={identityId:second,group:"product",certificateTypeId:id,customTypeName:null,notHeld:false,number:"QA-1",issuingBody:null,issuedOn:null,expiresOn:null,fileId:uuid(503)};
    const p1=uuid(601),p2=uuid(602),rev=uuid(603);
    const api=sectionApi("certificates",{editable:{certificates:[row]},certificates:[{identityId:second,certificateType:type,status:"uploaded",file:null}],requiredTypes:[],requirementSource:"current"},{
      "GET /api/v1/profiles/own/sections/certificates/choices?productChoices=1":{body:{requiredTypes:[],productLinks:[{certificateIdentityId:second,productIdentityId:p1,nameEn:"Valve one",nameRu:null}],
        productChoices:{revisionId:rev,editVersion:9,items:[{identityId:p1,nameEn:"Valve one",nameRu:null},{identityId:p2,nameEn:"Valve two",nameRu:null}]}}},
      "GET /api/v1/dictionaries/certificate_type/choices":{body:{...choices,total:1,items:[{id,code:"ASME",name:"ASME",parentCode:null}]}},
    });
    const {user}=renderRoute("/profile/certificates",{locale:"en"});
    const launch=async()=>{const button=await screen.findByRole("button",{name:new RegExp(en.profileView.replace)});await user.click(button);
      const dlg=within(screen.getByRole("dialog"));await user.click(dlg.getByRole("button",{name:en.profileCertificates.linkedProducts}));
      return dlg;};
    const dlg=await launch();
    const first=await screen.findByRole("checkbox",{name:"Valve one"}),other=screen.getByRole("checkbox",{name:"Valve two"});
    expect((first as HTMLInputElement).checked).toBe(true);
    await user.click(other);await user.keyboard("{Escape}");expect(api.writes).toHaveLength(0);
    await user.click(dlg.getByRole("button",{name:en.manufacturerProfileWorkspace.rowApply}));
    await user.click(screen.getByRole("button",{name:en.profileEditor.save}));await screen.findByText(en.profileEditor.saved);
    expect(api.writes[0]?.data.productLinkEdits).toEqual({revisionId:rev,editVersion:9,changes:[{certificateId:second,productIds:[p1,p2]}]});
  });

  const editProduct=async(user:ReturnType<typeof renderRoute>["user"],lang:"en"|"ru"="en")=>{
    const m=lang==="en"?en:ru;
    const table=await screen.findByRole("table",{name:m.profileProducts.manualRows});
    await user.click(within(table).getByRole("button"));await user.click(await screen.findByRole("menuitem",{name:m.manufacturerProfileWorkspace.rowEdit}));
  };
  const commitRow=async(user:ReturnType<typeof renderRoute>["user"],lang:"en"|"ru"="en")=>user.click(within(screen.getByRole("dialog")).getByRole("button",{name:(lang==="en"?en:ru).manufacturerProfileWorkspace.rowApply}));

  // A-31, SYS-06: an empty «Add product» is not added — the Russian and English names are required, each with its own
  // error under the field; the first invalid field is focused and the typed values stay.
  it("A-31: refuses an empty manual product with errors under both names and adds it once both are entered", async () => {
    const api = sectionApi("products", emptyProducts, productReplies);
    const { user } = renderRoute("/profile/products", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: en.profileProducts.add }));
    const dialog = within(screen.getByRole("dialog"));
    const nameEn = dialog.getByRole("textbox", { name: en.profileProducts.nameEn }), nameRu = dialog.getByRole("textbox", { name: en.profileProducts.nameRu });
    expect([nameEn.getAttribute("aria-required"), nameRu.getAttribute("aria-required")]).toEqual(["true", "true"]);
    await commitRow(user);
    expect(document.getElementById(nameEn.getAttribute("aria-describedby")!)?.textContent).toBe(en.profileEditor.errors.product_name_en_required);
    expect(document.getElementById(nameRu.getAttribute("aria-describedby")!)?.textContent).toBe(en.profileEditor.errors.product_name_ru_required);
    await waitFor(() => expect(document.activeElement).toBe(nameRu));
    await user.type(nameEn, "Valve"); await commitRow(user);
    expect((nameEn as HTMLInputElement).value).toBe("Valve");
    expect(nameRu.getAttribute("aria-invalid")).toBe("true");
    await user.type(nameRu, "Клапан"); await commitRow(user);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByRole("row", { name: /Valve/ })).toBeTruthy();
    expect(api.writes).toHaveLength(0);
  });
  // A-36: the editor table shows the capacity with its localized unit, as the read view does.
  it("A-36: the editor table shows the stored capacity with its unit", async () => {
    const unit = { id: uuid(530), code: "pieces", names: { en: "Pieces", ru: "Штуки", kk: null }, retired: false };
    const row: ProfileProductWrite = { kind: "manual", identityId: id, nameEn: "Beam", nameRu: "Балка", commodityTypeId: null,
      tnVedEntryId: null, kpvedEntryIds: [], capacityQuantity: "120", capacityUnitId: unit.id, productionSiteIdentityId: null, note: null, certificateIdentityIds: [] };
    sectionApi("products", { ...emptyProducts, editable: { products: [row], unifiedRegisterExtractId: null },
      selectedReferences: { ...emptyProducts.selectedReferences, units: [unit] } }, productReplies);
    renderRoute("/profile/products", { locale: "ru" });
    const table = await screen.findByRole("table", { name: ru.profileProducts.manualRows });
    expect(within(table).getByText("120 шт./год")).toBeTruthy();
  });
  it("manual products keep exact capacity and the manufacturer's own local content share", async () => {
    const row: ProfileProductWrite = { kind: "manual", identityId: id, nameEn: "Valve", nameRu: "Клапан", commodityTypeId: null,
      tnVedEntryId: null, kpvedEntryIds: [], capacityQuantity: null, capacityUnitId: null, productionSiteIdentityId: null, note: null, certificateIdentityIds: [] };
    const api = sectionApi("products", { ...emptyProducts, editable: { products: [row], unifiedRegisterExtractId: null } }, productReplies);
    const { user } = renderRoute("/profile/products", { locale: "en" });
    await editProduct(user);
    await user.type(await screen.findByRole("textbox", { name: en.profileProducts.capacity }), "9007199254740993.123456789");
    await user.type(screen.getByRole("textbox", { name: en.profileProducts.dvc }), "57.25");
    await commitRow(user);
    await user.click(screen.getByRole("button", { name: en.profileEditor.save })); await screen.findByText(en.profileEditor.saved);
    expect((api.writes[0].data.products as ProfileProductWrite[])[0]).toMatchObject({ capacityQuantity: "9007199254740993.123456789", kind: "manual" });
    expect((api.writes[0].data.products as Record<string, unknown>[])[0]).toHaveProperty("inCountryValueShare", "57.25");
  });

  it("MAN-23: identifies the duplicate in the row submitted for correction", async () => {
    const original: ProfileProductWrite = { kind: "manual", identityId: id, nameEn: "Valve", nameRu: "Клапан",
      commodityTypeId: null, tnVedEntryId: null, kpvedEntryIds: [], capacityQuantity: null, capacityUnitId: null,
      productionSiteIdentityId: null, note: null, certificateIdentityIds: [] };
    sectionApi("products", { ...emptyProducts, editable: {
      ...emptyProducts.editable, products: [original, { ...original, nameEn: "Pump", identityId: second }],
    } }, { ...productReplies, "PUT /api/v1/profiles/own/sections/products": () => Response.json({
      type: "about:blank", status: 400, title: "Validation", code: "validation",
      errors: [{ path: "products.1", code: "duplicate_product" }],
    }, { status: 400, headers: { "content-type": "application/problem+json" } }) });
    const { user } = renderRoute("/profile/products", { locale: "en" });
    const edited = await screen.findByRole("row", { name: /Pump/ });
    await user.click(within(edited).getByRole("button"));
    await user.click(await screen.findByRole("menuitem", { name: en.manufacturerProfileWorkspace.rowEdit }));
    await user.type(within(screen.getByRole("dialog")).getByRole("textbox", { name: en.profileProducts.nameEn }), "{Backspace} corrected");
    await commitRow(user);
    await user.click(screen.getByRole("button", { name: en.profileEditor.save }));
    const message = en.profileEditor.errors.duplicate_product;
    expect(await within(edited).findByText(message)).toBeTruthy();
    expect(within(screen.getByRole("row", { name: /^Valve/ })).queryByText(message)).toBeNull();
  });

  it("MAN-11/23: adding a site keeps the company website and unsaved product fields, then selects its persisted ID", async () => {
    const original=mainSection(); original.data.editable.website="https://example.local/company";
    const endpoint="/api/v1/profiles/own/sections/main_information", region=uuid(590), site=uuid(591);
    const mainWrites: unknown[]=[];
    const state=sectionApi("products",emptyProducts,{...productReplies,
      ["GET "+endpoint]:{body:original},
      ["PUT "+endpoint]:(_url,init)=>{
        const b=JSON.parse(String(init?.body));mainWrites.push(b);
        return Response.json({...original,editVersion:original.editVersion+1,data:{...original.data,editable:{...b.data,sites:[{...b.data.sites[0],identityId:site}]}}});
      },
      "GET /api/v1/dictionaries/region/choices":{body:{...choices,total:1,items:[{id:region,code:"region",name:"North region",parentCode:null}]}},
    });
    const {user}=renderRoute("/profile/products",{locale:"en"});
    await user.click(await screen.findByRole("button",{name:en.profileProducts.add}));
    const dialog=within(screen.getByRole("dialog"));
    await user.type(dialog.getByRole("textbox",{name:new RegExp(en.profileProducts.nameEn)}),"Valve North");
    await user.type(dialog.getByRole("textbox",{name:new RegExp(en.profileProducts.nameRu)}),"Клапан");
    await user.click(dialog.getByRole("button",{name:en.profileProducts.inlineAdd}));
    await user.click(dialog.getByRole("button",{name:en.profileView.region}));
    await user.click(await screen.findByRole("option",{name:"North region"}));
    await user.type(dialog.getByRole("textbox",{name:new RegExp(en.profileView.siteAddress)}),"North workshop");
    await user.click(dialog.getByRole("button",{name:en.profileProducts.inlineConfirm}));
    await waitFor(()=>expect(mainWrites).toEqual([{editVersion:original.editVersion,data:{...original.data.editable,
      sites:[{identityId:null,regionId:region,address:"North workshop",city:null}]}}]));
    await waitFor(()=>expect(dialog.getByRole("button",{name:en.profileProducts.site}).textContent).toContain("North workshop"));
    expect((dialog.getByRole("textbox",{name:new RegExp(en.profileProducts.nameEn)}) as HTMLInputElement).value).toBe("Valve North");
    await commitRow(user);await user.click(screen.getByRole("button",{name:en.profileEditor.save}));
    await screen.findByText(en.profileEditor.saved);
    expect(state.writes[0]?.data.products).toMatchObject([{nameEn:"Valve North",productionSiteIdentityId:site}]);
  });

  it("MAN-23: the site hint appears only while there is no saved site and the inline creation is available", async () => {
    const row: ProfileProductWrite = { kind: "manual", identityId: id, nameEn: "Valve", nameRu: "Клапан", commodityTypeId: null,
      tnVedEntryId: null, kpvedEntryIds: [], capacityQuantity: null, capacityUnitId: null, productionSiteIdentityId: null, note: null, certificateIdentityIds: [] };
    const hint = en.profileProducts.siteHint.replace("{section}", en.profileEditor.sections.main_information);
    sectionApi("products", { ...emptyProducts, editable: { products: [row], unifiedRegisterExtractId: null } }, productReplies);
    const first=renderRoute("/profile/products", { locale: "en" });await editProduct(first.user);
    expect(await screen.findByText(hint)).toBeTruthy();
    cleanup();
    sectionApi("products", { ...emptyProducts, editable: { products: [{ ...row, productionSiteIdentityId: second }], unifiedRegisterExtractId: null } }, {
      ...productReplies,
      "GET /api/v1/profiles/own/sections/products/choices": {
        body: { sites: [{ identityId: second, address: "North workshop", city: "Almaty", regionId: null }], productCertificates: [] },
      },
    });
    const secondRoute=renderRoute("/profile/products", { locale: "en" });await editProduct(secondRoute.user);
    await screen.findByRole("textbox", { name: en.profileProducts.capacity });
    await waitFor(() => expect(within(screen.getByRole("dialog")).getByText("Almaty, North workshop")).toBeTruthy());
    expect(screen.queryByText(hint)).toBeNull();
  });

  it("MAN-23: shows litre and legacy annual units using dictionary identities, without offering arbitrary forecast units", async () => {
    sectionApi("products",emptyProducts,{...productReplies,
      "GET /api/v1/dictionaries/unit/choices": {body:{...choices,total:3,items:[
        {id,code:"L",name:"L",parentCode:null},{id:second,code:"sets",name:"Sets",parentCode:null},
        {id:uuid(555),code:"hours",name:"Hours",parentCode:null},
      ]}},
    });
    const {user}=renderRoute("/profile/products",{locale:"en"});
    await user.click(await screen.findByRole("button",{name:en.profileProducts.add}));
    const d=within(screen.getByRole("dialog"));
    await user.click(d.getByRole("button",{name:en.profileProducts.unit}));
    await user.click(await screen.findByRole("option",{name:en.profileProducts.annualLitres}));
    expect(d.getByRole("button",{name:en.profileProducts.unit}).textContent).toContain(en.profileProducts.annualLitres);
    await user.click(d.getByRole("button",{name:en.profileProducts.unit}));
    expect(await screen.findByRole("option",{name:en.profileProducts.annualSets})).toBeTruthy();
    expect(screen.queryByRole("option",{name:"Hours"})).toBeNull();
  });

  it("MAN-23: product types are offered with their group in the interface language and an ungrouped type gets a clear error", async () => {
    const row: ProfileProductWrite = { kind: "manual", identityId: id, nameEn: "Valve", nameRu: "Клапан", commodityTypeId: null,
      tnVedEntryId: null, kpvedEntryIds: [], capacityQuantity: "1", capacityUnitId: null, productionSiteIdentityId: null, note: null, certificateIdentityIds: [] };
    const typeId = uuid(520);
    const api = sectionApi("products", { ...emptyProducts, editable: { products: [row], unifiedRegisterExtractId: null } }, {
      ...productReplies,
      "GET /api/v1/dictionaries/commodity_type/choices": (url) => Response.json({ ...choices, total: 1, items:
        url.searchParams.get("scope") === "product" && url.searchParams.get("lang") === "ru"
          ? [{ id: typeId, code: "metal_structures", name: "Металлоконструкции", parentCode: "D" }] : [] }),
      "PUT /api/v1/profiles/own/sections/products": () => Response.json({ type: "about:blank", title: "x", status: 400, code: "validation",
        errors: [{ path: "products.0.commodityTypeId", code: "reference_invalid" }] }, { status: 400, headers: { "content-type": "application/problem+json" } }),
    });
    const { user } = renderRoute("/profile/products", { locale: "ru" });
    await editProduct(user,"ru");
    await user.click(await screen.findByRole("button", { name: ru.profileProducts.type }));
    await user.click(await screen.findByRole("option", { name: "D · Металлоконструкции" }));
    await commitRow(user,"ru");
    await user.click(screen.getByRole("button", { name: ru.profileEditor.save }));
    await user.click(await screen.findByRole("button",{name:ru.manufacturerProfileWorkspace.rowErrors}));
    expect(await screen.findByText(ru.profileEditor.errors.commodity_type_ungrouped)).toBeTruthy();
    expect(screen.queryByText(ru.profileEditor.errors.reference_invalid)).toBeNull();
    expect(api.requests.mock.calls.some(([url]) => String(url).includes("commodity_type/choices") && String(url).includes("scope=product"))).toBe(true);
  });

  it("production saves incomplete equipment (equipment stays optional, MAN-41) and rejects percentage precision before sending", async () => {
    const api = sectionApi("production", { editable: { areaSqm: null, workshopCount: null, utilisationPercent: null, processEntryIds: [], photoIds: [], equipment: [] },
      photos: [], equipmentPhotos: [], selectedReferences: { processes: [], equipmentTypes: [] }, productChoices: [] }, {
      "GET /api/v1/profiles/own/sections/production/choices": { body: [] },
      "GET /api/v1/dictionaries/process/choices": { body: choices }, "GET /api/v1/dictionaries/equipment_type/choices": { body: choices },
    }, { completeness: { percent: 100, missing: [] } });
    const { user } = renderRoute("/profile/production", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: en.profileProduction.add }));
    // A-31, SYS-06: an empty equipment row is not added — the name is required, its error is under the field and focused.
    await commitRow(user);
    const name = within(screen.getByRole("dialog")).getByRole("textbox", { name: en.profileProduction.name });
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(name.getAttribute("aria-describedby")!)?.textContent).toBe(en.profileEditor.errors.equipment_name_required);
    await waitFor(() => expect(document.activeElement).toBe(name));
    await user.type(name, "Lathe");
    await commitRow(user);
    expect(screen.queryByRole("dialog")).toBeNull();
    const utilisation = screen.getByRole("textbox", { name: en.profileProduction.utilisationPercent });
    await user.type(utilisation, "99.999"); await user.click(screen.getByRole("button", { name: en.profileEditor.save }));
    expect(await screen.findByText(en.profileEditor.errors.decimal_precision)).toBeTruthy(); expect(api.writes).toHaveLength(0);
    await user.clear(utilisation); await user.type(utilisation, "99.99");
    await user.click(screen.getByRole("button", { name: en.profileEditor.save })); await screen.findByText(en.profileEditor.saved);
    expect(api.writes[0].data).toMatchObject({ utilisationPercent: "99.99", equipment: [{ name: "Lathe", typeId: null, quantity: null, photoId: null, productIdentityIds: [] }] });
  });
});

function Picker() {
  const [value, setValue] = useState<string | null>(null);
  return <ProfileReferencePicker kind="tn_ved" path="tnVed" label="TN VED" value={value} selected={[]} disabled={false} errors={{}} onChange={setValue} />;
}
it("TN VED pages retain a selected leading-zero code after another search, without downloading the whole catalogue", async () => {
  const requests = stubApi({ "GET /api/v1/dictionaries/tn_ved/choices": (url) => Response.json({ ...choices,
    total: url.searchParams.get("q") ? 0 : 12000, page: Number(url.searchParams.get("page")),
    items: url.searchParams.get("q") ? [] : [{ id, code: "0000000001", name: "First classification", parentCode: null }],
  }) });
  const { user } = renderRoute("/", { locale: "en", routes: [{ path: "/", element: <Picker /> }] });
  await waitFor(() => expect((screen.getByRole("button", { name: "TN VED" }) as HTMLButtonElement).disabled).toBe(false));
  // MFR-01 (wave 2): search and page controls live inside the choice popover, not next to the field.
  expect(screen.queryByRole("searchbox", { name: "Search: TN VED" })).toBeNull();
  expect(screen.queryByRole("button", { name: en.profileRecords.next })).toBeNull();
  await user.click(screen.getByRole("button", { name: "TN VED" }));
  await user.click(await screen.findByRole("button", { name: en.profileRecords.next }));
  await waitFor(() => expect(requests.mock.calls.some(([url]) => String(url).includes("page=2"))).toBe(true));
  await user.click(await screen.findByRole("option", { name: "0000000001 — First classification" }));
  expect(screen.getByRole("button", { name: "TN VED" }).textContent).toContain("0000000001");
  await user.click(screen.getByRole("button", { name: "TN VED" }));
  await user.type(await screen.findByRole("searchbox", { name: "Search: TN VED" }), "not found");
  await waitFor(() => expect(requests.mock.calls.some(([url]) => String(url).includes("q=not+found"))).toBe(true));
  expect(await screen.findByText(en.portal.ui.noResults)).toBeTruthy();
  expect(screen.getByRole("button", { name: "TN VED" }).textContent).toContain("0000000001");
  expect(requests.mock.calls.length).toBeLessThan(10);
});

it("MFR-01: equipment type and main processes search inside their popover; a single page shows no page controls", async () => {
  const type = uuid(610), process = uuid(611);
  const equipment = (url: URL) => Response.json({ ...choices, total: url.searchParams.get("q") === "zz" ? 0 : 2,
    items: url.searchParams.get("q") === "zz" ? [] : [{ id: type, code: "lathe", name: "Lathe", parentCode: null }, { id: uuid(612), code: "press", name: "Press", parentCode: null }] });
  const requests = sectionApi("production", { editable: { areaSqm: null, workshopCount: null, utilisationPercent: null, processEntryIds: [], photoIds: [], equipment: [] },
    photos: [], equipmentPhotos: [], selectedReferences: { processes: [], equipmentTypes: [] }, productChoices: [] }, {
    "GET /api/v1/profiles/own/sections/production/choices": { body: [] },
    "GET /api/v1/dictionaries/process/choices": { body: { ...choices, total: 1, items: [{ id: process, code: "welding", name: "Welding", parentCode: null }] } },
    "GET /api/v1/dictionaries/equipment_type/choices": equipment,
  }, { completeness: { percent: 100, missing: [] } });
  const { user } = renderRoute("/profile/production", { locale: "en" });
  // Пока справочник грузится, кнопка выбора выводится отдельным неактивным элементом — берём её заново.
  const processesButton = () => screen.getByRole("button", { name: en.profileProduction.processes }) as HTMLButtonElement;
  await screen.findByRole("button", { name: en.profileProduction.processes });
  expect(screen.queryByText(en.profileRecords.searchReference.replace("{label}", "").trim(), { exact: false })).toBeNull();
  expect(screen.queryByRole("button", { name: en.profileRecords.next })).toBeNull();
  await waitFor(() => expect(processesButton().disabled).toBe(false));
  await user.click(processesButton());
  // Замечание владельца 06.12.2026: у процессов и типов оборудования — только название, без служебного кода.
  await user.click(await screen.findByRole("option", { name: "Welding" }));
  expect(await screen.findByText("Welding")).toBeTruthy();
  expect(screen.queryByText(/welding —/)).toBeNull();
  await user.click(screen.getByRole("button", { name: en.profileProduction.add }));
  const dialog = await screen.findByRole("dialog");
  const pickerButton = () => within(dialog).getByRole("button", { name: en.profileProduction.type }) as HTMLButtonElement;
  expect(within(dialog).queryByRole("searchbox", { name: en.profileRecords.searchReference.replace("{label}", en.profileProduction.type) })).toBeNull();
  expect(within(dialog).queryByRole("button", { name: en.profileRecords.previous })).toBeNull();
  await waitFor(() => expect(pickerButton().disabled).toBe(false));
  await user.click(pickerButton());
  const search = await screen.findByRole("searchbox", { name: en.profileRecords.searchReference.replace("{label}", en.profileProduction.type) });
  await user.type(search, "zz");
  expect(await screen.findByText(en.portal.ui.noResults)).toBeTruthy();
  await user.clear(search);
  await user.click(await screen.findByRole("option", { name: "Lathe" }));
  expect(pickerButton().textContent).toContain("Lathe");
  expect(pickerButton().textContent).not.toContain("lathe —");
  expect(requests.requests.mock.calls.some(([url]) => String(url).includes("equipment_type/choices") && String(url).includes("q=zz"))).toBe(true);
});
