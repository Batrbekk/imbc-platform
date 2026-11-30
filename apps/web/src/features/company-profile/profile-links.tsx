import { can, type ProfileStatus as ProfileLifecycle, type ProfileTier, type Role } from "@imbc/contracts";
import { useState } from "react";
import { Link, useLocation } from "react-router";
import { useTranslations } from "use-intl";

import { Badge } from "@/portal/ui/badge";
import { Button, buttonClass } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { TierChangePanel } from "@/features/profile-tier/tier-change-panel";

/**
 * Блок «Работа с компанией»: слот `options.profileActions` прототипа в разметке `section.imbc-card.sme-block`.
 * Ссылки на страницы, которые профиль открывал и раньше (заметки, запросы, сотрудничество, визиты, записи IMBC);
 * условия те же, что были в карточке (GEN-08: интерфейс только прячет, права решает сервер). Нет ссылок — нет блока.
 */
export function ProfileLinks({ company, role, name, unpublished }: {
  company: { profileId: string; tier?: ProfileTier | null; siteSurveyed?: boolean | null };
  role: Role | undefined;
  /** Название компании для панели «Изменить Tier». */
  name?: string;
  /** Профиль не опубликован: статус анкеты вместо «Опубликован», Tier не меняется (ответ Абая 13.11 №26). */
  unpublished?: ProfileLifecycle;
}) {
  const profile = useTranslations("profile");
  const t = useTranslations("portal.company");
  const panel = useTranslations("portal.company.smePanel"),
    field = useTranslations("smeField"),
    tier = useTranslations("smeTier"),
    small = useSmallScreen(),
    [tierOpen, setTierOpen] = useState(false);
  const notes = useTranslations("operatorNotes");
  const requests = useTranslations("operatorRequests");
  const cooperation = useTranslations("operatorCooperation");
  const visits = useTranslations("operatorVisits");
  const diligence = useTranslations("diligence");
  const survey = useTranslations("siteSurvey");
  const records = useTranslations("imbcRecords");
  const agar = useTranslations("agarCdp");
  const origin = useLocation();
  if (role === undefined) return null;

  const id = company.profileId;
  const from = `/companies/${id}`;
  const operator = role === "operator";
  // Эксперт и директор IMBC: сведения due diligence, обследования, записи и AGAR/CDP.
  const showDiligence = ["expert", "director"].includes(role) && can(role, "imbc_records.read") !== null;
  const items: { key: string; label: string; to: string; state?: unknown }[] = [];
  if (["operator", "expert", "director"].includes(role) && can(role, "operator_notes.read") !== null)
    items.push({
      key: "notes",
      label: notes("title"),
      to: `/companies/${id}/operator-notes`,
      state: { from, companyFrom: (origin.state as { from?: unknown } | null)?.from },
    });
  if (operator && can(role, "operator_request.send") !== null)
    items.push({ key: "request", label: requests("titleManufacturer"), to: `/operator/requests/manufacturer?profile=${id}` });
  if (operator && can(role, "imbc_request.send") !== null)
    items.push({ key: "imbc-request", label: requests("titleImbc"), to: `/operator/requests?profile=${id}` });
  if (operator && can(role, "operator_marks.write") !== null)
    items.push({ key: "cooperation", label: cooperation("title"), to: `/companies/${id}/operator-cooperation` });
  if (showDiligence && can(role, "works_with.read_who") !== null)
    items.push({ key: "imbc-cooperation", label: cooperation("title"), to: `/imbc/profiles/${id}/operator-cooperation` });
  if (operator && can(role, "operator_marks.write") !== null)
    items.push({ key: "visits", label: visits("title"), to: `/companies/${id}/operator-visits` });
  if (showDiligence) {
    items.push({ key: "imbc-visits", label: visits("title"), to: `/imbc/profiles/${id}/operator-visits` });
    items.push({ key: "diligence", label: diligence("open"), to: `/imbc/profiles/${id}/due-diligence` });
    items.push({ key: "surveys", label: survey("openSurveys"), to: `/imbc/profiles/${id}/site-surveys` });
    items.push({ key: "records", label: records("open"), to: `/imbc/profiles/${id}/records` });
    items.push({ key: "agar", label: agar("open"), to: `/imbc/profiles/${id}/agar-cdp` });
  }
  if (role === "expert") {
    // sme.js `profileActions`: «Панель специалиста IMBC» — статус, «Записать обследование», «Изменить Tier».
    // Ссылки на записи компании (заметки и визиты операторов, сотрудничество, DD, обследования, записи IMBC,
    // AGAR/CDP — приняты в delta v1.4, OPR-22, IMBC-04) — строкой под кнопками.
    const canTier = can(role, "tier.edit", "c_imbc") !== null && !unpublished;
    return (
      <section className="imbc-card sme-block" data-sme-panel="">
        <header>
          <h2 className="section-title">{panel("title")}</h2>
          {unpublished ? <Badge label={profile(`statusValue.${unpublished}`)} tone={unpublished === "returned" ? "warning" : "neutral"} />
            : <Badge label={panel("published")} tone="success" />}
        </header>
        {!small ? (
          <div className="sme-buttons">
            <Link className={buttonClass()} to={`/imbc/profiles/${id}/inspections/new`} state={{ from }} data-fa="fr-planned">
              <Icon name="plus" />
              <span>{field("recordAction")}</span>
            </Link>
            {canTier ? <Button icon="sliders-horizontal" label={tier("title")} data-fa="sme-status" onClick={() => setTierOpen(true)} /> : null}
          </div>
        ) : null}
        {items.length ? (
          <nav className="sme-panel-links" aria-label={panel("records")}>
            {items.map((item) => (
              <Link key={item.key} className="sme-link" to={item.to} state={item.state ?? { from }}>
                {item.label}
              </Link>
            ))}
          </nav>
        ) : null}
        {canTier ? (
          <TierChangePanel
            open={tierOpen}
            profileId={id}
            companyName={name ?? ""}
            current={company.tier ?? null}
            surveyed={company.siteSurveyed ?? false}
            onClose={() => setTierOpen(false)}
          />
        ) : null}
      </section>
    );
  }
  if (!items.length) return null;
  return (
    <section className="imbc-card sme-block">
      <header>
        <h2 className="section-title">{t("work")}</h2>
      </header>
      <div className="sme-buttons">
        {items.map((item) => (
          <Link key={item.key} className={buttonClass({ small: true })} to={item.to} state={item.state ?? { from }}>
            {item.label}
          </Link>
        ))}
      </div>
    </section>
  );
}

/**
 * Оператор: ссылки на прежние страницы заметок, визитов и сотрудничества — тихой строкой под разделом «Работа с
 * компанией». Записи этих страниц лежат в прежних таблицах и в новый раздел не перенесены; блока кнопок
 * `section.sme-block` у Оператора прототипа нет (OPR-09, GEN-08: права решает сервер).
 */
export function OperatorLegacyLinks({ profileId }: { profileId: string }) {
  const t = useTranslations("portal.company");
  const notes = useTranslations("operatorNotes");
  const cooperation = useTranslations("operatorCooperation");
  const visits = useTranslations("operatorVisits");
  const origin = useLocation();
  const from = `/companies/${profileId}`;
  const items = [
    can("operator", "operator_notes.read") !== null
      ? { key: "notes", label: notes("title"), to: `${from}/operator-notes`, state: { from, companyFrom: (origin.state as { from?: unknown } | null)?.from } }
      : null,
    can("operator", "operator_marks.write") !== null ? { key: "visits", label: visits("title"), to: `${from}/operator-visits`, state: { from } } : null,
    can("operator", "operator_marks.write") !== null
      ? { key: "cooperation", label: cooperation("title"), to: `${from}/operator-cooperation`, state: { from } }
      : null,
  ].filter((item) => item !== null);
  if (!items.length) return null;
  return (
    <nav className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500" aria-label={t("legacyRecords")} data-operator-legacy-links="">
      <span>{t("legacyRecords")}:</span>
      {items.map((item) => (
        <Link key={item.key} className="hover:underline text-primary" to={item.to} state={item.state}>
          {item.label}
        </Link>
      ))}
    </nav>
  );
}
