import { can, type Role } from "@imbc/contracts";
import { Link, useLocation } from "react-router";
import { useTranslations } from "use-intl";

import { useFormat } from "@/i18n/format";
import { Badge } from "@/portal/ui/badge";
import { linkClass } from "@/portal/ui/field";

import { Kv, ProfileCard } from "./profile-card";

/**
 * Раздел «Взаимодействия» директора IMBC: `directorProfile` прототипа (js/roles/director.js) — строки «Крупных
 * операторов», «Визиты операторов», «Заметки операторов» и «Правки на проверке». Заметки и визиты операторов директор
 * читает на их страницах (OPR-22, IMBC-04); счётчиков визитов и заметок в данных карточки нет, поэтому вместо числа —
 * ссылка «Открыть». Прежние внутренние страницы IMBC (проверка благонадёжности, обследования, записи, AGAR/CDP — ТЗ
 * IMBC-04…09, IMBC-15, IMBC-22) в макете не показаны: они собраны тихой строкой под разделом. Права решает сервер (GEN-08).
 */
export function DirectorInteractions({
  company,
  role,
}: {
  /** `worksWithCount: null` — профиль не опубликован, счётчика «N из 3» у него нет (ответ Абая 13.11 №26). */
  company: { profileId: string; worksWithCount: number | null; pendingChanges: boolean };
  role: Role;
}) {
  const t = useTranslations("directorProfile");
  const diligence = useTranslations("diligence");
  const survey = useTranslations("siteSurvey");
  const records = useTranslations("imbcRecords");
  const agar = useTranslations("agarCdp");
  const format = useFormat();
  const origin = useLocation();
  const id = company.profileId;
  const from = `/companies/${id}`;
  const imbc = can(role, "imbc_records.read") !== null;
  const open = (to: string, label: string, state: unknown = { from }) => (
    <Link className={linkClass} to={to} state={state}>
      {label}
    </Link>
  );
  const internal = imbc
    ? [
        { key: "diligence", label: diligence("open"), to: `/imbc/profiles/${id}/due-diligence` },
        { key: "surveys", label: survey("openSurveys"), to: `/imbc/profiles/${id}/site-surveys` },
        { key: "records", label: records("open"), to: `/imbc/profiles/${id}/records` },
        { key: "agar", label: agar("open"), to: `/imbc/profiles/${id}/agar-cdp` },
      ]
    : [];
  return (
    <ProfileCard title={t("title")}>
      <div data-director-interactions="">
        <Kv label={t("majorOperators")}>
          {company.worksWithCount === null ? null : can(role, "works_with.read_who") !== null ? (
            <Link className={`${linkClass} tabular-nums`} to={`/imbc/profiles/${id}/operator-cooperation`} state={{ from }}>
              {format.number(company.worksWithCount)}
            </Link>
          ) : (
            <span className="tabular-nums">{format.number(company.worksWithCount)}</span>
          )}
        </Kv>
        {imbc ? <Kv label={t("visits")}>{open(`/imbc/profiles/${id}/operator-visits`, t("open"))}</Kv> : null}
        {can(role, "operator_notes.read") !== null ? (
          <Kv label={t("notes")}>
            {open(`/companies/${id}/operator-notes`, t("open"), {
              from,
              companyFrom: (origin.state as { from?: unknown } | null)?.from,
            })}
          </Kv>
        ) : null}
        {company.pendingChanges ? (
          <Kv label={t("pending")}>
            <Badge label={t("pending")} tone="warning" />
          </Kv>
        ) : null}
        {internal.length ? (
          <nav
            className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3 text-xs text-slate-500"
            aria-label={t("internal")}
            data-director-internal-links=""
          >
            <span>{t("internal")}:</span>
            {internal.map((item) => (
              <Link key={item.key} className="hover:underline text-primary" to={item.to} state={{ from }}>
                {item.label}
              </Link>
            ))}
          </nav>
        ) : null}
      </div>
    </ProfileCard>
  );
}
