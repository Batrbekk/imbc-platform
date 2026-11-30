import type { LpsEntryRead } from "@imbc/contracts";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
import { LpsSourceEvidenceDisclosure } from "@/features/lps/source-evidence";
import { operatorLpsName } from "@/features/lps-operator/name";
import { Property } from "@/portal/ui/property";

/** GD project detail: only requested after opening the staff-authorized project. */
export function DirectorFields({ row }: { row: LpsEntryRead }) {
  const t = useTranslations("lps"),
    fmt = useFormat(),
    locale = useLocale();
  // `lpsDetails` прототипа: `ui.property` — подпись над значением, пустые поля не выводятся.
  const field = (key: string, label: string, value: ReactNode, numeric = false) =>
    value == null || value === "" ? null : (
      <Property key={key} label={label}>
        <span className={numeric ? "tabular-nums" : "whitespace-pre-wrap break-words"} translate={numeric ? undefined : "no"}>
          {value}
        </span>
      </Property>
    );
  return (
    <div data-director-lps-details="" className="space-y-4">
      {field(
        "countries",
        t("columns.countries"),
        row.company.countries.map((c) => operatorLpsName(c, locale)).join(", "),
      )}
      {field(
        "cities",
        t("columns.cities"),
        row.locations
          .map((l) => l.city)
          .filter(Boolean)
          .join(", "),
      )}
      {field(
        "investment",
        t("columns.investmentUsd"),
        row.investmentUsd === null ? null : fmt.decimal(row.investmentUsd),
        true,
      )}
      {field("jobs", t("columns.newJobs"), row.newJobs === null ? null : fmt.number(row.newJobs), true)}
      {row.contacts.map((c) => (
        <div key={c.id} className="space-y-4">
          {field("name", t("columns.contactNames"), c.fullName)}
          {field("position", t("columns.contactTitles"), c.roleTitle)}
          {field("email", t("columns.emails"), c.emails.join(", "))}
          {field("phone", t("columns.phones"), c.phones.join(", "))}
        </div>
      ))}
      {field("comment", t("columns.comment"), row.comment)}
      <LpsSourceEvidenceDisclosure key={row.id} entryId={row.id} />
    </div>
  );
}
