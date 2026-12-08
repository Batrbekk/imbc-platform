import type { ManufacturerPreview, SectionKind } from "@imbc/contracts";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { ProfileFile } from "./profile-documents";
import { EmptyState } from "@/portal/ui/empty-state";
import { usePortalFormat } from "@/portal/ui/use-portal-format";

/** Business display values only: never render internal revision IDs or raw section JSON. */
export function useSectionValues(v: Pick<ManufacturerPreview, "sections" | "bin"> & Partial<Pick<ManufacturerPreview, "organizationName">>) {
  const t = useTranslations("manufacturerPortal"),
    p = useTranslations("profile"),
    e = useTranslations("profileEditor"),
    people = useTranslations("profilePersonnel"),
    prod = useTranslations("profileProduction"),
    fmt = usePortalFormat(),
    locale = useLocale() as "en" | "ru" | "kk";
  const brand=useTranslations("manufacturerProfileWorkspace");
  const one = v.sections.main_information,
    person = v.sections.personnel,
    fac = v.sections.production;
  const kv = (pairs: [string, ReactNode][]) => (
    <dl>
      {pairs.map(([k, value]) => (
        <div key={k} className="kv-row">
          <dt className="kv-label">{k}</dt>
          <dd className="kv-value">{value ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
  const list = (rows: ReactNode[]) =>
    rows.length ? (
      <ul className="space-y-2">
        {rows.map((item, i) => (
          <li key={i} className="border-b border-slate-100 py-2">
            {item}
          </li>
        ))}
      </ul>
    ) : (
      <EmptyState icon="clock-counter-clockwise" title={t("noHistory")} />
    );
  const attachment=(file: NonNullable<NonNullable<typeof v.sections.documents>["documents"][number]["file"]> | null | undefined) => file && <div className="flex flex-wrap items-center gap-2"><span>{file.originalName}</span><ProfileFile file={file} name={file.originalName ?? ""}/></div>;
  const sections: Record<SectionKind, ReactNode> = {
    main_information: kv([
      [p("company"), one?.legalInformation.legalName ?? v.organizationName],
      [p("bin"), v.bin],
      [brand("description"), one?.description],
      [e("legalAddress"), one?.legalInformation.legalAddress],
      [e("website"), one?.website],
      [e("companyPhone"), one?.companyPhone],
      [e("contactEmail"), one?.contactEmail],
      [
        e("sitesTitle"),
        one?.sites
          .map((x) => [x.city, x.address].filter(Boolean).join(", "))
          .filter(Boolean)
          .join("; ") || null,
      ],
    ]),
    contacts: list(
      (v.sections.contacts?.contacts ?? []).map((c) => (
        <div className="profile-card-body"><strong>{c.fullName || "—"}</strong>{kv([[e("position"),c.position],[e("email"),c.email],[e("phone"),c.phone]])}</div>
      )),
    ),
    personnel: kv(
      (
        ["totalHeadcount", "managersCount", "engineersCount", "productionWorkersCount", "nonresidentCount","citizenCount","citizenSharePct"] as const
      ).map((k) => [people(k), person?.[k] === null || person?.[k] === undefined ? null : k==="citizenSharePct"?fmt.number(person[k])+" %":fmt.number(person[k])]),
    ),
    products: list(
      (v.sections.products?.lines ?? []).map((x) => (
        <>
          {[locale === "en" ? (x.nameEn ?? x.nameRu) : (x.nameRu ?? x.nameEn), x.tnVedCode]
            .filter(Boolean)
            .join(" · ") || "—"}
        </>
      )),
    ),
    production: kv([
      [prod("areaSqm"), fac?.areaSqm],
      [prod("workshopCount"), fac?.workshopCount],
      [prod("utilisationPercent"), fac?.utilisationPercent],
      [
        prod("equipment"),
        fac?.equipment
          .map((x) => x.name)
          .filter(Boolean)
          .join(", ") || null,
      ],
    ]),
    certificates: list(
      (v.sections.certificates?.certificates ?? [])
        .map((x) => (
          <>
            {[
              x.certificateType?.names[locale] ?? x.certificateType?.code ?? x.customTypeName,
              x.number,
              x.expiresOn ? fmt.date(x.expiresOn) : null,
            ]
              .filter(Boolean)
              .join(" · ") || "—"}
            {x.notHeld ? <p>{e("certificateAbsent")}</p> : attachment(x.file)}
          </>
        )),
    ),
    documents: list(
      (v.sections.documents?.documents ?? []).map((x) => (
        <>{x.documentType?.names[locale] ?? x.documentType?.code ?? x.customName ?? "—"}{attachment(x.file)}</>
      )),
    ),
  };
  return sections;
}
