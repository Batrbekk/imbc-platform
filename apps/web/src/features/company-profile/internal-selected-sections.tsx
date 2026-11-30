import type { CatalogInternalCompany, ManufacturerPreview } from "@imbc/contracts";
import { useTranslations } from "use-intl";
import { useSectionValues } from "./section-values";

export function InternalSelectedSections({ company, name }: { company: CatalogInternalCompany; name: string }) {
  const t = useTranslations("internalProfileSections");
  const label = useTranslations("profileEditor.sections");
  const sections: ManufacturerPreview["sections"] = {};
  for (const row of company.selectedSections) {
    if (!row.data) continue;
    switch (row.kind) {
      case "main_information": sections.main_information = row.data; break;
      case "contacts":
        sections.contacts = {
          contacts: row.data.contacts.map(({ fullName, position, email, phone, roleId }) => ({
            fullName, position, email, phone, roleId, role: null,
          })),
        };
        break;
      case "personnel": sections.personnel = row.data; break;
      case "products": sections.products = row.data; break;
      case "production": sections.production = row.data; break;
      case "certificates": sections.certificates = row.data; break;
      case "documents": sections.documents = row.data; break;
    }
  }
  const values = useSectionValues({bin:company.bin, organizationName:name, sections});
  return <section className="space-y-4" data-internal-sections="" aria-label={t("title")}>
    <header><h2 className="section-title">{t("title")}</h2><p className="section-subtitle">{t("hint")}</p></header>
    {company.selectedSections.map(row => <section className="profile-anchor-section imbc-card p-5" key={row.kind} data-section-kind={row.kind}>
      <h3 className="section-title">{label(row.kind)}</h3>
      <p className="section-subtitle">{t(row.basis)}</p>
      {row.data && values[row.kind]}
    </section>)}
  </section>;
}
