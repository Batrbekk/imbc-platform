import type { CatalogInternalCompany, ManufacturerPreview } from "@imbc/contracts";
import { useTranslations } from "use-intl";
import { ProfileCard } from "./profile-card";
import { useSectionValues } from "./section-values";

export const CURRENT_REVISIONS_ID = "admin-current-profile-revisions";

export function InternalSelectedSections({ company }: { company: CatalogInternalCompany }) {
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
  const values = useSectionValues({bin:company.bin, sections});
  const title = t(company.published ? "currentTitle" : "title");
  return <section id={CURRENT_REVISIONS_ID} tabIndex={-1} className="profile-anchor-section space-y-4"
    data-internal-sections="" aria-label={title}>
    <header><h2 className="section-title">{title}</h2>
      <p className="section-subtitle">{t(company.published ? "comparisonHint" : "hint")}</p>
    </header>
    {company.selectedSections.map(row => (
      <ProfileCard key={row.kind} sectionKind={row.kind} heading="h3" title={label(row.kind)}
        description={row.data ? t(row.basis) : undefined}>
        {row.data ? values[row.kind] : <p className="section-subtitle">{t(row.basis)}</p>}
      </ProfileCard>
    ))}
  </section>;
}
