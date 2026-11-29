import { can, catalogVisibilitySchema } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "react-router";
import { useTranslations } from "use-intl";
import { api } from "@/lib/api";
import { useMe } from "@/lib/session";
import { Icon } from "@/portal/ui/icon";
import { diligencePath } from "./api";

/**
 * IMBC-11, REV-07: tells IMBC staff whether operators see the company now and, if not, why. A
 * verified profile stays out of the catalogue until it has a due-diligence result of green or amber;
 * on the test stand Adata is often unavailable, so the expert gets a link to set the result by hand.
 * The server checks `imbc_records.read` (GEN-08); the block is hidden for other roles.
 */
export function CatalogVisibilityNotice({ profileId, refreshKey }: { profileId: string; refreshKey?: unknown }) {
  const t = useTranslations("catalogVisibility"),
    me = useMe(),
    location = useLocation();
  const role = me.data?.user.role;
  const allowed = !!role && me.data?.user.organizationType === "imbc" && can(role, "imbc_records.read") !== null;
  const q = useQuery({
    queryKey: ["catalog-visibility", me.data?.user.id, profileId, refreshKey],
    enabled: allowed,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const value = catalogVisibilitySchema.parse(await api(`${diligencePath(profileId)}/visibility`, { signal }));
      if (value.profileId !== profileId) throw new Error("visibility_scope");
      return value;
    },
  });
  if (!allowed || q.isError || !q.data) return null;
  const v = q.data;
  const canSet = role === "expert" && can(role, "imbc_records.edit") !== null;
  return (
    <div
      className={`mfr-notice${v.visibleToOperators ? "" : " mfr-notice-warning"}`}
      role="status"
      data-catalog-visibility={v.visibleToOperators ? "visible" : v.hiddenReason}
    >
      <Icon name={v.visibleToOperators ? "check-circle" : "eye-slash"} />
      <div className="min-w-0 space-y-1">
        <p>
          <strong>{t(v.visibleToOperators ? "visible" : "hidden")}</strong>
          {v.hiddenReason ? <> {t(`reason.${v.hiddenReason}`)}</> : null}
        </p>
        {canSet && (v.hiddenReason === "no_diligence_result" || v.hiddenReason === "diligence_red") && (
          <Link
            className="font-medium underline"
            to={`/imbc/profiles/${profileId}/due-diligence`}
            state={{ from: location.pathname + location.search }}
          >
            {t("setResult")}
          </Link>
        )}
      </div>
    </div>
  );
}
