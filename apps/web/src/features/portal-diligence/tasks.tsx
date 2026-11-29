import type { PortalDiligenceTask } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { useTranslations } from "use-intl";
import { PageTitle } from "@/components/app/page-title";
import { useLiveRefresh, useRefreshOrigin, WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
import type { Me } from "@/lib/session";
import { Button, buttonClass } from "@/portal/ui/button";
import { Field, linkClass } from "@/portal/ui/field";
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
  const t = useTranslations("portalDiligence"),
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
    origin = useRefreshOrigin(),
    f = usePortalFormat(),
    small = useSmallScreen(),
    [status, select] = useState<"pending" | "completed">("pending"),
    [task, setTask] = useState<PortalDiligenceTask | null>(null);
  const q = useQuery({
    queryKey: ["portal-diligence", "tasks", client.owner, client.instance, status],
    queryFn: ({ signal }) => client.tasks(status, signal, origin.passive.current),
    gcTime: 0,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  useLiveRefresh(!task && !q.isError, WORKFLOW_REFRESH_MS, () =>
    origin.run(() => q.refetch({ throwOnError: true, cancelRefetch: false })),
  );
  const actions = (item: PortalDiligenceTask) => (
    <div className="profile-review-actions">
      <ThreadLink threadId={item.threadId} />
      <Link className={linkClass} to={"/companies/" + item.profileId}>
        {t("openProfile")}
      </Link>
      {item.status === "pending" && !small ? <Button label={t("reviewTask")} onClick={() => setTask(item)} /> : null}
    </div>
  );
  return (
    <>
      <Tabs
        scope={t("queue")}
        current={status}
        items={[
          ["pending", t("pending")],
          ["completed", t("completed")],
        ]}
        onChange={(v) => {
          select(v === "completed" ? "completed" : "pending");
          setTask(null);
        }}
      />
      {q.isError || !q.data ? (
        <Feedback retry={q.isError ? () => void q.refetch() : undefined} />
      ) : !q.data.items.length ? (
        <p className="adata-note">{t("emptyQueue")}</p>
      ) : small ? (
        <ul className="mobile-card-list">
          {q.data.items.map((item) => (
            <li key={item.id} className="card mobile-row-card">
              <header className="mobile-card-header">
                <h2 className="mobile-card-heading">{item.companyName}</h2>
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
              {actions(item)}
            </li>
          ))}
        </ul>
      ) : (
        <div className="overflow-x-auto thin-scroll">
          <table className="data-table" aria-label={t("queue")}>
            <thead>
              <tr>
                <th scope="col">{t("review.company")}</th>
                <th scope="col">{t("received")}</th>
                {status === "completed" ? <th scope="col">{t("finished")}</th> : null}
                <th scope="col">{t("actions")}</th>
              </tr>
            </thead>
            <tbody>
              {q.data.items.map((item) => (
                <tr key={item.id}>
                  <td>{item.companyName}</td>
                  <td>
                    <time dateTime={item.createdAt}>{f.date(item.createdAt)}</time>
                  </td>
                  {status === "completed" ? <td>{f.date(item.completedAt)}</td> : null}
                  <td>{actions(item)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {task && !small && !q.isError ? (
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
    </>
  );
}
export function DiligenceTasks() {
  const t = useTranslations("portalDiligence"),
    me = useActor();
  return (
    <section className="imbc-card space-y-4 p-5">
      <PageTitle title={t("queue")} />
      <h1 className="section-title">{t("queue")}</h1>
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
