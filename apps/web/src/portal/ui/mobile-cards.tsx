import { type ReactNode } from "react";
import { Link } from "react-router";
import { useTranslations } from "use-intl";

import { Icon } from "./icon";

/** Список карточек вместо таблицы на телефоне (`ul.mobile-card-list` из `mount`, js/mobile-cards.js; NFR-14). */
export function MobileCardList({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <ul className="mobile-card-list" role="list" aria-label={label}>
      {children}
    </ul>
  );
}

export type MobileCardOpen =
  | { to: string; state?: unknown; fa: string; fv: string }
  | { onClick: () => void; fa: string; fv: string };

export type MobileRowCardProps = {
  title: string;
  identifier?: string;
  unreadMarker?: ReactNode;
  requestId?: string;
  avatar?: ReactNode;
  open?: MobileCardOpen;
  /** Не больше двух плашек выводится (`appendBadges`). */
  badges?: ReactNode[];
  menu?: ReactNode;
  fields: { label: string; value: ReactNode }[];
};

const isEmpty = (value: ReactNode) =>
  value === null || value === undefined || typeof value === "boolean" || (typeof value === "string" && !value.trim());

/** `renderCard` (js/mobile-cards.js): карточка строки списка. Пустое значение поля не выводится (`field`). */
export function MobileRowCard({ title, identifier, unreadMarker, requestId, avatar, open, badges = [], menu, fields }: MobileRowCardProps) {
  const text = (
    <span className="mobile-card-title">
      {unreadMarker}
      {identifier ? <span className="mobile-card-identifier">{identifier}</span> : null}
      <span>{title || "—"}</span>
    </span>
  );
  const inner = (
    <>
      {avatar}
      {text}
      {open ? <Icon name="caret-right" /> : null}
    </>
  );
  const key = open ? `${open.fa}:${open.fv}` : undefined;
  const heading = !open ? (
    <span className="mobile-card-identity">{inner}</span>
  ) : "to" in open ? (
    <Link className="mobile-card-open" to={open.to} state={open.state} data-fa={open.fa} data-fv={open.fv} data-card-key={key}>
      {inner}
    </Link>
  ) : (
    <button type="button" className="mobile-card-open" onClick={open.onClick} data-fa={open.fa} data-fv={open.fv} data-card-key={key}>
      {inner}
    </button>
  );
  const shownBadges = badges.filter(Boolean).slice(0, 2);
  const shownFields = fields.filter((field) => field.label && !isEmpty(field.value));
  return (
    <li className="mobile-row-card card" data-request-row={requestId}>
      <header className="mobile-card-header">
        <h3 className="mobile-card-heading">{heading}</h3>
        {shownBadges.length || menu ? (
          <div className="mobile-card-statuses">
            {shownBadges}
            {menu}
          </div>
        ) : null}
      </header>
      {shownFields.length ? (
        <dl className="mobile-card-fields">
          {shownFields.map((field, index) => (
            <div key={index} className="mobile-card-field">
              <dt className="mobile-card-label">{field.label}</dt>
              <dd className="mobile-card-value">
                <div className="mobile-card-value-content">{field.value}</div>
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </li>
  );
}

/** `skeletonCard`: заготовки карточек на время загрузки. */
export function MobileCardSkeleton({ cards = 3 }: { cards?: number }) {
  const t = useTranslations("portal.ui");
  return (
    <div role="status" aria-label={t("loading")} aria-busy="true">
      <MobileCardList>
        {Array.from({ length: cards }, (_, card) => (
          <li key={card} className="mobile-row-card card" aria-hidden="true">
            <span className="skeleton skeleton-line" />
            <span className="skeleton skeleton-line" />
            <span className="skeleton skeleton-line" />
          </li>
        ))}
      </MobileCardList>
    </div>
  );
}

/** `emptyCard`: содержимое пустой ячейки таблицы в виде карточки. */
export function MobileCardEmpty({ children }: { children: ReactNode }) {
  return <li className="mobile-row-card card">{children}</li>;
}
