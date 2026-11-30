import { lpsOperatorEvidencePageSchema, type LpsProjectDetails } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { OriginalRow } from "@/features/lps/source-evidence";
import { useFormat } from "@/i18n/format";
import { api } from "@/lib/api";
import { Icon } from "@/portal/ui/icon";
import { Property } from "@/portal/ui/property";
import { operatorLpsName } from "./name";

const ATTACHMENTS_PAGE = 50;

/**
 * Every other field of the project record on the operator's card (owner decision 30.11.2026, delta v1.4, instead of the
 * seven fields of LPS-09). Same layout as the director's `lpsDetails`: label over value, empty fields are not shown.
 */
export function OperatorProjectFields({ details }: { details: LpsProjectDetails }) {
  const t = useTranslations("lps"),
    fmt = useFormat(),
    locale = useLocale();
  const field = (key: string, label: string, value: ReactNode, numeric = false) =>
    value == null || value === "" ? null : (
      <Property key={key} label={label}>
        <span className={numeric ? "tabular-nums" : "whitespace-pre-wrap break-words"} translate={numeric ? undefined : "no"}>
          {value}
        </span>
      </Property>
    );
  return (
    <div data-operator-lps-details="" className="space-y-4">
      {field("sourceType", t("columns.sourceType"), operatorLpsName(details.sourceType, locale))}
      {field("countries", t("columns.countries"), details.countries.map((c) => operatorLpsName(c, locale)).join(", "))}
      {field("cities", t("columns.cities"), details.locations.map((l) => l.city).filter(Boolean).join(", "))}
      {field("investment", t("columns.investmentUsd"), details.investmentUsd === null ? null : fmt.decimal(details.investmentUsd), true)}
      {field("jobs", t("columns.newJobs"), details.newJobs === null ? null : fmt.number(details.newJobs), true)}
      {details.contacts.map((c, index) => (
        <div key={index} className="space-y-4">
          {field("name", t("columns.contactNames"), c.fullName)}
          {field("position", t("columns.contactTitles"), c.roleTitle)}
          {field("email", t("columns.emails"), c.emails.join(", "))}
          {field("phone", t("columns.phones"), c.phones.join(", "))}
        </div>
      ))}
      {field("comment", t("columns.comment"), details.comment)}
    </div>
  );
}

/**
 * «Вложения» of the design (`canReadProjectAttachments`): the original rows of the source workbook and the accepted import
 * plan, read only. The IMBC decision history on a row stays with IMBC staff.
 */
export function OperatorProjectAttachments({ entryId }: { entryId: string }) {
  const t = useTranslations("lpsProjects"),
    source = useTranslations("lps.sourceEvidence"),
    format = useFormat();
  const page = useQuery({
    queryKey: ["lps-operator-attachments", entryId],
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) =>
      lpsOperatorEvidencePageSchema.parse(
        await api(`/v1/lps/operator/projects/${encodeURIComponent(entryId)}/source-evidence?limit=${ATTACHMENTS_PAGE}`, { signal }),
      ),
  });
  const rows = page.data?.items ?? [];
  return (
    <section aria-labelledby="lps-attachments-title" className="space-y-2.5" data-operator-lps-attachments="">
      <h3 id="lps-attachments-title" className="text-[13px] font-semibold text-slate-900">{t("attachments")}</h3>
      <div className="rounded-[10px] border border-border divide-y divide-slate-100 overflow-hidden">
        {page.isError ? (
          <p role="alert" className="p-4 text-xs text-slate-500">{t("filesUnavailable")}</p>
        ) : page.isPending ? (
          <p role="status" className="p-4 text-xs text-slate-500">{source("loading")}</p>
        ) : rows.length === 0 ? (
          <p className="p-4 text-xs text-slate-500">{t("emptyAttachments")}</p>
        ) : (
          rows.map((row) => (
            <Collapsible key={row.rowId}>
              <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-3 p-3 text-left hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [&[data-panel-open]>i:last-child]:rotate-180">
                <Icon name="file" className="text-[22px] text-slate-500 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium text-slate-800 break-words">{row.sourceFilename}</div>
                  <div className="text-xs text-slate-500 mt-1 tabular-nums">
                    {t("attachmentRow", { sheet: row.raw.sheet, number: format.number(row.raw.row) })}
                  </div>
                </div>
                <Icon name="caret-down" className="text-slate-500 shrink-0 transition-transform" />
              </CollapsibleTrigger>
              <CollapsibleContent className="p-3 pt-0">
                <OriginalRow row={row} />
              </CollapsibleContent>
            </Collapsible>
          ))
        )}
      </div>
      {page.data && page.data.total > rows.length ? (
        <p className="text-xs text-slate-500">{t("attachmentsShown", { shown: format.number(rows.length), total: format.number(page.data.total) })}</p>
      ) : null}
    </section>
  );
}
