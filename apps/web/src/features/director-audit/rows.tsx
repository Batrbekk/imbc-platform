import type { DirectorAuditDetail, DirectorAuditEvent, DirectorAuditPage } from "@imbc/contracts";
import { useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
import { Badge } from "@/portal/ui/badge";
import { Panel } from "@/portal/ui/panel";
import { Property } from "@/portal/ui/property";
import { Pagination } from "@/portal/ui/pagination";
import { MobileCardList, MobileRowCard } from "@/portal/ui/mobile-cards";
import { DataTable } from "@/portal/ui/data-table";
import { RowMenu } from "@/portal/ui/row-menu";
import { EmptyFiltered } from "@/portal/ui/empty-state";
import { Button } from "@/portal/ui/button";
import type { ReactNode } from "react";
import { useAuditLabels } from "./labels";
const tone = { success: "success", denied: "warning", failed: "danger", other: "neutral" } as const;
export function AuditRows({
  data,
  mobile,
  open,
  reset,
  change,
}: {
  data: DirectorAuditPage;
  mobile: boolean;
  open: (id: string) => void;
  reset: () => void;
  change: (p: Record<string, string>, reset?: boolean) => void;
}) {
  const t = useTranslations("directorAudit"),
    fmt = useFormat(),
    labels = useAuditLabels();
  const menu = (e: DirectorAuditEvent) => (
    <RowMenu
      name={e.id}
      fa="director-audit-menu"
      fv={e.id}
      items={[
        {
          id: "director-audit-detail",
          label: t("detail.open", { id: e.id }),
          icon: "file-text",
          onSelect: () => open(e.id),
        },
      ]}
    />
  );
  const time = (e: DirectorAuditEvent) => (
    <time dateTime={e.at} className="tabular-nums">
      <span className="block font-medium text-slate-900">{fmt.dateNumeric(e.at)}</span>{" "}
      <span className="block text-xs text-slate-500 mt-1">{fmt.time(e.at)}</span>
    </time>
  );
  const person = (e: DirectorAuditEvent) => (
    <>
      <div className="font-medium text-slate-900 break-words">{e.actor.name ?? e.actor.userId ?? "—"}</div>
      {e.actor.role && <div className="text-xs text-slate-500 mt-1 break-words">{labels.role(e.actor.role)}</div>}
      {(e.actor.organizationName ?? e.actor.organizationId) && (
        <div className="text-xs text-slate-500 mt-1 break-words">
          {e.actor.organizationName ?? e.actor.organizationId}
        </div>
      )}
    </>
  );
  // AUD-03: with the object's name (prototype `director.js`: name, then «type, id» under it); without it — type and id.
  const target = (e: DirectorAuditEvent) =>
    e.object.name ? (
      <>
        <div className="font-medium break-words" translate="no">{e.object.name}</div>
        <div className="text-xs text-slate-500 mt-1 break-words">
          {labels.object(e.object.type)}, {e.object.id ?? "—"}
        </div>
      </>
    ) : (
      <>
        <div className="font-medium break-words">{labels.object(e.object.type)}</div>
        <div className="text-xs text-slate-500 mt-1 break-words">{e.object.id ?? "—"}</div>
      </>
    );
  const result = (e: DirectorAuditEvent) => <Badge label={t("result." + e.result)} tone={tone[e.result]} />;
  const action = (e: DirectorAuditEvent) => (
    <button
      type="button"
      className="text-primary hover:underline font-medium text-left break-words"
      data-fa="director-audit-detail"
      data-fv={e.id}
      onClick={() => open(e.id)}
    >
      {labels.action(e.action)}
    </button>
  );
  const pager = (
    <Pagination
      scope="director-audit"
      page={1 + Math.floor(data.offset / data.limit)}
      pageSize={data.limit}
      total={data.total}
      onPage={(v) => change({ offset: String((v - 1) * data.limit) }, false)}
      onPageSize={(v) => change({ limit: String(v) })}
    />
  );
  const empty = (
    <EmptyFiltered scope="director-audit" title={t("empty.title")} subtitle={t("empty.body")} onReset={reset} />
  );
  if (mobile)
    return (
      <div className="imbc-card overflow-hidden" data-cabinet-result="director-audit">
        {data.items.length ? (
          <>
            <MobileCardList label={t("auditTitle")}>
              {data.items.map((e) => (
                <MobileRowCard
                  key={e.id}
                  title={labels.action(e.action)}
                  open={{ fa: "director-audit-detail", fv: e.id, onClick: () => open(e.id) }}
                  menu={menu(e)}
                  badges={[result(e)]}
                  fields={[
                    { label: t("column.time"), value: time(e) },
                    { label: t("column.person"), value: person(e) },
                    { label: t("column.object"), value: target(e) },
                  ]}
                />
              ))}
            </MobileCardList>
            {pager}
          </>
        ) : (
          empty
        )}
      </div>
    );
  return (
    <div data-cabinet-result="director-audit">
      <DataTable
        rows={data.items}
        rowKey={(e) => e.id}
        columnWidths={[13, 24, 20, 21, 14, 8]}
        columns={[
          { id: "time", header: t("column.time"), cell: time },
          { id: "person", header: t("column.person"), cell: person },
          { id: "action", header: t("column.action"), cell: action },
          { id: "object", header: t("column.object"), cell: target },
          { id: "result", header: t("column.result"), cell: result },
        ]}
        rowActions={menu}
        empty={empty}
        footer={data.items.length ? pager : null}
      />
    </div>
  );
}
export function AuditEventPanel({
  entry,
  filter,
  id,
  close,
  status,
}: {
  entry?: DirectorAuditDetail;
  filter: (conditions: Record<string, string>) => void;
  id: string;
  close: () => void;
  status: ReactNode;
}) {
  const t = useTranslations("directorAudit"),
    fmt = useFormat(),
    labels = useAuditLabels();
  return (
    <Panel
      open
      onClose={close}
      title={t("detail.title")}
      eyebrow={id}
      kind="director-audit-detail"
      icon="clipboard-text"
      footer={<Button label={t("close")} data-fa="close-panel" />}
    >
      {status ??
        (entry ? (
          <div className="space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4" data-audit-metadata="">
              {[
                ["time", fmt.dateTime(entry.at)],
                ["action", labels.action(entry.action)],
                ["actor", entry.actor.name ?? entry.actor.userId ?? "—"],
                ["role", labels.role(entry.actor.role)],
                ["organization", entry.actor.organizationName ?? entry.actor.organizationId ?? "—"],
                ["target", entry.object.name ?? labels.object(entry.object.type)],
                ["targetId", entry.object.id ?? "—"],
              ].map(([key, value]) => (
                <Property key={key} label={t("detail." + key)}>
                  {value}
                </Property>
              ))}
              <Property label={t("detail.result")}>
                <Badge label={t("result." + entry.result)} tone={tone[entry.result]} />
              </Property>
              {/* P1-08 (05.12.2026): the IP of the event is part of the director's card (`details` of js/roles/director.js). */}
              <Property label={t("detail.ip")}>
                <span className="tabular-nums">{entry.ip ?? "—"}</span>
              </Property>
            </div>
            <div className="flex flex-wrap gap-2">
              {entry.actor.userId && (
                <Button
                  small
                  label={t("detail.personEvents")}
                  onClick={() => filter({ userId: entry.actor.userId! })}
                />
              )}
              {entry.actor.organizationId && (
                <Button
                  small
                  label={t("detail.organizationEvents")}
                  onClick={() => filter({ organizationId: entry.actor.organizationId! })}
                />
              )}
              {entry.object.id && (
                <Button
                  small
                  label={t("detail.objectEvents")}
                  onClick={() => filter({ objectType: entry.object.type, objectId: entry.object.id! })}
                />
              )}
            </div>
            {entry.actor.identitySource === "identifiers" && (
              <p className="text-xs text-slate-500">{t("detail.identifiers")}</p>
            )}
            <section className="space-y-2">
              <h3 className="font-heading font-semibold">{t("detail.changes")}</h3>
              {/* P1-08: the applicable «До» and «После» of the event (sanitised by the server); otherwise the changed fields. */}
              {entry.before || entry.after ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3" data-audit-sides="">
                  {([["before", entry.before], ["after", entry.after]] as const).map(([side, values]) => (
                    <div key={side} className="rounded-[8px] border border-border bg-slate-50 p-3" data-audit-side={side}>
                      <p className="font-medium mb-2">{t("detail." + side)}</p>
                      {values && Object.keys(values).length ? (
                        <dl className="space-y-1">
                          {Object.entries(values).map(([field, value]) => (
                            <div key={field} className="text-xs">
                              <dt className="inline text-slate-500">{labels.field(field)}: </dt>
                              <dd className="inline text-slate-700">
                                {typeof value === "boolean"
                                  ? labels.value(String(value))
                                  : typeof value === "number"
                                    ? fmt.number(value)
                                    : labels.value(value)}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      ) : (
                        <p className="text-xs text-slate-500">—</p>
                      )}
                    </div>
                  ))}
                </div>
              ) : entry.changes.length ? (
                <dl className="rounded-[8px] border border-border bg-slate-50 p-3 space-y-2">
                  {entry.changes.map((c, i) => (
                    <div key={i}>
                      <dt className="font-medium">{labels.field(c.field)}</dt>
                      <dd className="text-xs text-slate-600">
                        {t("detail.before")}: {labels.value(c.before)} → {t("detail.after")}: {labels.value(c.after)}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className="text-xs text-slate-500">{t("detail.noChanges")}</p>
              )}
            </section>
          </div>
        ) : null)}
    </Panel>
  );
}
