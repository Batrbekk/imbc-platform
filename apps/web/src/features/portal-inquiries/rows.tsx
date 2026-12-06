import type { PortalInquiryList, PortalInquiryRow } from "@imbc/contracts";
import { Link } from "react-router";
import { useTranslations } from "use-intl";
import { Badge } from "@/portal/ui/badge";
import { SortGlyph } from "@/portal/ui/data-table";
import { EmptyFiltered, EmptyState } from "@/portal/ui/empty-state";
import { linkClass } from "@/portal/ui/field";
import { Icon } from "@/portal/ui/icon";
import { MobileCardEmpty, MobileCardList, MobileRowCard } from "@/portal/ui/mobile-cards";
import { Pagination } from "@/portal/ui/pagination";
import { RowMenu } from "@/portal/ui/row-menu";
import { usePortalFormat } from "@/portal/ui/use-portal-format";
import { columnNames, columns, filtered, type FilterModel } from "./client";

/**
 * A-38 (OP-11, MAK-18; pattern-registry «Запросы»): two user states — «Ожидает ответа» and «Получен ответ». A legacy
 * request closed without a reply has no reply: it reads, filters and counts as «Ожидает ответа» (the server does the same).
 */
export function Status({ row }: { row: PortalInquiryRow }) {
  const t = useTranslations("portalInquiries");
  const replied = row.status === "received_reply";
  return <Badge label={t(replied ? "received_reply" : "open")} tone={replied ? "success" : "warning"} />;
}
export function InquiryRows({
  list,
  f,
  change,
  open,
  mark,
  reset,
  small,
  isOperator,
  isExpert,
}: {
  list: PortalInquiryList;
  f: FilterModel;
  change: (f: FilterModel) => void;
  open: (id: string) => void;
  mark: (r: PortalInquiryRow, read: boolean) => void;
  /** C-32: a phone has no toolbar reset (the filters are a drawer) — there the empty state keeps it. */
  reset: () => void;
  small: boolean;
  isOperator: boolean;
  isExpert: boolean;
}) {
  const t = useTranslations("portalInquiries"),
    u = useTranslations("portal.ui"),
    fmt = usePortalFormat();
  const other = (r: PortalInquiryRow) =>
    isExpert && r.staffDirect
      ? r.staffDirect.operator + " ↔ " + r.staffDirect.manufacturer
      : r.counterparty === "imbc"
        ? t("support")
        : (r.counterpartyName ?? (r.anonymous && r.counterparty === "operator" ? t("anonymous") : t(r.counterparty)));
  const unread = (r: PortalInquiryRow) => (
    <span
      className={"requests-unread-dot" + (r.isRead ? " requests-unread-dot-hidden" : "")}
      title={!r.isRead ? t("unread") : undefined}
      aria-hidden={r.isRead || undefined}
    />
  );
  // MFR-03 (PR:62 senderLabel): the manufacturer sees a hidden operator as a neutral badge.
  const manufacturer = !isOperator && !isExpert;
  const hiddenSender = (r: PortalInquiryRow) =>
    manufacturer && r.anonymous && r.counterparty === "operator" && !r.counterpartyName;
  const recipient = (r: PortalInquiryRow) => (
    <>
      <div className="requests-recipient">
        {r.counterparty === "imbc" ? (
          <Badge label={t("support")} tone="info" />
        ) : hiddenSender(r) ? (
          <Badge label={t("anonymousSender")} />
        ) : r.profile && isOperator && !small ? (
          <Link
            to={"/companies/" + r.profile.id}
            className={"requests-recipient-name " + linkClass}
            data-fa="request-company-profile"
            data-fv={r.profile.id}
          >
            {other(r)}
          </Link>
        ) : (
          <span className="requests-recipient-name" title={other(r)}>
            {other(r)}
          </span>
        )}
      </div>
      {r.counterparty === "imbc" && r.profile && isOperator ? (
        <div className="requests-related">
          <span>{t("relatedCompany")}:</span>
          {small ? (
            r.profile.organizationName
          ) : (
            <Link to={"/companies/" + r.profile.id} data-fa="request-company-profile" data-fv={r.profile.id}>
              {r.profile.organizationName}
            </Link>
          )}
        </div>
      ) : null}
      <span className="requests-direction">{t(r.direction)}</span>
    </>
  );
  // C-53, C-32 (SYS-05): без условий — «Запросов пока нет» без сброса; при условиях — пояснение, а единственный общий
  // «Сбросить» — в тулбаре (`InquiryFilters`, `InlineReset`).
  const empty = filtered(f) ? (
    <EmptyFiltered scope="ra" title={t("none")} subtitle={t("noneHint")} onReset={small ? reset : undefined} />
  ) : (
    <EmptyState icon="envelope-simple" title={t("noneYet")} subtitle={t("noneYetHint")} />
  );
  const pager = (
    <Pagination
      scope="ra"
      page={Math.floor(list.offset / list.limit) + 1}
      pageSize={list.limit}
      total={list.total}
      onPage={(p) => change({ ...f, offset: (p - 1) * list.limit })}
      onPageSize={(limit) => change({ ...f, limit, offset: 0 })}
    />
  );
  const author = (r: PortalInquiryRow) =>
    r.authorName ?? (r.anonymous && r.authorRole === "operator" ? t("anonymous") : t(r.authorRole));
  const menu = (r: PortalInquiryRow) => (
    <RowMenu
      name={r.displayId}
      fa="request-menu"
      fv={r.id}
      items={[
        {
          id: "request-detail",
          label: t("openAction"),
          icon: "chat-circle-text",
          onSelect: () => open(r.id),
        },
        {
          id: "request-read-toggle",
          label: t(r.isRead ? "markUnread" : "read"),
          icon: "envelope-simple",
          onSelect: () => mark(r, !r.isRead),
        },
      ]}
    />
  );
  if (small)
    return (
      <div className="imbc-card overflow-hidden requests-table-card">
        <div className="overflow-x-auto thin-scroll" data-mobile-cards-viewport="">
          <MobileCardList label={t("title")}>
            {list.items.length ? (
              list.items.map((r) => (
                <MobileRowCard
                  key={r.id}
                  requestId={r.id}
                  menu={menu(r)}
                  title={r.subject}
                  identifier={r.displayId}
                  unreadMarker={!r.isRead ? unread(r) : undefined}
                  open={{ onClick: () => open(r.id), fa: "request-detail", fv: r.id }}
                  badges={[
                    <Status key="status" row={r} />,
                    r.anonymous && !manufacturer ? <Badge key="private" label={t("private")} tone="info" /> : null,
                  ]}
                  fields={[
                    { label: t("counterparty"), value: recipient(r) },
                    { label: t("author"), value: author(r) },
                    { label: t("date"), value: fmt.date(r.createdAt) },
                  ]}
                />
              ))
            ) : (
              <MobileCardEmpty>{empty}</MobileCardEmpty>
            )}
          </MobileCardList>
        </div>
        {pager}
      </div>
    );
  return (
    <div className="imbc-card overflow-hidden requests-table-card">
      <div className="overflow-x-auto thin-scroll">
        <table className="requests-table">
          <colgroup>
            {[30, 21, 15, 12, 15, 7].map((x, i) => (
              <col key={i} style={{ width: x + "%" }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              {columns.map((c) => (
                <th
                  key={c}
                  scope="col"
                  aria-sort={f.sort === c ? (f.order === "asc" ? "ascending" : "descending") : "none"}
                >
                  <button
                    type="button"
                    className="sort-header-button"
                    data-sort-active={c === f.sort}
                    data-fa="request-sort"
                    data-fv={c}
                    title={t(columnNames[c])}
                    onClick={() =>
                      change({ ...f, sort: c, order: c === f.sort && f.order === "asc" ? "desc" : "asc", offset: 0 })
                    }
                  >
                    <span>{t(columnNames[c])}</span>
                    <SortGlyph direction={c === f.sort ? f.order : null} />
                  </button>
                </th>
              ))}
              {/* `F.rowActionsHeader`: заголовок «Действия» виден, как в прототипе. */}
              <th scope="col" className="row-actions-cell">
                {u("rowActions.heading")}
              </th>
            </tr>
          </thead>
          <tbody>
            {list.items.map((r) => (
              <tr
                key={r.id}
                tabIndex={0}
                data-request-row={r.id}
                data-unread={!r.isRead}
                data-fa="request-detail"
                data-fv={r.id}
                aria-label={t("openRow", { id: r.displayId })}
                onClick={(e) => {
                  if (!(e.target as Element).closest("button,a,[role='menuitem']")) open(r.id);
                }}
                onKeyDown={(e) => {
                  if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                    e.preventDefault();
                    open(r.id);
                  }
                }}
              >
                <td>
                  <div className="requests-number-line">
                    {unread(r)}
                    <button
                      type="button"
                      className={linkClass}
                      data-fa="request-detail"
                      data-fv={r.id}
                      onClick={() => open(r.id)}
                    >
                      {r.displayId}
                    </button>
                    {r.anonymous && !manufacturer ? <Badge label={t("private")} tone="info" /> : null}
                    {r.attachmentCount > 0 ? (
                      <span
                        className="requests-attachment-mark"
                        title={t("files", { count: r.attachmentCount })}
                        aria-label={t("files", { count: r.attachmentCount })}
                      >
                        <Icon name="paperclip" />
                      </span>
                    ) : null}
                  </div>
                  <p className="requests-subject" title={r.subject}>
                    {r.subject}
                  </p>
                </td>
                <td>{recipient(r)}</td>
                <td>
                  <span className="requests-author">{author(r)}</span>
                </td>
                <td className="tabular-nums whitespace-nowrap">{fmt.date(r.createdAt)}</td>
                <td>
                  <Status row={r} />
                </td>
                <td className="row-actions-cell">{menu(r)}</td>
              </tr>
            ))}
            {list.items.length === 0 ? (
              <tr>
                <td colSpan={6}>{empty}</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {pager}
    </div>
  );
}
