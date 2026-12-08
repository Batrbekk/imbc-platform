import { manufacturerPreviewSchema, type ManufacturerPortal, type ManufacturerPreview, type UpdateStatus } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "use-intl";
import { PageTitle } from "@/components/app/page-title";
import { useOwnProfileAuthority } from "@/features/profile/scope";
import { useFreshnessConfirmation } from "@/features/profile/freshness-data";
import { api, ApiError } from "@/lib/api";
import { useMe } from "@/lib/session";
import { ErrorState } from "@/portal/ui/error-state";
import { useManufacturerPortal } from "./data";
import { OperatorCardPreview, PreviewBanner } from "./preview-card";
import { operatorCard } from "./preview-data";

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
        <OwnPreview view={q.data} portal={portal.view?.profileId === q.data.profileId ? portal.view : undefined} />
      )}
    </>
  );
}

function OwnPreview({ view, portal }: { view: ManufacturerPreview; portal?: ManufacturerPortal }) {
  // The reviewer uses a frozen assignment and must never query the manufacturer's own endpoints.
  return view.published && portal ? <PublishedSnapshot view={view} portal={portal} /> : <PreviewContent view={view} portal={portal} />;
}
function PublishedSnapshot({ view, portal }: {view: ManufacturerPreview; portal: ManufacturerPortal}) {
  const freshness = useFreshnessConfirmation(portal.profileId);
  return <PreviewContent view={view} portal={portal} freshness={freshness.view?.state} />;
}

export function PreviewContent({ view, portal, embedded = false, freshness = "active" }: {
  view: ManufacturerPreview; portal?: ManufacturerPortal; embedded?: boolean; freshness?: UpdateStatus;
}) {
  const t = useTranslations("manufacturerPortal");
  const hidden = Boolean(portal && !portal.visibleToOperators);
  const lifecycle = view.published && portal?.tier ? undefined : view.published ? "verified"
    : embedded || portal?.lifecycle === "under_review" ? "submitted" : portal?.lifecycle === "needs_revision" ? "returned" : "draft";
  return <OperatorCardPreview company={operatorCard(view, portal, freshness)} hidden={hidden} embedded={embedded}
    published={view.published} lifecycle={lifecycle} cooperation={view.published && typeof view.worksWithCount === "number"}
    banner={embedded ? null : <PreviewBanner text={t(!view.published ? "previewUnpublished" : hidden ? "previewHidden" : "previewPublished")} />} />;
}
