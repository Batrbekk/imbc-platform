// Модель профиля компании (OP-03) для рамки и разделов: чистая, без React (OPR-09, OPR-11).
import {
  type CatalogInternalCompany,
  type CatalogPublicCompany,
  type CatalogVerifiedSections,
  type CompanyPage,
  entryDisplayName,
  type Locale,
  type ProfileTier,
  type UpdateStatus,
} from "@imbc/contracts";

/** Разделы профиля в порядке прототипа (`PROFILE_TABS` без `work`: «Работа с компанией» — фаза 1в). */
export type ProfileTab = "about" | "products" | "production" | "docs" | "contacts";
export const PROFILE_TABS: readonly ProfileTab[] = ["about", "products", "production", "docs", "contacts"];

export const isProfileTab = (value: string | null): value is ProfileTab =>
  PROFILE_TABS.some((tab) => tab === value);

/** Плашка шапки (`profileStatusBadges`): вид и данные; подпись и тон выбирает компонент шапки. */
export type ProfileStatus =
  | { kind: "verified" }
  | { kind: "tier"; tier: ProfileTier }
  | { kind: "eondiris" }
  | { kind: "fresh"; status: UpdateStatus }
  | { kind: "surveyNotDone" }
  | { kind: "pending" };

export type ProfileView = {
  /** Название на языке интерфейса: en — nameEn, kk и ru — nameRu. */
  name: string;
  bin: string;
  /** Подписи `main_information.regions` на языке интерфейса; без них — коды (`regions`, затем `region`). */
  regions: string[];
  statuses: ProfileStatus[];
  /** Числа в подписях вкладок «Продукция», «Документы», «Контакты». */
  counts: { products: number; docs: number; contacts: number };
  /** Проверенные разделы; у старой карточки без `contractVersion` — `null`. */
  verified: CatalogVerifiedSections | null;
};

/** Название на языке интерфейса и второе: en — nameEn, kk и ru — nameRu. */
export function companyNames(company: CompanyPage, locale: string): [string, string] {
  return locale === "en" ? [company.nameEn, company.nameRu] : [company.nameRu, company.nameEn];
}

/** Название внутренней карточки без публикации — юридическое наименование из выбранного `main_information`. */
export function internalProfileName(company: CatalogInternalCompany): string | undefined {
  return company.selectedSections.find((section) => section.kind === "main_information")?.data?.legalInformation
    .legalName ?? undefined;
}

/** Строка `profileView`: «Проверен IMBC» → тир → e-Ondiris → актуальность → обследование → ожидающие изменения (OPR-11). */
function statusesOf(company: CompanyPage | CatalogPublicCompany, verified: CatalogVerifiedSections | null): ProfileStatus[] {
  const items: ProfileStatus[] = [
    // Страница читает только проекцию видимых профилей: показанная карточка проверена.
    { kind: "verified" },
    { kind: "tier", tier: company.tier },
  ];
  if (verified?.main_information.registry.registered === true) items.push({ kind: "eondiris" });
  items.push({ kind: "fresh", status: company.updateStatus });
  if (company.siteSurveyed === false) items.push({ kind: "surveyNotDone" });
  // Показаны последние проверенные значения (OPR-11); в прототипе такой плашки нет.
  if (company.pendingChanges) items.push({ kind: "pending" });
  return items;
}

export function profileView(company: CompanyPage | CatalogPublicCompany, locale: Locale): ProfileView {
  const verified = "verifiedSections" in company ? company.verifiedSections : null;
  const labels = verified?.main_information.regions.map((region) => entryDisplayName(region.names, locale, region.code)) ?? [];
  const codes = "regions" in company && company.regions.length ? company.regions : company.region ? [company.region] : [];
  return {
    name: companyNames(company, locale)[0],
    bin: company.bin,
    regions: labels.length ? labels : codes,
    statuses: statusesOf(company, verified),
    counts: {
      products: verified?.products.lines.length ?? 0,
      // Документы профиля и действующие сертификаты (у старой карточки — перечень типов сертификатов).
      docs: verified
        ? verified.documents.documents.length + verified.certificates.certificates.filter((item) => !item.notHeld).length
        : company.certificates.length,
      contacts: verified?.contacts.contacts.length ?? 0,
    },
    verified,
  };
}
