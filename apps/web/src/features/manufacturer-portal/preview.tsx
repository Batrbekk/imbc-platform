import { useSectionValues } from "@/features/company-profile/section-values";
import {
  manufacturerPreviewSchema,
  type ManufacturerPortal,
  type ManufacturerPreview,
  type SectionKind,
} from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useRef } from "react";
import { Link, useLocation } from "react-router";
import { useTranslations } from "use-intl";
import { PageTitle } from "@/components/app/page-title";
import { useOwnProfileAuthority } from "@/features/profile/scope";
import { useManufacturerPortal } from "./data";
import { OperatorCardPreview, PreviewBanner } from "./preview-card";
import { operatorCard } from "./preview-data";
import { useFreshnessConfirmation } from "@/features/profile/freshness-data";
import { api, ApiError } from "@/lib/api";
import { useMe } from "@/lib/session";
import { buttonClass } from "@/portal/ui/button";
import { ErrorState } from "@/portal/ui/error-state";
import { Icon } from "@/portal/ui/icon";
import { fileUrl } from "@/features/company-profile/profile-data";
import { ProfileHeaderFrame } from "@/features/company-profile/profile-header";
import { ProfileNav } from "@/features/company-profile/profile-nav";
import { PROFILE_TABS, type ProfileTab } from "@/features/company-profile/profile-data";
import { useProfileSpy } from "@/features/company-profile/use-profile-spy";
const groups: Partial<Record<ProfileTab,SectionKind[]>> = {about:["main_information","personnel"],products:["products"],production:["production"],docs:["certificates","documents"],contacts:["contacts"]};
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
  const t = useTranslations("manufacturerPortal"), label = useTranslations("profileEditor.sections");
  const brand = useTranslations("manufacturerProfileWorkspace"), one = v.sections.main_information;
  const sections = useSectionValues(v), company = useTranslations("portal.company");
  const page=useRef<HTMLElement>(null), header=useRef<HTMLElement>(null), bar=useRef<HTMLDivElement>(null);
  const {key}=useLocation();
  const spy=useProfileSpy({tabs:PROFILE_TABS, initialTab:"about", memory:key+"|draft|"+v.profileId,header,bar,page});
  return (
    <section
      ref={page} className="space-y-4 profile-page"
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
      <ProfileHeaderFrame name={v.organizationName} bin={v.bin ?? "—"} regions={[]} statuses={null}
        headerRef={header} avatar={one?.logo && fileUrl(one.logo) && ["image/png","image/jpeg"].includes(one.logo.mediaType??"") ? <img src={fileUrl(one.logo)!} className="mfr-logo" alt={brand("logo")}/> : undefined}
        nav={<ProfileNav active={spy.active} counts={{}} onSelect={spy.scrollTo} />} />
      <div className="profile-content">
        {PROFILE_TABS.map(tab=><section key={tab} id={"sec-"+tab} data-profile-section={tab} className="profile-anchor-section imbc-card p-5 space-y-4">
          <h2 className="section-title">{company("tab."+tab)}</h2>
          {groups[tab]!.map(kind=><div key={kind} id={"preview-"+kind}>{groups[tab]!.length>1 && <h3 className="mb-2 font-medium">{label(kind)}</h3>}{sections[kind]}</div>)}
        </section>)}
      </div>
    </section>
  );
}
