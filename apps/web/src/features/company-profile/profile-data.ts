// Модель профиля компании (OP-03) для рамки и разделов: чистая, без React (OPR-09, OPR-11).
import {
  can,
  type CatalogInternalCompany,
  type CatalogPublicCompany,
  type CatalogVerifiedSections,
  COMMODITY_GROUPS,
  type CompanyPage,
  entryDisplayName,
  type LegalFormCode,
  type Locale,
  PROFILE_STATUSES,
  type ProfileStatus as ProfileLifecycle,
  type ProfileTier,
  type Role,
  type UpdateStatus,
} from "@imbc/contracts";

import { contactCards } from "./contact-display";

/** Разделы профиля в порядке прототипа (`PROFILE_TABS` без `work`: «Работа с компанией» — фаза 1в). */
export type ProfileTab = "about" | "products" | "production" | "docs" | "contacts" | "work" | "history" | "interactions";
export const PROFILE_TABS: readonly ProfileTab[] = ["about", "products", "production", "docs", "contacts"];

export const OPERATOR_PROFILE_TABS: readonly ProfileTab[] = [...PROFILE_TABS, "work"];
export const SME_PROFILE_TABS:readonly ProfileTab[]=[...PROFILE_TABS,"history"];
/** Директор IMBC: последний раздел «Взаимодействия» (`showDirectorProfile` прототипа). */
export const DIRECTOR_PROFILE_TABS: readonly ProfileTab[] = [...PROFILE_TABS, "interactions"];
export const isProfileTab = (value: string | null): value is ProfileTab =>
  value==="history" || value==="interactions" || OPERATOR_PROFILE_TABS.some((tab) => tab === value);

/** Плашка шапки (`profileStatusBadges`): вид и данные; подпись и тон выбирает компонент шапки. */
export type ProfileStatus =
  | { kind: "profile"; status: ProfileLifecycle }
  | { kind: "verified" }
  | { kind: "tier"; tier: ProfileTier }
  | { kind: "eondiris" }
  | { kind: "fresh"; status: UpdateStatus }
  | { kind: "surveyUnconfirmed"; never: boolean }
  | { kind: "pending" };

export type ProfileView = {
  /** Название на языке интерфейса: en — nameEn, kk и ru — nameRu. */
  name: string;
  /** Delta v1.4: короткая форма собственности, плашкой в шапке. */
  legalForm?: LegalFormCode | null;
  bin: string;
  /** Подписи `main_information.regions` на языке интерфейса; без них — коды (`regions`, затем `region`). */
  regions: string[];
  statuses: ProfileStatus[];
  /** Числа в подписях вкладок «Продукция», «Документы», «Контакты». */
  counts: { products: number; docs: number; contacts: number };
  /** Проверенные разделы; у старой карточки без `contractVersion` — `null`. */
  verified: CatalogVerifiedSections | null;
  /**
   * Профиль не опубликован (нет в проекции видимых): статус анкеты. Разделы — текущие редакции внутреннего чтения
   * сотрудника IMBC, а не проверенные; Tier, актуальности и обследования у такой карточки нет (ответ Абая 13.11 №26).
   */
  unpublished?: ProfileLifecycle;
};

/**
 * Неопубликованный профиль в той же рамке OP-03 (ответ Абая 13.11 №26: эксперт и директор IMBC читают в каталоге и на
 * странице компании все профили, включая Draft, Returned и профили с красным due diligence). Источник — внутреннее
 * чтение `view: "internal"` с текущими редакциями разделов; проекцию видимых профилей это не затрагивает. Отсутствующий
 * раздел — пустой. Признаков публикации (Tier, актуальность, обследование, «N из 3») у такой карточки нет: `profileView`
 * с `unpublished` их не показывает.
 */
export function unpublishedCard(
  internal: CatalogInternalCompany,
  locale: string,
  focalPoint: boolean,
): { company: CatalogPublicCompany; status: ProfileLifecycle } {
  const pick = <K extends keyof CatalogVerifiedSections>(kind: K) =>
    internal.selectedSections.find((section) => section.kind === kind)?.data ?? null;
  const main = (pick("main_information") as CatalogVerifiedSections["main_information"] | null) ?? {
    description: null, logo: null, website: null, companyPhone: null, contactEmail: null, regions: [], sites: [],
    legalInformation: { legalName: null, alternativeName: null, legalForm: null, directorFullName: null, stateRegisteredOn: null,
      legalAddress: null, founders: [], oked: [] },
    registry: { registered: null, firstInclusionOn: null },
  };
  const people = internal.selectedSections.find((section) => section.kind === "contacts");
  const all = people?.kind === "contacts" ? (people.data?.contacts ?? []) : [];
  const complete = (c: (typeof all)[number]) => !!(c.fullName && c.position && c.email && c.phone);
  const focal = focalPoint ? all.find((c) => c.isFocalPoint && complete(c)) : undefined;
  const products = (pick("products") as CatalogVerifiedSections["products"] | null) ?? {
    lines: [], extract: null, selectedReferences: { commodityTypes: [], tnVed: [], kpved: [], units: [] },
  };
  const groups = new Set<string>(products.selectedReferences.commodityTypes.flatMap((type) => (type.group ? [type.group.code] : [])));
  const tnved = [...new Set(products.lines.flatMap((line) => (line.tnVedCode ? [line.tnVedCode] : [])))];
  const name = internalProfileName(internal, locale) ?? internal.bin;
  const verified: CatalogVerifiedSections = {
    main_information: main,
    contacts: {
      contacts: all
        .filter((c) => c !== focal)
        .map(({ fullName, position, email, phone, roleId }) => ({ fullName, position, email, phone, roleId, role: null })),
    },
    personnel: (pick("personnel") as CatalogVerifiedSections["personnel"] | null) ?? {
      managersCount: null, engineersCount: null, productionWorkersCount: null, nonresidentCount: null, totalHeadcount: null,
      organisationCharts: [], cvs: [],
    },
    products,
    production: (pick("production") as CatalogVerifiedSections["production"] | null) ?? {
      areaSqm: null, workshopCount: null, utilisationPercent: null, processes: [], photos: [], equipment: [],
    },
    certificates: (pick("certificates") as CatalogVerifiedSections["certificates"] | null) ?? { certificates: [] },
    documents: (pick("documents") as CatalogVerifiedSections["documents"] | null) ?? { documents: [] },
  };
  const status = PROFILE_STATUSES.find((value) => value === internal.profileStatus) ?? "draft";
  return {
    status,
    company: {
      contractVersion: 2,
      view: "public",
      profileId: internal.profileId,
      bin: internal.bin,
      nameRu: internal.nameRu ?? main.legalInformation.legalName ?? name,
      nameEn: internal.nameEn ?? main.legalInformation.alternativeName ?? main.legalInformation.legalName ?? name,
      legalName: main.legalInformation.legalName,
      suppliedNameEn: main.legalInformation.alternativeName,
      legalForm: internal.legalForm ?? null,
      region: "",
      regions: [],
      commodityGroups: COMMODITY_GROUPS.filter((group) => groups.has(group)),
      tnvedCodes: tnved,
      mainTnved: null,
      headcountTotal: verified.personnel.totalHeadcount,
      certificates: [],
      // Признаки публикации у неопубликованного профиля не показываются (`unpublished`), значения ниже — заглушки типа.
      siteSurveyed: false,
      tier: "tier_1",
      unifiedRegister: main.registry.registered === true,
      worksWithCount: 0,
      updateStatus: "active",
      pendingChanges: false,
      verifiedAt: internal.verifiedAt ?? internal.profileRegisteredAt,
      companyPhone: main.companyPhone,
      companyEmail: main.contactEmail,
      ...(focalPoint ? { focalPoint: focal ? { fullName: focal.fullName!, position: focal.position!, email: focal.email!, phone: focal.phone! } : null } : {}),
      profileRegisteredAt: internal.profileRegisteredAt,
      verifiedSections: verified,
    },
  };
}

/** Название на языке интерфейса и второе: en — nameEn, kk и ru — nameRu. */
export function companyNames(company: CompanyPage, locale: string): [string, string] {
  return locale === "en" ? [company.nameEn, company.nameRu] : [company.nameRu, company.nameEn];
}

/** Внутренняя карточка использует те же поля названия, что и каталог. */
export function internalProfileName(company: CatalogInternalCompany, locale: string): string | undefined {
  return (locale === "en" ? company.nameEn : company.nameRu) ?? company.selectedSections.find((section) => section.kind === "main_information")?.data?.legalInformation
    .legalName ?? undefined;
}

/** Строка `profileView`: «Проверен IMBC» → тир → e-Ondiris → актуальность → обследование → ожидающие изменения (OPR-11). */
function statusesOf(company: CompanyPage | CatalogPublicCompany, verified: CatalogVerifiedSections | null,
  unpublished?: ProfileLifecycle): ProfileStatus[] {
  // Неопубликованный профиль: статус анкеты вместо признаков публикации (ответ Абая 13.11 №26).
  if (unpublished)
    return [{ kind: "profile", status: unpublished }, ...(verified?.main_information.registry.registered === true ? [{ kind: "eondiris" } as const] : [])];
  const items: ProfileStatus[] = [
    // Страница читает только проекцию видимых профилей: показанная карточка проверена.
    { kind: "verified" },
    { kind: "tier", tier: company.tier },
  ];
  if (verified?.main_information.registry.registered === true) items.push({ kind: "eondiris" });
  items.push({ kind: "fresh", status: company.updateStatus });
  // OPR-10, решение 06.12.2026: записей обследования нет совсем — текст прототипа «Обследование IMBC не проводилось»;
  // было, но истекло или не подтвердило — «Нет действующего подтверждённого обследования IMBC».
  if (company.siteSurveyed === false) items.push({ kind: "surveyUnconfirmed", never: company.siteSurveyRecorded === false });
  // Показаны последние проверенные значения (OPR-11); в прототипе такой плашки нет.
  if (company.pendingChanges) items.push({ kind: "pending" });
  return items;
}

/** «Tier 3» — язык-нейтральная метка, как «Tier 1» и «Tier 2» (в словарях её нет). */
export const TIER_3 = "Tier 3";

/** Файл проекции видимых профилей (публичный — без `uploadedAt`; файл отчёта обследования структурно подходит). */
export type FileRef = CatalogVerifiedSections["personnel"]["cvs"][number];
type Certificate = CatalogVerifiedSections["certificates"]["certificates"][number];
type ProfileDocument = CatalogVerifiedSections["documents"]["documents"][number];

/**
 * Права, которые интерфейс только отражает (GEN-08): контактное лицо — роль с `focal_point.read` и ключ `focalPoint`
 * в ответе (GEN-13); продукция Tier 3 — оператор оператор-организации или директор IMBC с `tier.read_products` и ключ `tier3Products`
 * (IMBC-22). Решает сервер: наблюдателю ключей в ответе нет.
 */
export type ProfileRights = { focalPoint: boolean; tier3: boolean };
export const NO_RIGHTS: ProfileRights = { focalPoint: false, tier3: false };

export function profileRights(
  company: CompanyPage | CatalogPublicCompany,
  user: { role: Role; organizationType: string } | undefined,
): ProfileRights {
  if (!user) return NO_RIGHTS;
  return {
    focalPoint: can(user.role, "focal_point.read") !== null && "focalPoint" in company && company.focalPoint !== undefined,
    // `showProductTier` прототипа: оператор и директор (`manufacturer:read-all`); API отдаёт директору `tier3Products`.
    tier3:
      ((user.role === "operator" && user.organizationType === "operator") ||
        (user.role === "director" && user.organizationType === "imbc")) &&
      can(user.role, "tier.read_products", "a_register") !== null &&
      (company.tier3Products?.length ?? 0) > 0,
  };
}

/** Ссылка на файл: только скачиваемый, доступный файл с закреплённой версией. */
export function fileUrl(file: FileRef | null | undefined): string | null {
  if (!file || !file.canDownload || !file.contentAvailable || !file.versionId || file.versionNumber === null) return null;
  return `/api/v1/files/${encodeURIComponent(file.fileId)}/content?version=${file.versionNumber}`;
}

/** Формат файла: расширение имени, иначе подтип `mediaType` (прописными); не определён — `null`. */
export function fileFormat(file: FileRef): string | null {
  const extension = /\.([A-Za-z0-9]{1,8})$/.exec(file.originalName ?? "")?.[1];
  const subtype = file.mediaType?.split("/")[1]?.split(/[+;]/)[0];
  const value = extension ?? subtype;
  return value ? value.toUpperCase() : null;
}

/** Изображение для галереи: `image/*` и доступная ссылка. */
export const isGalleryImage = (file: FileRef | null | undefined): file is FileRef =>
  file !== null && file !== undefined && file.mediaType?.startsWith("image/") === true && fileUrl(file) !== null;

export type GalleryImage = { key: string; src: string; title: string; file: FileRef };

/** Снимки производства и фото оборудования, которые можно показать (`media`): сначала производство, затем оборудование. */
export function galleryImages(verified: CatalogVerifiedSections | null, fallbackTitle: string): GalleryImage[] {
  if (!verified) return [];
  const images: GalleryImage[] = [];
  const captions=new Map(verified.production.photoDetails?.map(({fileId,caption})=>[fileId,caption]));
  verified.production.photos.forEach((file, index) => {
    if (isGalleryImage(file)) images.push({ key: `photo-${index}`, src: fileUrl(file)!, title: captions.get(file.fileId) || file.originalName || fallbackTitle, file });
  });
  verified.production.equipment.forEach((item, index) => {
    if (isGalleryImage(item.photo))
      images.push({ key: `equipment-${index}`, src: fileUrl(item.photo)!, title: item.photo.originalName ?? item.name ?? fallbackTitle, file: item.photo });
  });
  return images;
}

/** Элемент сетки «Документы» (`companyDocuments`); заголовки и подписи собирает компонент. */
export type DocumentItem =
  | { kind: "certificate"; key: string; certificate: Certificate }
  | { kind: "document"; key: string; document: ProfileDocument }
  | { kind: "chart" | "cv" | "photo" | "equipmentPhoto"; key: string; file: FileRef; name?: string | null }
  | { kind: "survey"; key: string; survey: NonNullable<CompanyPage["siteSurvey"]> }
  | { kind: "legacy"; key: string; type: string; validUntil: string | null };

export function documentFile(item: DocumentItem): FileRef | null {
  switch (item.kind) {
    case "certificate": return item.certificate.verified && !item.certificate.notHeld ? item.certificate.file : null;
    case "document": return item.document.verified ? item.document.file : null;
    case "survey": return item.survey.report;
    case "legacy": return null;
    default: return item.file;
  }
}

/** Порядок по таблице: сертификаты, документы, схемы, резюме, фото вне галереи, отчёт обследования. */
export function documentItems(company: CompanyPage | CatalogPublicCompany, verified: CatalogVerifiedSections | null): DocumentItem[] {
  const items: DocumentItem[] = [];
  if (verified) {
    for (const certificate of verified.certificates.certificates)
      items.push({ kind: "certificate", key: `certificate-${certificate.identityId}`, certificate });
    for (const document of verified.documents.documents)
      items.push({ kind: "document", key: `document-${document.identityId}`, document });
    verified.personnel.organisationCharts.forEach((file, index) => items.push({ kind: "chart", key: `chart-${index}`, file }));
    verified.personnel.cvs.forEach((file, index) => items.push({ kind: "cv", key: `cv-${index}`, file }));
    verified.production.photos.forEach((file, index) => {
      if (!isGalleryImage(file)) items.push({ kind: "photo", key: `photo-${index}`, file });
    });
    verified.production.equipment.forEach((item, index) => {
      if (item.photo && !isGalleryImage(item.photo))
        items.push({ kind: "equipmentPhoto", key: `equipment-photo-${index}`, file: item.photo, name: item.name });
    });
  } else {
    company.certificates.forEach((item, index) =>
      items.push({ kind: "legacy", key: `legacy-${index}`, type: item.type, validUntil: item.validUntil }));
  }
  if (company.siteSurvey) items.push({ kind: "survey", key: "survey", survey: company.siteSurvey });
  return items;
}

/** Позиции Tier 3, которых нет среди строк продукции (товар убран): выводятся отдельными строками (IMBC-22). */
export function extraTier3(company: CompanyPage | CatalogPublicCompany, verified: CatalogVerifiedSections | null) {
  const ids = new Set((verified?.products.lines ?? []).map((line) => line.identityId.toLowerCase()));
  return (company.tier3Products ?? []).filter((product) => !ids.has(product.productLineIdentityId.toLowerCase()));
}

/**
 * Число карточек контактов, показанных этой роли: основной (если права есть) и карточки раздела. Склеенные
 * в источнике записи — одна карточка (`contactCards`), чтобы счётчик совпадал с видимым (A-11, SYS-07).
 */
export function contactCount(company: CompanyPage | CatalogPublicCompany, verified: CatalogVerifiedSections | null, rights: ProfileRights) {
  return (rights.focalPoint && company.focalPoint ? 1 : 0) + contactCards((verified?.contacts.contacts ?? []).map((item) => ({ ...item, role: item.role?.code ?? null }))).length;
}

/** `contactHref` прототипа: безопасная ссылка `mailto:`/`https:` или пустая строка (`shared-views.js:3782`). */
export function contactHref(value: string | null, kind: "email" | "website"): string {
  const text = String(value ?? "").trim();
  if (!text || /[\r\n]/.test(text)) return "";
  const reserved = (host: string) =>
    /(?:^|\.)(?:invalid|test|example|localhost)$|(?:^|\.)example\.(?:com|net|org)$/i.test(host);
  if (kind === "email") {
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(text) || reserved(text.split("@")[1] ?? "")) return "";
    return "mailto:" + encodeURIComponent(text).replace(/%40/g, "@");
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(text) && !/^https?:\/\//i.test(text)) return "";
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : "https://" + text);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password && !reserved(url.hostname) ? url.href : "";
  } catch {
    return "";
  }
}

/** Инициалы аватара контакта: первые буквы первых двух слов имени. */
export function personInitials(name: string | null): string {
  return (name ?? "").split(/\s+/).slice(0, 2).map((part) => [...part][0] ?? "").join("") || "—";
}

export function profileView(
  company: CompanyPage | CatalogPublicCompany,
  locale: Locale,
  rights: ProfileRights = NO_RIGHTS,
  unpublished?: ProfileLifecycle,
): ProfileView {
  const verified = "verifiedSections" in company ? company.verifiedSections : null;
  const labels = verified?.main_information.regions.map((region) => entryDisplayName(region.names, locale, region.code)) ?? [];
  const codes = "regions" in company && company.regions.length ? company.regions : company.region ? [company.region] : [];
  return {
    name: companyNames(company, locale)[0],
    legalForm: "legalForm" in company ? (company.legalForm ?? null) : null,
    bin: company.bin,
    regions: labels.length ? labels : codes,
    statuses: statusesOf(company, verified, unpublished),
    counts: {
      // Строки таблицы: позиции профиля и (для оператора) убранные позиции Tier 3.
      products:
        (verified ? verified.products.lines.length : company.tnvedCodes.length ? 1 : 0) +
        (rights.tier3 ? extraTier3(company, verified).length : 0),
      // Ровно то, что выводится в сетке «Документы».
      docs: documentItems(company, verified).length,
      contacts: contactCount(company, verified, rights),
    },
    verified,
    ...(unpublished ? { unpublished } : {}),
  };
}

/** Подпись записи справочника на языке интерфейса; нет записи — `null`. */
export function refLabel(
  entry: { names: Partial<Record<Locale, string | null>>; code: string } | null | undefined,
  locale: Locale,
): string | null {
  return entry ? entryDisplayName(entry.names, locale, entry.code) : null;
}

/** Непустые части через разделитель; ничего нет — `null`. */
export function joinParts(parts: readonly (string | null | undefined)[], separator = " · "): string | null {
  return parts.filter(Boolean).join(separator) || null;
}

/** Название позиции на языке интерфейса: en — `nameEn`, иначе `nameRu`; запасное — второе. */
export function lineName(line: { nameEn: string | null; nameRu: string | null }, locale: string): string | null {
  return (locale === "en" ? (line.nameEn ?? line.nameRu) : (line.nameRu ?? line.nameEn)) || null;
}

type ProductLine = CatalogVerifiedSections["products"]["lines"][number];

/** Строка таблицы «Продукция»: позиция профиля (`line`), убранная позиция Tier 3 (`extra`) или коды старой карточки. */
export type ProductRow = {
  id: string;
  kind: "line" | "extra" | "legacy";
  line: ProductLine | null;
  name: string | null;
  group: string | null;
  tier3: boolean;
  type: string | null;
  tnved: string | null;
  kpved: string[];
  capacity: string | null;
};

/**
 * Строки продукции (`profileProductsFor`): позиции `verifiedSections.products.lines`, затем позиции Tier 3 без строки
 * (только при праве `tier3`, IMBC-22); у старой карточки — один ряд из `tnvedCodes` (основной код первым).
 */
export function productRows(
  company: CompanyPage | CatalogPublicCompany,
  verified: CatalogVerifiedSections | null,
  rights: ProfileRights,
  locale: Locale,
  decimal: (value: string | null) => string,
): ProductRow[] {
  const lines = verified?.products.lines ?? [];
  const selectedReferences = verified?.products.selectedReferences;
  const tier3 = new Set(rights.tier3 ? (company.tier3Products ?? []).map((item) => item.productLineIdentityId.toLowerCase()) : []);
  const rows: ProductRow[] = lines.map((line) => {
    const type = selectedReferences?.commodityTypes.find((item) => item.id === line.commodityTypeId);
    const unit = selectedReferences?.units.find((item) => item.id === line.capacityUnitId);
    const capacity =
      line.capacityQuantity === null
        ? line.capacityText
        : joinParts([decimal(line.capacityQuantity), unit?.code.toLowerCase() === "pieces" ? ({ru:"шт.",kk:"дана",en:"pcs"} as const)[locale] : refLabel(unit, locale)], " ");
    return {
      id: line.identityId,
      kind: "line",
      line,
      name: lineName(line, locale),
      group: type?.group?.code ?? null,
      tier3: tier3.has(line.identityId.toLowerCase()),
      type: refLabel(type, locale),
      tnved: line.tnVedCode,
      kpved: line.kpved.map((item) => item.code),
      capacity,
    };
  });
  if (!verified) {
    // Старая карточка: коды ТН ВЭД одной строкой, основной первым.
    const codes = company.mainTnved
      ? [company.mainTnved, ...company.tnvedCodes.filter((code) => code !== company.mainTnved)]
      : company.tnvedCodes;
    if (codes.length)
      rows.push({ id: "legacy", kind: "legacy", line: null, name: null, group: null, tier3: false, type: null, tnved: codes.join(", "), kpved: [], capacity: null });
  }
  if (rights.tier3)
    for (const product of extraTier3(company, verified))
      rows.push({
        id: product.productLineIdentityId,
        kind: "extra",
        line: null,
        name: lineName(product, locale),
        group: null,
        tier3: true,
        type: null,
        tnved: null,
        kpved: [],
        capacity: null,
      });
  return rows;
}
