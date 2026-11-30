import {
  manufacturerPreviewSchema,
  type ManufacturerPortal,
  type ManufacturerPreview,
  type SectionKind,
} from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { useLocale, useTranslations } from "use-intl";
import { PageTitle } from "@/components/app/page-title";
import { useOwnProfileAuthority } from "@/features/profile/scope";
import { useManufacturerPortal } from "./data";
import { OperatorCardPreview, PreviewBanner } from "./preview-card";
import { operatorCard } from "./preview-data";
import { useFreshnessConfirmation } from "@/features/profile/freshness-data";
import { api, ApiError } from "@/lib/api";
import { useMe } from "@/lib/session";
import { buttonClass } from "@/portal/ui/button";
import { EmptyState } from "@/portal/ui/empty-state";
import { ErrorState } from "@/portal/ui/error-state";
import { Icon } from "@/portal/ui/icon";
import { fileUrl } from "@/features/company-profile/profile-data";
import { CompanyLogo } from "@/portal/ui/logo";
import { usePortalFormat } from "@/portal/ui/use-portal-format";
const order: SectionKind[] = [
  "main_information",
  "personnel",
  "products",
  "production",
  "certificates",
  "documents",
  "contacts",
];
export function ManufacturerPreviewPage() {
  const me = useMe(),
    s = useOwnProfileAuthority("manufacturer-preview"),
    t = useTranslations("manufacturerPortal"),
    portal = useManufacturerPortal();
  const enabled = s.allowed && !me.data?.gates.initialNdaRequired;
  const q = useQuery({
    queryKey: s.queryKey,
    enabled,
    queryFn: ({ signal }) =>
      s.read(signal, async () => {
        const v = manufacturerPreviewSchema.parse(await api("/v1/profiles/own/portal/preview", { signal }));
        if (v.accountId !== me.data?.user.id || v.organizationId !== me.data?.user.organizationId)
          throw new ApiError(403, "forbidden", "");
        return v;
      }),
  });
  return (
    <>
      <PageTitle title={t("previewCard")} />
      {q.isError || s.authorityDenied || !enabled ? (
        <ErrorState onRetry={() => void q.refetch()} />
      ) : !q.data ? (
        <p role="status">{t("load")}</p>
      ) : (
        <PreviewSwitch view={q.data} portal={portal.view} />
      )}
    </>
  );
}
/** Published profile: the operator card OP-03 (P:187); otherwise, and while data is incomplete, the section list. */
function PreviewSwitch({ view, portal }: { view: ManufacturerPreview; portal: ManufacturerPortal | undefined }) {
  const hidden = portal?.profileId === view.profileId && !portal.visibleToOperators;
  return portal && portal.profileId === view.profileId && view.published ? (
    <PublishedPreview view={view} portal={portal} hidden={hidden} />
  ) : (
    <PreviewContent view={view} hidden={hidden} />
  );
}
function PublishedPreview({ view, portal, hidden }: { view: ManufacturerPreview; portal: ManufacturerPortal; hidden: boolean }) {
  const t = useTranslations("manufacturerPortal");
  const freshness = useFreshnessConfirmation(portal.profileId).view;
  const company = operatorCard(view, portal, freshness?.state ?? "active");
  return company ? (
    <OperatorCardPreview company={company} hidden={hidden} cooperation={typeof view.worksWithCount === "number"}
      banner={<PreviewBanner text={t(hidden ? "previewHidden" : "previewPublished")} />} />
  ) : (
    <PreviewContent view={view} hidden={hidden} />
  );
}
export function PreviewContent({
  view: v,
  embedded = false,
  hidden = false,
}: {
  view: ManufacturerPreview;
  embedded?: boolean;
  /** IMBC-11: verified, but not in the operator catalogue yet. */
  hidden?: boolean;
}) {
  const t = useTranslations("manufacturerPortal"),
    label = useTranslations("profileEditor.sections"),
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
    <dl className="profile-kv">
      {pairs.map(([k, value]) => (
        <div key={k} className="profile-kv-row">
          <dt>{k}</dt>
          <dd>{value ?? "—"}</dd>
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
      <EmptyState title={t("noHistory")} />
    );
  const sections: Record<SectionKind, ReactNode> = {
    main_information: kv([
      [p("company"), one?.legalInformation.legalName ?? v.organizationName],
      [p("bin"), v.bin],
      [brand("description"), one?.description],
      [e("productionAddress"), one?.legalInformation.legalAddress],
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
        <>{[c.fullName, c.position, c.email, c.phone].filter(Boolean).join(" · ") || "—"}</>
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
        .filter((x) => !x.notHeld)
        .map((x) => (
          <>
            {[
              x.certificateType?.names[locale] ?? x.certificateType?.code ?? x.customTypeName,
              x.number,
              x.expiresOn ? fmt.date(x.expiresOn) : null,
            ]
              .filter(Boolean)
              .join(" · ") || "—"}
          </>
        )),
    ),
    documents: list(
      (v.sections.documents?.documents ?? []).map((x) => (
        <>{x.documentType?.names[locale] ?? x.documentType?.code ?? x.customName ?? "—"}</>
      )),
    ),
  };
  return (
    <section
      className="space-y-4"
      data-screen={embedded ? undefined : "MFR-PREVIEW"}
      data-preview-profile={v.profileId}
      data-published={v.published}
    >
      {!embedded && (
        <div className="imbc-card p-4 flex flex-wrap items-center justify-between gap-3" data-manufacturer-preview>
          <div className="flex items-center gap-2 min-w-0">
            <Icon name="eye" />
            <span>{t(v.published ? (hidden ? "previewHidden" : "previewPublished") : "previewUnpublished")}</span>
          </div>
          <Link className={buttonClass({})} to="/profile">
            <Icon name="arrow-left" />
            {t("previewBack")}
          </Link>
        </div>
      )}
      <div className="imbc-card p-5 flex items-center gap-3">
        {one?.logo&&fileUrl(one.logo)&&["image/png","image/jpeg"].includes(one.logo.mediaType??"") ? <img src={fileUrl(one.logo)!} className="mfr-logo" alt={brand("logo")}/> : <CompanyLogo large name={v.organizationName} />}
        <h1 className="page-title">{v.organizationName}</h1>
      </div>
      <nav className="profile-tabs flex flex-wrap gap-3" aria-label={t("previewCard")}>
        {order.map((kind) => (
          <a className="text-sm text-primary" key={kind} href={"#preview-" + kind}>
            {label(kind)}
          </a>
        ))}
      </nav>
      <div className="profile-content">
        {order.map((kind) => (
          <section key={kind} className="profile-anchor-section imbc-card p-5" id={"preview-" + kind}>
            <h2 className="section-title">{label(kind)}</h2>
            {sections[kind]}
          </section>
        ))}
      </div>
    </section>
  );
}
