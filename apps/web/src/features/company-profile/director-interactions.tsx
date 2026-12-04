import { can, catalogDownloadContext, staffWorkSummarySchema, type Role } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { useTranslations } from "use-intl";

import { useFormat } from "@/i18n/format";
import { api } from "@/lib/api";
import { useMe } from "@/lib/session";
import { Badge } from "@/portal/ui/badge";
import { linkClass } from "@/portal/ui/field";

import { Kv, ProfileCard } from "./profile-card";

/**
 * Раздел «Взаимодействия» директора IMBC: `directorProfile` прототипа (js/roles/director.js) — строки «Крупных
 * операторов», «Визиты операторов», «Заметки операторов» и «Правки на проверке». Число визитов и заметок — сводный
 * показатель (матрица ролей 28.11: ГД «читает сводные показатели»): отдельный запрос
 * `GET /v1/profiles/:id/operator-activity/summary` считает записи раздела оператора «Работа с компанией» (с перенесёнными
 * из прежних страниц, миграция 0107), без текста и без события аудита. Сами записи видны только организации оператора
 * (P1-05, решение владельца 05.12.2026), поэтому ссылки «Открыть» нет. Прежние внутренние страницы IMBC (проверка благонадёжности, обследования, записи, AGAR/CDP — ТЗ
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
  const id = company.profileId;
  const from = `/companies/${id}`;
  const imbc = can(role, "imbc_records.read") !== null;
  // P1-05 (owner's decision 05.12.2026): the director reads only the counts of operator visits and notes (roles-matrix
  // 28.11 «сводные показатели»); the records themselves stay with the operator's own organisation, so there is no link.
  const counts = role === "director" && imbc;
  const actor = useMe().data?.user;
  const identity = actor ? catalogDownloadContext(actor) : null;
  const summary = useQuery({
    queryKey: ["staff-operator-activity-summary", identity, id],
    enabled: !!identity && counts,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) =>
      staffWorkSummarySchema.parse(
        await api("/v1/profiles/" + encodeURIComponent(id) + "/operator-activity/summary", {
          signal,
          headers: { "x-imbc-work-context": identity! },
        }),
      ),
  });
  // Число из сводки; пока она загружается или недоступна — «—».
  const counted = (value: number | null | undefined) => (
    <span className="tabular-nums" data-director-count="">
      {value === null || value === undefined ? "—" : format.number(value)}
    </span>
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
        {counts ? <Kv label={t("visits")}>{counted(summary.data?.visits)}</Kv> : null}
        {counts ? <Kv label={t("notes")}>{counted(summary.data?.notes)}</Kv> : null}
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
