import { can, imbcAssessmentReadSchema } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "use-intl";

import { useFormat } from "@/i18n/format";
import { api } from "@/lib/api";
import { useMe } from "@/lib/session";
import { Badge } from "@/portal/ui/badge";
import { usePortalFormat } from "@/portal/ui/use-portal-format";

import { Kv, KvNote } from "./profile-card";

/**
 * «Оценка IMBC» компании в карточке (просьба IMBC 03.12.2026, B12): текущая — последнего по дате визита обследования с
 * оценкой. Только роли с `imbc_assessment.read` (SME, ГД, Администратор IMBC; одно место — policy-rules.ts); сервер
 * отвечает остальным 403 (GEN-08), здесь строка просто не появляется.
 */
export function ProfileAssessment({ profileId }: { profileId: string }) {
  const t = useTranslations("portal.company");
  const survey = useTranslations("smeField");
  const fmt = useFormat();
  const portal = usePortalFormat();
  const me = useMe();
  const role = me.data?.user.role;
  const allowed = !!role && me.data?.user.organizationType === "imbc" && can(role, "imbc_assessment.read") !== null;
  const q = useQuery({
    queryKey: ["imbc-assessment", me.data?.user.id, profileId],
    enabled: allowed,
    retry: false,
    queryFn: async ({ signal }) => {
      const value = imbcAssessmentReadSchema.parse(await api(`/v1/profiles/${profileId}/imbc-assessment`, { signal }));
      if (value.profileId !== profileId) throw new Error("assessment_scope");
      return value;
    },
  });
  if (!allowed || q.isError || !q.data) return null;
  const current = q.data.current;
  return (
    <Kv label={t("kv.assessment")}>
      {current ? (
        <span data-company-assessment="">
          <Badge label={survey("assessmentValue", { value: fmt.decimal(String(current.percent)) })} tone="info" />
          <KvNote>
            {current.source === "analyst_workbook" ? t("kv.assessmentWorkbook") : t("kv.assessmentVisit", { date: portal.date(current.visitOn) })}
            {current.source === "analyst_workbook" && current.visitOn ? ` · ${portal.date(current.visitOn)}` : null}
          </KvNote>
          <KvNote>{t("kv.assessmentStaff")}</KvNote>
        </span>
      ) : (
        <span className="profile-unconfirmed">{t("kv.assessmentMissing")}</span>
      )}
    </Kv>
  );
}
