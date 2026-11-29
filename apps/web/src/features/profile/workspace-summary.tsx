import {
  type OwnProfile,
  type OwnSectionsOverview,
  type ProfileSubmissionState,
  displayCompleteness,
} from "@imbc/contracts";
import { useTranslations } from "use-intl";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useFormat } from "@/i18n/format";

export function ProfileView({
  profile,
  overview,
  state,
}: {
  profile: OwnProfile;
  overview: OwnSectionsOverview;
  state?: ProfileSubmissionState;
}) {
  const t = useTranslations("profile");
  const editor = useTranslations("profileEditor");
  const catalog = useTranslations("catalog");
  const format = useFormat();
  const values = [
    [t("company"), profile.organizationName],
    [t("bin"), profile.bin],
    [t("completeness"), `${format.number(displayCompleteness(overview.completenessPct))} %`],
    [t("updateStatus"), profile.updateStatus ? catalog(`status.${profile.updateStatus}`) : t("notVerifiedYet")],
    [t("tier"), profile.tier ? catalog(`tierValue.${profile.tier}`) : t("notVerifiedYet")],
    [t("registeredAt"), format.date(profile.registeredAt)],
    [t("verifiedAt"), format.date(profile.verifiedAt)],
  ];
  return (
    <Card>
      <CardContent>
        <dl className="grid gap-3 text-sm">
          <div className="grid gap-1 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <dt className="text-muted-foreground">{t("status")}</dt>
            <dd className="flex flex-wrap gap-2">
              <Badge>{t(`statusValue.${overview.profileStatus}`)}</Badge>
              {(state?.hasUnsubmittedChanges ?? overview.sections.some((section) => section.hasWorkingChanges)) ? (
                <Badge variant="outline">{editor("unsubmitted")}</Badge>
              ) : overview.hasPendingChanges || (state?.profileStatus === "verified" && state.activeAssignmentId) ? (
                <Badge variant="outline">{t("pendingChanges")}</Badge>
              ) : null}
            </dd>
          </div>
          {values.map(([label, value]) => (
            <div key={label} className="grid gap-1 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="break-words">{value}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}
