import { can, type Role } from "@imbc/contracts";
import { Link, useLocation } from "react-router";
import { useTranslations } from "use-intl";

import { buttonClass } from "@/portal/ui/button";

/**
 * Блок «Работа с компанией»: слот `options.profileActions` прототипа в разметке `section.imbc-card.sme-block`.
 * Ссылки на страницы, которые профиль открывал и раньше (заметки, запросы, сотрудничество, визиты, записи IMBC);
 * условия те же, что были в карточке (GEN-08: интерфейс только прячет, права решает сервер). Нет ссылок — нет блока.
 */
export function ProfileLinks({ company, role }: { company: { profileId: string }; role: Role | undefined }) {
  const t = useTranslations("portal.company");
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
