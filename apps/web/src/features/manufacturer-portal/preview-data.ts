// Данные карточки OP-03 для предпросмотра производителя (P:187): опубликованная редакция разделов и признаки кабинета.
import {
  catalogCommodityGroups,
  catalogCompanyNames,
  type CatalogPublicCompany,
  type CatalogVerifiedSections,
  type ManufacturerPortal,
  type ManufacturerPreview,
  type UpdateStatus,
} from "@imbc/contracts";

/** Every OP-03 section can render its own empty state before a manufacturer has filled it in. */
const emptySections: CatalogVerifiedSections = {
  main_information: {description: null, logo: null, website: null, companyPhone: null, contactEmail: null, regions: [], sites: [],
    legalInformation: {legalName:null,alternativeName:null,legalForm:null,directorFullName:null,stateRegisteredOn:null,legalAddress:null,founders:[],oked:[]},
    registry:{registered:null,firstInclusionOn:null}},
  contacts:{contacts:[]},
  personnel:{managersCount:null,engineersCount:null,productionWorkersCount:null,nonresidentCount:null,totalHeadcount:null,organisationCharts:[],cvs:[]},
  products:{lines:[],extract:null,selectedReferences:{commodityTypes:[],tnVed:[],kpved:[],units:[]}},
  production:{areaSqm:null,workshopCount:null,utilisationPercent:null,processes:[],photos:[],equipment:[]},
  documents:{documents:[]},certificates:{certificates:[]},
};

/** OP-03 renders partial or complete snapshots; publication metadata is used only when present. */
export function operatorCard(
  preview: ManufacturerPreview,
  portal: ManufacturerPortal | undefined,
  updateStatus: UpdateStatus,
): CatalogPublicCompany {
  const sections: CatalogVerifiedSections = { ...emptySections, ...preview.sections };
  const main = sections.main_information;
  const legal = main.legalInformation;
  // MFR-PREVIEW / DES-03.1: match the catalogue header; the legal information below keeps the supplied full names.
  const { nameRu, nameEn, legalForm } = catalogCompanyNames(preview.bin ?? "", preview.organizationName,
    legal.legalName, legal.alternativeName, legal.legalForm);
  const registered = portal?.history.find((event) => event.kind === "registered")?.at;
  const verifiedAt = portal?.verifiedAt ?? portal?.updatedAt ?? "";
  const tnved = [...new Set(sections.products.lines.flatMap((line) => (line.tnVedCode ? [line.tnVedCode] : [])))];
  return {
    contractVersion: 2,
    view: "public",
    profileId: preview.profileId,
    bin: preview.bin ?? "",
    nameRu,
    nameEn,
    legalForm,
    legalName: legal.legalName,
    suppliedNameEn: legal.alternativeName,
    region: "",
    regions: [],
    commodityGroups: catalogCommodityGroups(sections.products.selectedReferences.commodityTypes),
    tnvedCodes: tnved,
    mainTnved: null,
    headcountTotal: sections.personnel.totalHeadcount,
    certificates: [],
    siteSurveyed: portal?.surveyed ?? false,
    tier: portal?.tier ?? "tier_1", // hidden by profileView(unpublished) before publication
    unifiedRegister: main.registry.registered === true,
    // OPR-19/20: публичный счётчик «N из 3» из предпросмотра (только подтверждённые отметки).
    worksWithCount: preview.worksWithCount ?? 0,
    updateStatus,
    pendingChanges: false,
    verifiedAt,
    ...(preview.primaryContact ? {focalPoint:{
      fullName:preview.primaryContact.fullName ?? "", position:preview.primaryContact.position ?? "",
      email:preview.primaryContact.email ?? "", phone:preview.primaryContact.phone ?? "",
    }} : {}),
    companyPhone: main.companyPhone,
    companyEmail: main.contactEmail,
    profileRegisteredAt: registered ?? verifiedAt,
    verifiedSections: sections,
  };
}
