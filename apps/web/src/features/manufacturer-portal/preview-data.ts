// Данные карточки OP-03 для предпросмотра производителя (P:187): опубликованная редакция разделов и признаки кабинета.
import {
  catalogVerifiedSectionsSchema,
  type CatalogPublicCompany,
  type ManufacturerPortal,
  type ManufacturerPreview,
  type UpdateStatus,
} from "@imbc/contracts";

/** Карточку OP-03 можно собрать, когда у опубликованного профиля есть все семь разделов и Tier. */
export function operatorCard(
  preview: ManufacturerPreview,
  portal: ManufacturerPortal | undefined,
  updateStatus: UpdateStatus,
): CatalogPublicCompany | null {
  const sections = catalogVerifiedSectionsSchema.safeParse(preview.sections);
  if (!preview.published || !sections.success || !portal || portal.profileId !== preview.profileId || !portal.tier)
    return null;
  const main = sections.data.main_information;
  const legal = main.legalInformation;
  const registered = portal.history.find((event) => event.kind === "registered")?.at;
  const verifiedAt = portal.verifiedAt ?? portal.updatedAt;
  const tnved = [...new Set(sections.data.products.lines.flatMap((line) => (line.tnVedCode ? [line.tnVedCode] : [])))];
  return {
    contractVersion: 2,
    view: "public",
    profileId: preview.profileId,
    bin: preview.bin ?? "",
    nameRu: legal.legalName ?? preview.organizationName,
    nameEn: legal.alternativeName ?? legal.legalName ?? preview.organizationName,
    legalName: legal.legalName,
    suppliedNameEn: legal.alternativeName,
    region: "",
    regions: [],
    commodityGroups: [],
    tnvedCodes: tnved,
    mainTnved: null,
    headcountTotal: sections.data.personnel.totalHeadcount,
    certificates: [],
    siteSurveyed: portal.surveyed,
    tier: portal.tier,
    unifiedRegister: main.registry.registered === true,
    // OPR-19/20: публичный счётчик «N из 3» из предпросмотра (только подтверждённые отметки).
    worksWithCount: preview.worksWithCount ?? 0,
    updateStatus,
    pendingChanges: false,
    verifiedAt,
    companyPhone: main.companyPhone,
    companyEmail: main.contactEmail,
    profileRegisteredAt: registered ?? verifiedAt,
    verifiedSections: sections.data,
  };
}
