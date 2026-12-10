import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { Link } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { PortalInquiryDetail, PortalInquiryRow, PortalInquiryAttachment } from "@imbc/contracts";
import { ApiError } from "@/lib/api";
import { meKey, type Me } from "@/lib/session";
import { useFormat } from "@/i18n/format";
import { REQUEST_REFRESH_MS, useLiveRefresh, useRefreshOrigin } from "@/lib/live-refresh";
import { Badge } from "@/portal/ui/badge";
import { Button, buttonClass } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";
import { Panel } from "@/portal/ui/panel";
import { usePortalFormat } from "@/portal/ui/use-portal-format";
import { type Transport, refused } from "./client";
import { Uploads, ThreadFile } from "./files";
import { Status } from "./rows";
import { useSubmit } from "./submit";

type Props = {
  id: string;
  role: "manufacturer" | "operator" | "expert";
  client: Transport;
  sessionKey: string;
  small: boolean;
  onClose: () => void;
  onSaved: (data: PortalInquiryDetail) => void;
  onRefused: (e: unknown) => void;
  mark: (r: PortalInquiryRow, v: boolean) => Promise<boolean>;
  /** SME-07: the thread is an operator's Due Diligence request (from the expert's list row). */
  diligence?: boolean;
  /** IMBC-18: the IMBC General Director reads the SME thread without replying or marking it. */
  readOnly?: boolean;
};
export function Thread({ id, role, client, sessionKey, small, onClose, onSaved, onRefused, mark, diligence = false, readOnly = false }: Props) {
  const t = useTranslations("portalInquiries"),
    journal = useTranslations("smeJournal"),
    sections = useTranslations("operatorRequests.sections"),
    fmt = useFormat(),
    pf = usePortalFormat();
  const [body, setBody] = useState(""),
    [files, setFiles] = useState<PortalInquiryAttachment[]>([]),
    [uploading, setUploading] = useState(false),
    [invalid, setInvalid] = useState(false),
    [manual, setManual] = useState(false),
    [readError, setReadError] = useState(false),
    [appending, setAppending] = useState(false);
  const marked = useRef(false),
    refresh = useRefreshOrigin();
  // `request-detail.js` open({operatorOrg}): an operator reads their own organisation under their messages;
  // the supervising expert reads the operator of a direct inquiry. Nobody else learns the operator (OPR-28).
  const ownOrganization = useQueryClient().getQueryData<Me>(meKey)?.organizationName ?? null;
  const detail = useQuery({
    queryKey: ["portal-inquiry", sessionKey, id],
    queryFn: ({ signal }) => client.detail(id, signal, refresh.passive.current),
    retry: false,
    staleTime: 0,
  });
  const terminal = refused(detail.error) || (detail.error instanceof ApiError && detail.error.status === 404);
  const record = detail.data && !terminal ? detail.data : null,
    row = record?.thread;
  useLiveRefresh(!terminal, REQUEST_REFRESH_MS, () =>
    refresh.run(() => detail.refetch({ cancelRefetch: false, throwOnError: true })),
  );
  const save = useSubmit(
    client,
    id,
    (d) => {
      setBody("");
      setFiles([]);
      setAppending(false);
      onSaved(d);
    },
    onRefused,
  );
  useEffect(() => {
    if (row && !readOnly && detail.isFetchedAfterMount && !detail.isError && !marked.current) {
      marked.current = true;
      if (!row.isRead) void mark(row, true);
    }
  }, [row, mark, readOnly, detail.isFetchedAfterMount, detail.isError]);
  const allowed = !readOnly && !!record?.canReply && (!small || role === "manufacturer");
  // A-24 (дизайнер, 06.12.2026): in one's own outgoing request that nobody has answered yet there is no «Your reply»
  // form. Adding to the request (the prototype's `comment` on an own thread) is a separate, explicitly titled action;
  // the server still decides by `canReply` and checks the right on the write.
  const ownOnly = !!row && row.direction === "outgoing" && !!record?.messages.length && record.messages.every((m) => m.senderRole === role);
  const staffComment = role === "expert" && row?.direction === "direct";
  const canWrite = allowed && (!ownOnly || appending);
  const formId = (role === "expert" ? "sme" : role) + "-reply-form",
    messageId = role === "expert" ? "sme-reply" : role + "-reply-message";
  const close = () => {
    if (!save.sending && !uploading) onClose();
  };
  const send = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWrite || uploading || save.sending) return;
    if (!body.trim() && !save.uncertain) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    void save.submit({ body: body.trim(), attachmentIds: files.map((f) => f.id) });
  };
  return (
    <Panel
      open
      kind="request-detail"
      title={row?.subject ?? t("thread")}
      icon="chat-circle-text"
      conversationId={id}
      eyebrow={
        row ? (
          <>
            {row.displayId} <Status row={row} />
          </>
        ) : undefined
      }
      dirty={Boolean(body || files.length || uploading || save.sending)}
      onClose={close}
      footer={
        <>
          {row && !readOnly ? (
            <Button
              label={t("markUnread")}
              icon="envelope-simple"
              data-fa="request-detail-unread"
              disabled={manual || uploading || save.sending}
              onClick={async () => {
                setManual(true);
                const marked = await mark(row, false);
                setReadError(!marked);
                if (marked && !body && !files.length) onClose();
                setManual(false);
              }}
            />
          ) : null}
          <div className="request-detail-footer-actions">
            {/* sme.js `thread` contextAction: an open DD request is run from the Due Diligence journal panel. */}
            {role === "expert" && !readOnly && diligence && !small && row?.status === "open" ? (
              <Link to={"/imbc/due-diligence?thread=" + encodeURIComponent(id)} className={buttonClass()} data-fa="sme-dd-request">
                <Icon name="shield-check" />
                <span>{journal("run")}</span>
              </Link>
            ) : null}
            <Button label={t("close")} data-fa="close-panel" />
            {allowed && ownOnly && !appending ? (
              <Button
                label={t("appendAction")}
                icon="plus"
                data-fa="request-detail-append"
                onClick={() => {
                  setAppending(true);
                  setTimeout(() => document.getElementById(messageId)?.focus(), 0);
                }}
              />
            ) : null}
            {canWrite ? (
              <button
                type="submit"
                className="button button--primary"
                id={role + "-reply-submit"}
                form={formId}
                disabled={save.sending || uploading}
              >
                <Icon name="paper-plane-tilt" />
                {t(save.sending ? "sending" : save.uncertain ? "tryAgain" : staffComment ? "addComment" : ownOnly ? "sendAppend" : "sendReply")}
              </button>
            ) : null}
          </div>
        </>
      }
    >
      {!record ? (
        detail.isError ? (
          <p role="alert">
            {t(terminal ? "unavailable" : "loadError")}{" "}
            {!terminal ? <Button label={t("tryAgain")} onClick={() => void detail.refetch()} /> : null}
          </p>
        ) : (
          <p role="status">{t("loading")}</p>
        )
      ) : null}
      {row && record ? (
        <div className="request-detail-content">
          {readError ? (
            <p className="conversation-error" role="alert">
              {t("writeError")}
            </p>
          ) : null}
          {role === "manufacturer" ? (
            <>
              {/* MFR-03 (PR:252): «Контрагент, Дата, Направление»; a hidden operator is a neutral badge. */}
              <dl className="request-detail-meta">
                <div>
                  <dt>{t("counterparty")}</dt>
                  <dd>
                    {row.counterparty === "imbc" ? (
                      <Badge label={t("support")} tone="info" />
                    ) : row.anonymous && row.counterparty === "operator" && !row.counterpartyName ? (
                      <Badge label={t("anonymousSender")} />
                    ) : (
                      <span className="requests-recipient-name">{row.counterpartyName ?? t(row.counterparty)}</span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt>{t("date")}</dt>
                  <dd className="tabular-nums">{pf.date(row.createdAt)}</dd>
                </div>
                <div>
                  <dt>{t("directionLabel")}</dt>
                  <dd>{t(row.direction)}</dd>
                </div>
                {row.sectionKind ? (
                  <div>
                    <dt>{t("section")}</dt>
                    <dd>{sections.has(row.sectionKind) ? sections(row.sectionKind) : t("unknown")}</dd>
                  </div>
                ) : null}
              </dl>
              {row.anonymous && row.counterparty === "operator" ? (
                <div className="request-detail-waiting">
                  <Icon name="shield-check" />
                  <span>{t("anonymousSenderHint")}</span>
                </div>
              ) : null}
            </>
          ) : (
            <dl className="request-detail-meta">
              <div>
                <dt>{t("counterparty")}</dt>
                <dd>
                  {role === "expert" && row.staffDirect
                    ? row.staffDirect.operator + " ↔ " + row.staffDirect.manufacturer
                    : row.counterparty === "imbc"
                      ? t("support")
                      : (row.counterpartyName ??
                        (row.anonymous && row.counterparty === "operator" ? t("anonymous") : t(row.counterparty)))}
                  {row.counterparty === "imbc" && row.profile ? (
                    <span className="block mt-0.5 text-xs font-normal text-slate-500">
                      {t("relatedCompany")}: {row.profile.organizationName}
                    </span>
                  ) : null}
                  {role === "operator" && row.profile ? (
                    <div>
                      <Link
                        to={"/companies/" + row.profile.id}
                        className="profile-value-link inline-flex items-center gap-1 text-xs min-h-6 max-md:min-h-11"
                        data-fa="request-company-profile"
                        target="_blank"
                        rel="noopener noreferrer"
                        title={t("profileNewTab")}
                      >
                        {t("profile")} <Icon name="arrow-up-right" />
                      </Link>
                    </div>
                  ) : null}
                </dd>
              </div>
              <div>
                <dt>{t("directionLabel")}</dt>
                <dd>{t(row.direction)}</dd>
              </div>
              <div>
                <dt>{t(row.sectionKind ? "section" : "date")}</dt>
                <dd>
                  {row.sectionKind
                    ? sections.has(row.sectionKind)
                      ? sections(row.sectionKind)
                      : t("unknown")
                    : pf.date(row.createdAt)}
                </dd>
              </div>
            </dl>
          )}
          <ol className="request-thread">
            {record.messages.map((m) => {
              const hidden = row.anonymous && role === "manufacturer" && m.senderRole === "operator",
                staff = m.senderRole === "expert";
              const org = staff
                ? "IMBC"
                : m.senderRole === "manufacturer"
                  ? row.profile?.organizationName
                  : m.senderRole === "operator"
                    ? role === "operator"
                      ? ownOrganization
                      : role === "expert"
                        ? (row.staffDirect?.operator ?? null)
                        : null
                    : null;
              return (
                <li
                  key={m.id}
                  className={"request-detail-block" + (staff ? " conversation-staff" : "")}
                  data-message-role={staff ? "sme" : m.senderRole}
                >
                  <div className="request-detail-block-header">
                    <div className="request-message-author">
                      <Badge label={t(hidden ? "anonymous" : m.senderRole)} tone={staff ? "info" : "neutral"} />
                      {!hidden && m.authorName ? <strong translate="no">{m.authorName}</strong> : null}
                      {!hidden && org ? (
                        <span className="conversation-org" translate="no">
                          {org}
                        </span>
                      ) : null}
                      {!hidden && row.anonymous && role === "expert" && m.senderRole === "operator" ? (
                        <Badge label={t("privacyStaff")} />
                      ) : null}
                    </div>
                    <time className="tabular-nums" dateTime={m.sentAt}>
                      {fmt.dateTime(m.sentAt)}
                    </time>
                  </div>
                  <p className="request-detail-block-text">{m.body}</p>
                  {m.attachments.length ? (
                    <div className="request-detail-files">
                      {m.attachments.map((f) => (
                        <ThreadFile key={f.id} client={client} id={id} file={f} />
                      ))}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
          {detail.isError ? <p role="status">{t("loadError")}</p> : null}
          {canWrite ? (
            <form id={formId} className="conversation-composer" noValidate onSubmit={send}>
              <label htmlFor={messageId}>{t(staffComment ? "imbcComment" : ownOnly ? "appendLabel" : "reply")}</label>
              <textarea
                id={messageId}
                name="reply"
                rows={2}
                maxLength={4000}
                aria-required="true"
                aria-describedby={messageId + "-error"}
                value={body}
                disabled={save.sending || save.uncertain}
                onChange={(e) => {
                  setBody(e.target.value);
                  setInvalid(false);
                }}
              />
              <p className="conversation-error" id={messageId + "-error"} role="alert" data-message-error="">
                {invalid ? t("invalid") : save.failed ? t("writeError") : ""}
              </p>
              <Uploads
                client={client}
                files={files}
                change={setFiles}
                busy={uploading}
                onBusy={setUploading}
                id={role + "-reply-files"}
                locked={save.sending || save.uncertain}
              />
            </form>
          ) : null}
        </div>
      ) : null}
    </Panel>
  );
}
