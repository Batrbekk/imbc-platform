import { entryDisplayName, type CatalogVerifiedSections, type Locale, type ProductReference } from "@imbc/contracts";
import { cn } from "cn";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";

import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useFormat } from "@/i18n/format";

type Fields = readonly (readonly [string, ReactNode])[];
type File = CatalogVerifiedSections["personnel"]["cvs"][number];

function DetailFields({ fields }: { fields: Fields }) {
  return (
    <dl className="grid min-w-0 gap-3 text-sm sm:grid-cols-2">
      {fields.map(([label, value], index) => (
        <div key={`${index}-${label}`} className="min-w-0">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{value ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>
          <h2>{title}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="min-w-0 space-y-4">{children}</CardContent>
    </Card>
  );
}

function Record({ children }: { children: ReactNode }) {
  return <div className="min-w-0 space-y-2 rounded-lg border p-3">{children}</div>;
}

function Files({ label, files }: { label: string; files: readonly (File | null)[] }) {
  const t = useTranslations("profileAttachments");
  const format = useFormat();
  const items = files.filter((file): file is File => file !== null);
  return (
    <section aria-label={label} className="min-w-0 space-y-1 text-sm">
      <h3 className="font-medium">{label}</h3>
      {items.length ? (
        <ul className="space-y-1">
          {items.map((file, n) => (
            <li key={`${file.fileId}-${n}`} className="flex flex-wrap items-center gap-2 [overflow-wrap:anywhere]">
              <span>{file.originalName ?? t("unnamed")}</span>
              <span className="text-muted-foreground">
                {file.byteSize === null
                  ? t("sizeUnknown")
                  : t("size", { size: format.number(file.byteSize / (1024 * 1024)) })}
              </span>
              {file.canDownload && file.contentAvailable && file.versionId && file.versionNumber !== null ? (
                <a
                  className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
                  href={`/api/v1/files/${encodeURIComponent(file.fileId)}/content?version=${file.versionNumber}`}
                >
                  {t("download", { version: format.number(file.versionNumber) })}
                </a>
              ) : (
                <span className="text-muted-foreground">{t("state.unavailable")}</span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">{t("empty")}</p>
      )}
    </section>
  );
}

/** Render the same verified, role-shaped v2 projection used to build the public company PDF. */
export function CatalogCompanySections({ sections }: { sections: CatalogVerifiedSections }) {
  const locale = useLocale() as Locale;
  const format = useFormat();
  const e = useTranslations("profileEditor");
  const p = useTranslations("profilePersonnel");
  const pt = useTranslations("profileProducts");
  const pr = useTranslations("profileProduction");
  const c = useTranslations("profileCertificates");
  const d = useTranslations("profileDocuments");
  const t = useTranslations("catalogCompany");
  const common = useTranslations("common");
  const empty = useTranslations("profileAttachments")("empty");
  const ref = (entry: Pick<ProductReference, "names" | "code"> | null | undefined) =>
    entry ? entryDisplayName(entry.names, locale, entry.code) : null;
  const list = (items: readonly (string | null | undefined)[]) => items.filter(Boolean).join(" · ") || null;
  const matched = <T extends { id: string }>(items: readonly T[], id: string | null) =>
    id === null ? undefined : items.find((item) => item.id === id);
  const yesNo = (value: boolean | null) => (value === null ? null : common(value ? "yes" : "no"));
  const n = (value: number | null) => (value === null ? null : format.number(value));
  const { main_information: main, contacts, personnel, products, production, certificates, documents } = sections;
  const legal = main.legalInformation;
  const siteName = (id: string | null) => {
    const site = main.sites.find((item) => item.identityId === id);
    return site ? list([ref(matched(main.regions, site.regionId)) ?? site.regionCode, site.city, site.address]) : null;
  };
  const certificateName = (id: string) => {
    const certificate = certificates.certificates.find((item) => item.identityId === id);
    return certificate
      ? list([ref(certificate.certificateType) ?? certificate.customTypeName, certificate.number])
      : null;
  };
  const productName = (id: string) => {
    const product = products.lines.find((item) => item.identityId === id);
    return !product ? null : locale === "en" ? (product.nameEn ?? product.nameRu) : (product.nameRu ?? product.nameEn);
  };

  return (
    <div className="grid min-w-0 gap-4">
      <Section title={e("sections.main_information")}>
        <DetailFields
          fields={[
            [e("legalName"), legal.legalName],
            [e("alternativeName"), legal.alternativeName],
            [e("legalForm"), legal.legalForm],
            [e("director"), legal.directorFullName],
            [e("registeredOn"), format.date(legal.stateRegisteredOn)],
            [e("legalAddress"), legal.legalAddress],
            [e("founders"), list(legal.founders)],
            [e("oked"), list(legal.oked.map((item) => list([item.code, item.name])))],
            [e("website"), main.website],
            [e("contactEmail"), main.contactEmail],
            [e("companyPhone"), main.companyPhone],
            [t("registry"), yesNo(main.registry.registered)],
            [t("registryDate"), format.date(main.registry.firstInclusionOn)],
          ]}
        />
        <h3 className="text-sm font-medium">{e("sitesTitle")}</h3>
        {main.sites.length ? (
          main.sites.map((site, index) => (
            <Record key={site.identityId}>
              <h4 className="text-sm font-medium">{e("siteNumber", { number: format.number(index + 1) })}</h4>
              <DetailFields
                fields={[
                  [e("region"), ref(matched(main.regions, site.regionId)) ?? site.regionCode],
                  [e("city"), site.city],
                  [e("productionAddress"), site.address],
                ]}
              />
            </Record>
          ))
        ) : (
          <p className="text-sm text-muted-foreground">{e("noSites")}</p>
        )}
      </Section>

      <Section title={e("sections.contacts")}>
        {contacts.contacts.length ? (
          contacts.contacts.map((contact, index) => (
            <Record key={index}>
              <DetailFields
                fields={[
                  [e("fullName"), contact.fullName],
                  [e("position"), contact.position],
                  [e("email"), contact.email],
                  [e("phone"), contact.phone],
                  [e("role"), ref(contact.role)],
                ]}
              />
            </Record>
          ))
        ) : (
          <p className="text-sm text-muted-foreground">{empty}</p>
        )}
      </Section>

      <Section title={e("sections.personnel")}>
        <DetailFields
          fields={(
            ["managersCount", "engineersCount", "productionWorkersCount", "nonresidentCount", "totalHeadcount"] as const
          ).map((key) => [p(key), n(personnel[key])])}
        />
        <Files label={p("organisationCharts")} files={personnel.organisationCharts} />
        <Files label={p("cvs")} files={personnel.cvs} />
      </Section>

      <Section title={e("sections.products")}>
        {products.lines.length ? (
          products.lines.map((product, index) => {
            const type = matched(products.selectedReferences.commodityTypes, product.commodityTypeId);
            const unit = matched(products.selectedReferences.units, product.capacityUnitId);
            return (
              <Record key={product.identityId}>
                <h3 className="text-sm font-medium">{pt("number", { number: format.number(index + 1) })}</h3>
                <DetailFields
                  fields={[
                    [pt("nameEn"), product.nameEn],
                    [pt("nameRu"), product.nameRu],
                    [t("commodityGroup"), ref(type?.group)],
                    [pt("type"), ref(type)],
                    [pt("tnVed"), product.tnVedCode],
                    [pt("kpved"), list(product.kpved.map((item) => list([item.code, item.sourceName])))],
                    [
                      pt("capacity"),
                      product.capacityQuantity === null
                        ? product.capacityText
                        : [product.capacityQuantity, ref(unit)].filter(Boolean).join(" "),
                    ],
                    [pt("dvc"), product.inCountryValueShare],
                    [pt("enstru"), list([product.enstruCode, product.enstruName])],
                    [pt("registration"), product.unifiedRegisterRegistrationNumber],
                    [pt("registerActive"), yesNo(product.unifiedRegisterActive)],
                    [pt("includedOn"), format.date(product.unifiedRegisterIncludedOn)],
                    [pt("site"), siteName(product.productionSiteIdentityId)],
                    [pt("certificates"), list(product.certificateIdentityIds.map(certificateName))],
                    [pt("note"), product.note],
                  ]}
                />
              </Record>
            );
          })
        ) : (
          <p className="text-sm text-muted-foreground">{pt("empty")}</p>
        )}
        <Files label={pt("extract")} files={[products.extract]} />
      </Section>

      <Section title={e("sections.production")}>
        <DetailFields
          fields={[
            [pr("areaSqm"), production.areaSqm],
            [pr("workshopCount"), n(production.workshopCount)],
            [pr("utilisationPercent"), production.utilisationPercent],
            [pr("processes"), list(production.processes.map(ref))],
          ]}
        />
        <Files label={pr("photos")} files={production.photos} />
        <h3 className="text-sm font-medium">{pr("equipment")}</h3>
        {production.equipment.length ? (
          production.equipment.map((item, index) => (
            <Record key={index}>
              <h4 className="text-sm font-medium">{pr("number", { number: format.number(index + 1) })}</h4>
              <DetailFields
                fields={[
                  [pr("name"), item.name],
                  [pr("type"), ref(item.type)],
                  [pr("quantity"), n(item.quantity)],
                  [pr("products"), list(item.productIdentityIds.map(productName))],
                ]}
              />
              <Files label={pr("equipmentPhoto")} files={[item.photo]} />
            </Record>
          ))
        ) : (
          <p className="text-sm text-muted-foreground">{empty}</p>
        )}
      </Section>

      <Section title={e("sections.certificates")}>
        {certificates.certificates.length ? (
          certificates.certificates.map((item) => (
            <Record key={item.identityId}>
              <DetailFields
                fields={[
                  [c("type"), ref(item.certificateType) ?? item.customTypeName],
                  [c("groupLabel"), item.group ? c(`group.${item.group}`) : null],
                  [c("number"), item.number],
                  [c("issuer"), item.issuingBody],
                  [c("issuedOn"), format.date(item.issuedOn)],
                  [c("expiresOn"), format.date(item.expiresOn)],
                  [t("validity"), t(`certificateValidity.${item.validity}`)],
                  [t("verified"), yesNo(item.verified)],
                ]}
              />
              <Files label={c("file")} files={[item.file]} />
            </Record>
          ))
        ) : (
          <p className="text-sm text-muted-foreground">{empty}</p>
        )}
      </Section>

      <Section title={e("sections.documents")}>
        {documents.documents.length ? (
          documents.documents.map((item) => (
            <Record key={item.identityId}>
              <DetailFields
                fields={[
                  [d("type"), ref(item.documentType) ?? item.customName],
                  [t("verified"), yesNo(item.verified)],
                ]}
              />
              <Files label={d("file")} files={[item.file]} />
            </Record>
          ))
        ) : (
          <p className="text-sm text-muted-foreground">{empty}</p>
        )}
      </Section>
    </div>
  );
}
