import type { LegalFormCode } from "@imbc/contracts";
import type { ReactNode, RefObject } from "react";
import { Link } from "react-router";
import { useTranslations } from "use-intl";

import { CatalogDownloadControl, type CatalogDownload } from "@/features/catalog-downloads/actions";
import { FreshnessStatusBadge } from "@/features/catalogue/freshness-badge";
import { LegalFormBadge } from "@/features/catalogue/legal-form";
import type { RequestSection } from "@/features/portal-inquiries/request-sections";
import { useProfileRequest } from "@/features/portal-inquiries/profile-request-context";
import { Badge } from "@/portal/ui/badge";
import { CopyValue } from "@/portal/ui/copy-value";
import { linkClass } from "@/portal/ui/field";
import { Icon } from "@/portal/ui/icon";
import { CompanyLogo } from "@/portal/ui/logo";

import type { ProfileStatus, ProfileTab, ProfileView } from "./profile-data";
import { ProfileNav } from "./profile-nav";

/** Крошки `nav.profile-breadcrumbs`. Первая — `Link`, а не кнопка прототипа: возврат к каталогу идёт по адресу с фильтрами. */
export function ProfileBreadcrumbs({ back, name }: { back: string; name: string }) {
  const t = useTranslations("portal.company");
  return (
    <nav className="profile-breadcrumbs" aria-label={t("breadcrumbs")}>
      <Link className={`${linkClass} whitespace-nowrap`} to={back}>
        {t("root")}
      </Link>
      <span aria-hidden="true">/</span>
      <span className="truncate">{name}</span>
    </nav>
  );
}

/** Плашка шапки: подпись и тон по виду статуса (`profileStatusBadges`). */
function StatusBadge({ status }: { status: ProfileStatus }) {
  const t = useTranslations("portal.company");
  const catalogue = useTranslations("portal.catalogue");
  const company = useTranslations("company");
  const profile = useTranslations("profile");
  switch (status.kind) {
    case "profile":
      return <Badge label={profile(`statusValue.${status.status}`)} tone={status.status === "returned" ? "warning" : "neutral"} />;
    case "verified":
      return <Badge label={t("verifiedImbc")} tone="success" />;
    case "tier":
      return <Badge label={catalogue(`tier.${status.tier}`)} tone="info" />;
    case "eondiris":
      return <Badge label={t("eondirisData")} tone="info" />;
    case "fresh":
      return <FreshnessStatusBadge status={status.status} />;
    case "surveyUnconfirmed":
      return <Badge label={t(status.never ? "surveyNever" : "surveyUnconfirmed")} tone="neutral" />;
    case "pending":
      return <Badge label={company("pending")} tone="warning" />;
  }
}

/** Общая часть шапки: аватар, название, БИН с копированием, регионы и плашки; `children` — действия и навигация. */
export function ProfileHeaderFrame({
  name,
  legalForm,
  bin,
  regions,
  statuses,
  avatar,
  actions,
  nav,
  headerRef,
}: {
  name: string;
  /** Delta v1.4: короткая форма собственности; название в `name` — уже без неё. */
  legalForm?: LegalFormCode | null;
  bin: string;
  regions: string[];
  statuses: ReactNode;
  avatar?: ReactNode;
  actions?: ReactNode;
  nav?: ReactNode;
  headerRef?: RefObject<HTMLElement | null>;
}) {
  const t = useTranslations("portal.company");
  const catalogue = useTranslations("portal.catalogue");
  return (
    <header className="profile-header" data-profile-main-header ref={headerRef}>
      <div className="profile-header-main">
        <div className="profile-header-context">
          <div className="profile-identity">
            <span className="profile-avatar">
              {avatar ?? <CompanyLogo name={name} large />}
            </span>
            <div className="min-w-0 flex-1">
              <h1 className="profile-title" title={name}>
                {name}
              </h1>
              <div className="profile-meta">
                <LegalFormBadge code={legalForm} />
                <span className="inline-flex items-center gap-1">
                  {t("kv.bin")} <CopyValue value={bin} copyLabel={catalogue("copyBin")} />
                </span>
                {regions.length ? <span>{regions.join(", ")}</span> : null}
                <div className="profile-statuses">{statuses}</div>
              </div>
              {/* MAN-06, MAN-09: no source returned a legal name, so the BIN stands in for it. The note sits on its
                  own line under the meta row: inside `.profile-meta` (nowrap, overflow-x hidden scroll) it pushed the
                  status and Tier badges out of view. */}
              {name === bin ? (
                <p className="profile-name-unconfirmed" data-name-unconfirmed="">
                  {catalogue("nameUnconfirmed")}
                </p>
              ) : null}
            </div>
          </div>
        </div>
        {actions}
      </div>
      {nav}
    </header>
  );
}

export function ProfileStatuses({ statuses }: { statuses: ProfileStatus[] }) {
  return statuses.map((status) => <StatusBadge key={status.kind} status={status} />);
}

/**
 * `profileHeaderAction`. Оператор с `operator_request.send` — «Запросить данные»: шторка запроса поверх профиля с
 * предвыбранным разделом «Основные сведения» (`profileRequest(company, 'Общие сведения')`); оператору и наблюдателю
 * публичной карточки — PDF (OPR-13; у Оператора прототипа PDF нет, решение плана — оба). Сотруднику IMBC ни того,
 * ни другого. Права решает сервер, интерфейс только прячет (GEN-08). Скачивание одно на страницу (`download`):
 * кнопки шапки и панели его делят, а сообщение о ходе и сбое показывает та из них, что на виду (`messages`).
 */
export function ProfileHeaderActions({
  profileId,
  download,
  compact = false,
  messages,
}: {
  profileId: string;
  /** `null` — внутренняя карточка: PDF не предлагается. */
  download: CatalogDownload | null;
  compact?: boolean;
  messages: boolean;
}) {
  const t = useTranslations("portal.company");
  const request = useProfileRequest();
  if (!request && !download) return null;
  return (
    <div className="flex items-start gap-2 shrink-0">
      {request ? (
        <button
          type="button"
          className={compact ? "profile-primary profile-sticky-request" : "profile-primary"}
          data-fa="profile-request"
          data-fv={profileId}
          onClick={() => request(profileId)}
        >
          <Icon name="paper-plane-tilt" />
          {t("requestData")}
        </button>
      ) : null}
      {download ? (
        <CatalogDownloadControl
          download={download}
          target={profileId}
          appearance={compact ? "profileCompact" : "profile"}
          messages={messages}
        />
      ) : null}
    </div>
  );
}

/**
 * `clarifySection`: «Уточнить данные» в шапке карточки раздела — шторка запроса с этим разделом. Только на компьютере
 * (`data-mobile-desktop-only`, как `profile-request` в `desktopActions` прототипа).
 */
export function ClarifySection({ profileId, section }: { profileId: string; section: RequestSection }) {
  const t = useTranslations("portal.company");
  const request = useProfileRequest();
  if (!request) return null;
  return (
    <button
      type="button"
      className="profile-section-clarify"
      data-profile-clarify=""
      data-fa="profile-request"
      data-fv={`${profileId}|${section}`}
      data-mobile-desktop-only=""
      onClick={() => request(profileId, section)}
    >
      <Icon name="chat-circle-text" />
      {t("clarify")}
    </button>
  );
}

/** Шапка профиля: `header.profile-header` с действиями и основной навигацией. */
export function ProfileHeader({
  view,
  active,
  tabs,
  actions,
  avatar,
  headerRef,
  onSelect,
}: {
  view: ProfileView;
  active: ProfileTab;
  tabs?: readonly ProfileTab[];
  actions: ReactNode;
  avatar?: ReactNode;
  headerRef: RefObject<HTMLElement | null>;
  onSelect(tab: ProfileTab): void;
}) {
  return (
    <ProfileHeaderFrame
      name={view.name}
      avatar={avatar}
      legalForm={view.legalForm}
      bin={view.bin}
      regions={view.regions}
      statuses={<ProfileStatuses statuses={view.statuses} />}
      actions={actions}
      nav={<ProfileNav tabs={tabs} active={active} counts={view.counts} onSelect={onSelect} />}
      headerRef={headerRef}
    />
  );
}

/**
 * `profileStickyBar`: панель появляется, когда шапка ушла под шапку оболочки. Пока скрыта — `inert` и
 * `aria-hidden`: фокус в неё не попадает, чтение с экрана её пропускает.
 */
export function ProfileStickyBar({
  view,
  active,
  tabs,
  visible,
  actions,
  barRef,
  onSelect,
}: {
  view: ProfileView;
  active: ProfileTab;
  tabs?: readonly ProfileTab[];
  visible: boolean;
  actions: ReactNode;
  barRef: RefObject<HTMLDivElement | null>;
  onSelect(tab: ProfileTab): void;
}) {
  return (
    <div className="profile-sticky-bar" data-profile-sticky-bar data-visible={String(visible)} aria-hidden={!visible} inert={!visible} ref={barRef}>
      <div className="profile-sticky-inner">
        <div className="profile-sticky-identity">
          <span className="profile-sticky-avatar">
            <CompanyLogo name={view.name} />
          </span>
          <span className="profile-sticky-name" title={view.name}>
            {view.name}
          </span>
        </div>
        <ProfileNav tabs={tabs} active={active} counts={view.counts} compact onSelect={onSelect} />
        {actions}
      </div>
    </div>
  );
}
