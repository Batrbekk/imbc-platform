import { FormGrid, FormGridFull } from "@/portal/ui/form-grid";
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
    <FormGrid data-director-lps-details="">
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
        <FormGridFull key={c.id}><FormGrid>
          {field("name", t("columns.contactNames"), c.fullName)}
          {field("position", t("columns.contactTitles"), c.roleTitle)}
          {field("email", t("columns.emails"), c.emails.join(", "))}
          {field("phone", t("columns.phones"), c.phones.join(", "))}
        </FormGrid></FormGridFull>
      ))}
      {row.comment ? <FormGridFull>{field("comment", t("columns.comment"), row.comment)}</FormGridFull> : null}
      <FormGridFull><LpsSourceEvidenceDisclosure key={row.id} entryId={row.id} /></FormGridFull>
    </FormGrid>
  );
}
