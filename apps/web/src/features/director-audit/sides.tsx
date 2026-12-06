import type { DirectorAuditDetail } from "@imbc/contracts";
import { useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
import { useAuditLabels } from "./labels";

/**
 * «До изменения» / «После изменения» of one audit event (A-23, ADM-12, OBS-S09b; SYS-07): the reader's allowed projection
 * from the server, with localized field names and values instead of raw JSON or keys. A creation has no previous state,
 * an older event may have no stored values: both say so instead of an empty «—».
 */
export function AuditSides({ entry }: { entry: Pick<DirectorAuditDetail, "action" | "before" | "after" | "changes"> }) {
  const t = useTranslations("directorAudit"),
    fmt = useFormat(),
    labels = useAuditLabels();
  const before = entry.before && Object.keys(entry.before).length ? entry.before : null;
  const after = entry.after && Object.keys(entry.after).length ? entry.after : null;
  const created = /(^|[._])(create|created|invited|registered)$/.test(entry.action);
  if (!before && !after && entry.changes.length)
    return (
      <dl className="rounded-[8px] border border-border bg-slate-50 p-3 space-y-2" data-audit-changes="">
        {entry.changes.map((c, i) => (
          <div key={i}>
            <dt className="font-medium">{labels.field(c.field)}</dt>
            <dd className="text-xs text-slate-600">
              {t("detail.before")}: {labels.fieldValue(c.field, c.before, fmt.number)} → {t("detail.after")}:{" "}
              {labels.fieldValue(c.field, c.after, fmt.number)}
            </dd>
          </div>
        ))}
      </dl>
    );
  if (!before && !after) return <p className="text-xs text-slate-500" data-audit-sides-missing="">{t("detail.noValues")}</p>;
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3" data-audit-sides="">
      {([["before", before], ["after", after]] as const).map(([side, values]) => (
        <div key={side} className="rounded-[8px] border border-border bg-slate-50 p-3" data-audit-side={side}>
          <p className="font-medium mb-2">{t("detail." + side)}</p>
          {values ? (
            <dl className="space-y-1">
              {Object.entries(values).map(([field, value]) => (
                <div key={field} className="text-xs">
                  <dt className="inline text-slate-500">{labels.field(field)}: </dt>
                  <dd className="inline text-slate-700">{labels.fieldValue(field, value, fmt.number)}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-xs text-slate-500">{t(side === "after" ? "detail.noAfter" : created ? "detail.noBefore" : "detail.beforeNotRecorded")}</p>
          )}
        </div>
      ))}
    </div>
  );
}
