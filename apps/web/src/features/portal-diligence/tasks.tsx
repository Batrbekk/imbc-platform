import type { PortalDiligenceTask } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { useTranslations } from "use-intl";
import { PageTitle } from "@/components/app/page-title";
import { useLiveRefresh, useRefreshOrigin, WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
import type { Me } from "@/lib/session";
import { Button, buttonClass } from "@/portal/ui/button";
import { Field, linkClass } from "@/portal/ui/field";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { RowMenu } from "@/portal/ui/row-menu";
import { DataTable, type DataTableColumn } from "@/portal/ui/data-table";
import { EmptyState } from "@/portal/ui/empty-state";
import { Pagination } from "@/portal/ui/pagination";
import { Panel } from "@/portal/ui/panel";
import { Tabs } from "@/portal/ui/tabs";
import { usePortalFormat } from "@/portal/ui/use-portal-format";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { identity, useActor, useClient, useView, type Client } from "./client";
import { Feedback, ThreadLink, VersionSelect } from "./card";
import { ReportPanel } from "./report";
import { useWrite } from "./write";

function Review({
  client,
  task,
  close,
  saved,
}: {
  client: Client;
  task: PortalDiligenceTask;
  close: () => void;
  saved: () => void;
}) {
  const j = useTranslations("smeJournal"),
    t = useTranslations("portalDiligence"),
    [chosen, choose] = useState(""),
    [body, edit] = useState(""),
    [open, setOpen] = useState(false),
    q = useView(client, task.profileId, chosen),
    view = q.isError ? undefined : q.data;
  const write = useWrite((data: unknown, key) => client.complete(task.id, data, key), saved);
  const versions = view?.access === "report" ? view.reports.filter((r) => task.eligibleReportIds.includes(r.id)) : [];
  const eligible =
    !!chosen && view?.access === "report" && view.report?.id === chosen && versions.some((x) => x.id === chosen);
  return (
    <Panel
      open
      profile
      kind="diligence-task"
      title={t("reviewTask")}
      eyebrow={task.companyName}
      icon="file-text"
      onClose={close}
      dirty={!!body || !!chosen}
      footer={
        <>
          <Button label={t("cancel")} data-fa="close-panel" />
          <Button
            primary
            type="submit"
            form="dd-reply"
            label={t("sendReply")}
            disabled={write.saving || !eligible || !body.trim()}
          />
        </>
      }
    >
      <form
        id="dd-reply"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (eligible && body.trim()) void write.submit({ reportId: chosen, body: body.trim() });
        }}
      >
        <div className="flex flex-wrap gap-3">
          <Link className={linkClass} to={"/companies/" + task.profileId}>
            {t("openProfile")}
          </Link>
          <ThreadLink threadId={task.threadId} />
          <Link className={linkClass} to={"/imbc/due-diligence?request=" + task.id}>
            {j("runAdata")}
          </Link>
        </div>
        {!view ? (
          <Feedback retry={q.isError ? () => void q.refetch() : undefined} />
        ) : versions.length ? (
          <>
            <fieldset disabled={write.saving || write.locked}>
              <VersionSelect versions={versions} value={chosen} onChange={choose} />
            </fieldset>
            {eligible ? <Button small label={t("viewReport")} onClick={() => setOpen(true)} /> : null}
          </>
        ) : (
          <p className="adata-note">
            {t("noEligible")}{" "}
            <Link className={linkClass} to={`/imbc/profiles/${task.profileId}/due-diligence`}>
              {t("source")}
            </Link>
          </p>
        )}
        <Field label={t("reply")} id="dd-task-reply">
          <textarea
            className="profile-textarea"
            rows={4}
            maxLength={20000}
            id="dd-task-reply"
            value={body}
            disabled={write.saving || write.locked}
            onChange={(e) => edit(e.target.value)}
          />
        </Field>
        {write.error ? <p role="alert">{t(write.error)}</p> : null}
      </form>
      {open && eligible && view?.report ? (
        <ReportPanel report={view.report} company={task.companyName} close={() => setOpen(false)} />
      ) : null}
    </Panel>
  );
}
function Queue({ me }: { me: Me }) {
  const t = useTranslations("portalDiligence"),
    client = useClient(me),
    navigate = useNavigate(),
    origin = useRefreshOrigin(),
    f = usePortalFormat(),
    small = useSmallScreen(),
    [search, setSearch] = useSearchParams(),
    status = search.get("status") === "completed" ? "completed" : "pending",
    requestedTask = search.get("task") ?? "",
    size = 50,
    offsetText = search.get("offset") ?? "0",
    offset = /^\d{1,7}$/.test(offsetText) ? Math.min(2000000, Math.floor(Number(offsetText) / size) * size) : 0,
    [task, setTask] = useState<PortalDiligenceTask | null>(null);
  const pageKey = status + ":" + offset + ":" + requestedTask;
  const [previousPage, setPreviousPage] = useState(pageKey);
  if (previousPage !== pageKey) {
    setPreviousPage(pageKey);
    setTask(null);
  }
  const q = useQuery({
    queryKey: ["portal-diligence", "tasks", client.owner, client.instance, status, offset, size, requestedTask],
    queryFn: ({ signal }) =>
      client.tasks(status, offset, size, signal, origin.passive.current, requestedTask || undefined),
    gcTime: 0,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  useLiveRefresh(!task && !q.isError, WORKFLOW_REFRESH_MS, () =>
    origin.run(() => q.refetch({ throwOnError: true, cancelRefetch: false })),
  );
  const [handled, setHandled] = useState("");
  if (!small && requestedTask && requestedTask !== handled && q.isSuccess && !q.isError) {
    setHandled(requestedTask);
    const match = q.data.items.find((r) => r.id === requestedTask && r.status === "pending");
    if (match) setTask(match);
  }
  if (q.isSuccess && !q.isError && offset > 0 && offset >= q.data.total) {
    const next = new URLSearchParams(search),
      last = Math.max(0, Math.floor((q.data.total - 1) / size) * size);
    if (last) next.set("offset", String(last));
    else next.delete("offset");
    return <Navigate replace to={{ search: next.toString() }} />;
  }
  const actions = (item: PortalDiligenceTask) => (
    <RowMenu
      name={item.companyName}
      items={[
        {
          id: "dd-thread",
          icon: "envelope",
          label: t("thread"),
          onSelect: () => navigate("/imbc/requests?inquiry=" + encodeURIComponent(item.threadId)),
        },
        {
          id: "dd-profile",
          icon: "buildings",
          label: t("openProfile"),
          onSelect: () => navigate("/companies/" + item.profileId),
        },
      ]}
    />
  );
  const columns: DataTableColumn<PortalDiligenceTask>[] = [
    {
      id: "company",
      header: t("review.company"),
      cell: (item) => (
        <Link className={linkClass} to={"/companies/" + item.profileId}>
          {item.companyName}
        </Link>
      ),
    },
    {
      id: "received",
      header: t("received"),
      cell: (item) => <time dateTime={item.createdAt}>{f.date(item.createdAt)}</time>,
    },
    ...(status === "completed"
      ? [{ id: "finished", header: t("finished"), cell: (item: PortalDiligenceTask) => f.date(item.completedAt) }]
      : []),
    {
      id: "request",
      header: t("requestAction"),
      cell: (item) =>
        item.status === "pending" ? (
          <Button small icon="shield-check" label={t("reviewTask")} onClick={() => setTask(item)} />
        ) : (
          <ThreadLink threadId={item.threadId} />
        ),
    },
  ];
  return (
    <section
      className="space-y-4"
      data-screen="SME-DD-TASKS"
      data-queue-total={q.isSuccess && !q.isError ? q.data.total : undefined}
    >
      <Tabs
        scope={t("queue")}
        current={status}
        items={[
          ["pending", t("pending")],
          ["completed", t("completed")],
        ]}
        onChange={(v) => {
          const next = new URLSearchParams(search);
          next.delete("task");
          next.set("status", v === "completed" ? "completed" : "pending");
          next.delete("offset");
          setSearch(next);
          setTask(null);
        }}
      />
      {q.isError || !q.data ? (
        <Feedback retry={q.isError ? () => void q.refetch() : undefined} />
      ) : !q.data.items.length ? (
        <div className="imbc-card">
          <EmptyState icon="shield-check" title={t("emptyQueue")} />
        </div>
      ) : small ? (
        <ul className="mobile-card-list">
          {q.data.items.map((item) => (
            <li key={item.id} className="card mobile-row-card">
              <header className="mobile-card-header">
                <h2 className="mobile-card-heading">
                  <Link className={linkClass} to={"/companies/" + item.profileId}>
                    {item.companyName}
                  </Link>
                </h2>
                {actions(item)}
              </header>
              <dl className="mobile-card-fields">
                <div className="mobile-card-field">
                  <dt className="mobile-card-label">{t("received")}</dt>
                  <dd className="mobile-card-value">{f.date(item.createdAt)}</dd>
                </div>
                {item.completedAt ? (
                  <div className="mobile-card-field">
                    <dt className="mobile-card-label">{t("finished")}</dt>
                    <dd className="mobile-card-value">{f.date(item.completedAt)}</dd>
                  </div>
                ) : null}
              </dl>
              <ThreadLink threadId={item.threadId} />
            </li>
          ))}
        </ul>
      ) : (
        <DataTable
          rows={q.data.items}
          rowKey={(item) => item.id}
          columns={columns}
          rowActions={actions}
          columnWidths={status === "completed" ? [38, 18, 18, 19, 7] : [46, 21, 26, 7]}
          empty={t("emptyQueue")}
        />
      )}
      {q.isSuccess && !q.isError && (q.data.total > size || offset > 0) && (
        <Pagination
          scope="diligence-tasks"
          page={1 + offset / size}
          pageSize={size}
          total={q.data.total}
          onPage={(page) => {
            const next = new URLSearchParams(search);
            if (page > 1) next.set("offset", String(size * (page - 1)));
            else next.delete("offset");
            setTask(null);
            setSearch(next);
          }}
        />
      )}
      {task && !small && q.isSuccess && !q.isError && q.data.items.some((item) => item.id === task.id) ? (
        <Review
          client={client}
          task={task}
          close={() => setTask(null)}
          saved={() => {
            setTask(null);
            void q.refetch();
          }}
        />
      ) : null}
    </section>
  );
}
export function DiligenceTasks() {
  const t = useTranslations("portalDiligence"),
    me = useActor();
  return (
    <section className="space-y-5">
      <PageTitle title={t("queue")} />
      <PortalPageTitle title={t("queue")} />
      {me === undefined ? (
        <Feedback />
      ) : me?.user.role === "expert" ? (
        <Queue key={identity(me)} me={me} />
      ) : (
        <p role="status">{t("denied")}</p>
      )}
    </section>
  );
}
export function DiligenceQueueLink() {
  const t = useTranslations("portalDiligence");
  return (
    <Link className={buttonClass({ small: true })} to="/imbc/due-diligence/tasks">
      {t("queue")}
    </Link>
  );
}
