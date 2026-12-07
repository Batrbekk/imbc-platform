import type { SectionKind } from "@imbc/contracts";
import { useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";

export type MissingItem = { kind: SectionKind; path: string; code: string };

/** MAN-41: the label of a missing mandatory input inside its section editor (path only). */
export function useMissingLabel(kind: SectionKind) {
  const label = useMissingLabelFor();
  return (path: string) => label(kind, path);
}

export function useMissingLabelFor() {
  const t = useTranslations("profileEditor");
  const format = useFormat();
  const personnel = useTranslations("profilePersonnel");
  const documents = useTranslations("profileDocuments");
  const certificates = useTranslations("profileCertificates");
  const products = useTranslations("profileProducts");
  const production = useTranslations("profileProduction");
  return (kind: SectionKind, path: string) => {
    const [list, index, field] = path.split(".");
    if (list === "sites" && field)
      return `${t("siteNumber", { number: format.number(Number(index) + 1) })} — ${t(field === "address" ? "siteLocation" : field === "regionId" ? "region" : "city")}`;
    if (list === "contacts" && field)
      return `${t("contactNumber", { number: format.number(Number(index) + 1) })} — ${t(field === "roleId" ? "role" : (field as "fullName" | "position" | "email" | "phone"))}`;
    if (kind === "personnel")
      return personnel(
        ["managersCount", "engineersCount", "productionWorkersCount", "nonresidentCount", "citizenCount"].includes(list!)
          ? (list as "managersCount")
          : list === "cvFileIds"
            ? "cvs"
            : "organisationCharts",
      );
    if (kind === "documents")
      return /^\d+$/.test(index ?? "")
        ? documents("requiredNumber", { number: format.number(Number(index) + 1) })
        : documents("title");
    if (kind === "certificates")
      return /^\d+$/.test(index ?? "")
        ? certificates("requiredNumber", { number: format.number(Number(index) + 1) })
        : certificates("title");
    if (kind === "products")
      return list === "products" && /^\d+$/.test(index ?? "")
        ? products("number", { number: format.number(Number(index) + 1) })
        : products("title");
    // Решение владельца 06.12.2026: обязательные данные «Производства» (MAN-41).
    if (kind === "production")
      return ["areaSqm", "workshopCount", "utilisationPercent", "processes"].includes(list === "processEntryIds" ? "processes" : list!)
        ? production(list === "processEntryIds" ? "processes" : (list as "areaSqm" | "workshopCount" | "utilisationPercent"))
        : list === "photoIds"
          ? production("gallery")
          : production("equipment");
    if (kind === "main_information" && path === "description") return t("descriptionLabel");
    if (kind === "main_information" && path === "contactEmail") return t("contactEmail");
    return t(path === "companyPhone" ? "companyPhone" : kind === "contacts" ? "contactsTitle" : "sitesTitle");
  };
}

