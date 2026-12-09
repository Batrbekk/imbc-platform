import type { ReviewSectionRead, SectionKind } from "@imbc/contracts";
import { CompactReviewNotes } from "@/features/profile/field-remark-context";
import { StaffFileScope } from "@/features/profile/staff-file-scope";
import {
  CertificatesView,
  ContactsView,
  DocumentsView,
  MainInformationView,
  PersonnelView,
  ProductionView,
  ProductsView,
} from "@/features/profile/section-views";

export type ReviewReadMap = Partial<Record<SectionKind, ReviewSectionRead>>;

/**
 * REV-05: раздел в том виде, как его заполнил производитель, — карточками прототипа, как в просмотре профиля
 * производителя (`features/profile/section-views`): «Бренд и описание», «Юридические сведения», «Связь и
 * производственные площадки», таблицы контактов, продукции и оборудования, файлы с «Просмотреть». Файлы
 * открываются в сеансе специалиста IMBC (`StaffFileScope`), а не «своего» профиля. Связанные площадки, сертификаты и
 * продукция берутся из той же замороженной редакции назначения (`graph`), без текущих справочников профиля.
 */
export function ReviewSectionView({ section, graph }: { section: ReviewSectionRead; graph: ReviewReadMap }) {
  const main = graph.main_information?.kind === "main_information" ? graph.main_information.data : null;
  const certificates = graph.certificates?.kind === "certificates" ? graph.certificates.data : null;
  const products = graph.products?.kind === "products" ? graph.products.data : null;
  const body = (() => {
    switch (section.kind) {
      case "main_information":
        return <MainInformationView data={section.data} />;
      case "contacts":
        return <ContactsView review data={section.data} selectedRoles={section.selectedContactRoles} />;
      case "personnel":
        return <PersonnelView data={section.data} />;
      case "products":
        return (
          <ProductsView
            data={{
              ...section.data,
              relatedChoices: section.data.relatedChoices ?? {
                sites: (main?.editable.sites ?? []).flatMap((site) =>
                  site.identityId ? [{ identityId: site.identityId, address: site.address, city: site.city, regionId: site.regionId }] : []),
                productCertificates: (certificates?.editable.certificates ?? []).map((row) => {
                  const type = certificates?.certificates.find((item) => item.identityId === row.identityId)?.certificateType;
                  return {
                    identityId: row.identityId,
                    number: row.number,
                    customTypeName: row.customTypeName,
                    certificateType: type ? { id: type.id, code: type.code, names: type.names, retired: false } : null,
                  };
                }),
              },
            }}
          />
        );
      case "production":
        return (
          <ProductionView
            data={{
              ...section.data,
              productChoices: section.data.productChoices ??
                (products?.lines ?? []).map(({ identityId, nameEn, nameRu, tnVedCode, source }) => ({ identityId, nameEn, nameRu, tnVedCode, source })),
            }}
          />
        );
      case "certificates":
        return <CertificatesView data={section.data} />;
      case "documents":
        return <DocumentsView data={section.data} />;
    }
  })();
  return (
    <StaffFileScope>
      <div className="mfr-stack" data-review-section-view={section.kind}>
        <CompactReviewNotes.Provider value>{body}</CompactReviewNotes.Provider>
      </div>
    </StaffFileScope>
  );
}
