// Профиль компании (OP-03): перенос `F.views.op03` — крошки, шапка, якорная навигация, липкая панель, блок ссылок
// и пять якорных разделов (`profile-about` … `profile-contacts`).
import { can, catalogDownloadContext, PROFILE_STATUSES, type CatalogInternalCompany, type CatalogPublicCompany, type CompanyPage, type Locale,
  type ProfileStatus as ProfileLifecycle } from "@imbc/contracts";
import { type ReactNode, useRef } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { useLocale, useTranslations } from "use-intl";

import {InspectionHistory} from "@/features/sme-tasks/inspection-history";
import { DiligenceCard } from "@/features/portal-diligence/card";
import { CatalogVisibilityNotice } from "@/features/diligence/visibility";
import { useCatalogDownload } from "@/features/catalog-downloads/actions";
import { ProfileRequestProvider } from "@/features/portal-inquiries/profile-request";
import { canSendProfileRequest } from "@/features/portal-inquiries/profile-request-context";
import { useFormat } from "@/i18n/format";
import type { Me } from "@/lib/session";
import { buttonClass } from "@/portal/ui/button";
import { EmptyState } from "@/portal/ui/empty-state";
import { ErrorState } from "@/portal/ui/error-state";
import { linkClass } from "@/portal/ui/field";
import { Icon } from "@/portal/ui/icon";
import { SkeletonCards } from "@/portal/ui/skeleton";
import { Badge } from "@/portal/ui/badge";

import { WorkProvider, WorkQuick, WorkHistory } from "./private-work";
import { CURRENT_REVISIONS_ID, InternalSelectedSections } from "./internal-selected-sections";
import { ProfileAbout } from "./profile-about";
import { ProfileAssessment } from "./profile-assessment";
import { ProfileContacts } from "./profile-contacts";
import { documentItems, internalProfileName, isProfileTab, PROFILE_TABS, OPERATOR_PROFILE_TABS, SME_PROFILE_TABS, DIRECTOR_PROFILE_TABS, profileRights, profileView,
  unpublishedCard } from "./profile-data";
import { DirectorInteractions } from "./director-interactions";
import { ProfileDocuments } from "./profile-documents";
import { ProfileProducts } from "./profile-products";
import { ProfileProduction } from "./profile-production";
import { ProfileBreadcrumbs, ProfileHeader, ProfileHeaderActions, ProfileHeaderFrame, ProfileStickyBar } from "./profile-header";
import { ProfileLinks } from "./profile-links";
import { useProfileSpy } from "./use-profile-spy";

type Props = {
  company?: CompanyPage | CatalogPublicCompany;
  internal?: CatalogInternalCompany;
  session: Me | undefined;
  /** Адрес каталога с фильтрами, с которыми открыли страницу. */
  back: string;
  onCardUnavailable: () => void;
};

/**
 * С публикацией — публичные разделы OP-03, без публикации — внутренняя карточка без вкладок.
 * Администратору отдельно доступны текущие редакции разделов в обоих случаях.
 */
export function ProfilePage({ company, internal, session, back, onCardUnavailable }: Props) {
  const adminSections = internal && session?.user.role === "administrator" && session.user.organizationType === "imbc"
    ? <InternalSelectedSections company={internal} />
    : null;
  if (company)
    return (
      <ProfileFrame key={company.profileId} company={company} internal={internal !== undefined} session={session}
        adminSections={adminSections} back={back} onCardUnavailable={onCardUnavailable} />
    );
  // Ответ Абая 13.11 №26: эксперт и директор IMBC читают неопубликованный профиль целиком, в той же рамке — по текущим
  // редакциям внутреннего чтения (`view: "internal"`). Права решает сервер: оператору и наблюдателю такой профиль — 404.
  const staff = internal && session?.user.organizationType === "imbc" && (session.user.role === "expert" || session.user.role === "director");
  if (internal && staff)
    return <UnpublishedFrame internal={internal} session={session} back={back} onCardUnavailable={onCardUnavailable} />;
  // Delta v1.4 (owner decision 30.11.2026): the administrator reads the internal card with due diligence too.
  return internal ? <InternalProfile company={internal} adminSections={adminSections} back={back} session={session}
    showDiligence={session?.user.role === "expert" || session?.user.role === "director" || session?.user.role === "administrator"} /> : null;
}

function UnpublishedFrame({ internal, session, back, onCardUnavailable }: {
  internal: CatalogInternalCompany; session: Me | undefined; back: string; onCardUnavailable: () => void;
}) {
  const locale = useLocale();
  const focal = session ? can(session.user.role, "focal_point.read") !== null : false;
  const { company, status } = unpublishedCard(internal, locale, focal);
  return <ProfileFrame key={company.profileId} company={company} internal unpublished={status} session={session}
    adminSections={null} back={back} onCardUnavailable={onCardUnavailable} />;
}

function ProfileFrame({
  company,
  internal,
  unpublished,
  adminSections,
  session,
  back,
  onCardUnavailable,
}: Omit<Props, "internal"> & { company: CompanyPage | CatalogPublicCompany; internal: boolean; adminSections: ReactNode;
  unpublished?: ProfileLifecycle }) {
  const t = useTranslations("portal.company");
  const editions = useTranslations("internalProfileSections");
  const rights = profileRights(company, session?.user);
  const view = profileView(company, useLocale() as Locale, rights, unpublished);
  const ownWork = session?.user.role === "operator" && session.user.organizationType === "operator" && session.gates.mfa && session.gates.responsibility && !session.gates.initialNdaRequired && !internal;
  const sme=internal && session?.user.role==="expert" && session.user.organizationType==="imbc";
  const director = internal && session?.user.role === "director" && session.user.organizationType === "imbc";
  const tabs = ownWork ? OPERATOR_PROFILE_TABS : sme ? SME_PROFILE_TABS : director ? DIRECTOR_PROFILE_TABS : PROFILE_TABS;
  const [params] = useSearchParams();
  const tab = params.get("tab");
  const page = useRef<HTMLElement>(null);
  const header = useRef<HTMLElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  // `?tab=` применяется при монтировании рамки в записи истории без сохранённой позиции (неизвестное значение —
  // «Сведения»); повторное монтирование в той же записи возвращает прежнюю позицию (R18).
  const { key: locationKey } = useLocation();
  const spy = useProfileSpy({
    tabs,
    initialTab: isProfileTab(tab) && tabs.includes(tab) ? tab : "about",
    memory: `${locationKey}|${company.profileId}`,
    header,
    bar,
    page,
  });
  // Одно скачивание PDF на страницу: обе кнопки (шапка, панель) делят его; сообщение — у той, что на виду.
  const download = useCatalogDownload(session, "company", company.profileId, true, onCardUnavailable);
  const canRequestData = canSendProfileRequest(session) && !internal;
  // OP-03, решение владельца 06.12.2026 (флоу по прототипу): «Скачать PDF-профиль» — у Наблюдателя и ГД; у Оператора в
  // шапке только «Запросить данные» (`profileHeaderAction` прототипа). Право OPR-13 на сервере не меняется.
  const pdf = session?.user.role !== "operator" && !(internal && (session?.user.role !== "director" || unpublished));
  const actions = (compact: boolean) => (
    <ProfileHeaderActions profileId={company.profileId} download={pdf ? download : null}
      compact={compact} messages={compact === spy.stickyVisible} />
  );
  const frame = (
    <section ref={page} data-screen="OP-03" data-company={company.profileId} className="profile-page">
      <ProfileBreadcrumbs back={back} name={view.name} />
      <ProfileHeader tabs={tabs} view={view} active={spy.active} actions={actions(false)} headerRef={header} onSelect={spy.scrollTo} />
      <ProfileStickyBar tabs={tabs} view={view} active={spy.active} visible={spy.stickyVisible} actions={actions(true)} barRef={bar}
        onSelect={spy.scrollTo} />
      <div className="profile-content">
        {/* У Оператора блока ссылок нет, как в прототипе: заметки, визиты и сотрудничество — в разделе «Работа с
            компанией», запросы — шторкой «Запросить данные» / «Уточнить данные» (OPR-09, OPR-26). */}
        {/* У директора ссылки блока собраны в раздел «Взаимодействия» (`directorProfile` прототипа). */}
        {session?.user.role === "operator" || director ? null : <ProfileLinks company={company} role={session?.user.role} name={view.name}
          unpublished={unpublished} />}
        {adminSections && <header className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="section-title">{editions("publishedTitle")}</h2>
          <a className={linkClass} href={`#${CURRENT_REVISIONS_ID}`}>{editions("currentTitle")}</a>
        </header>}
        {tabs.map((key) => (
          <section key={key} id={`sec-${key}`} className="profile-anchor-section" data-profile-section={key}
            aria-label={t(`tab.${key}`)}>
            {/* IMBC-11, REV-07: видны ли компания операторам — и положительный ответ, не только причина скрытия. */}
            {key === "about" && internal ? <div className="mb-4 empty:hidden"><CatalogVisibilityNotice profileId={company.profileId} /></div> : null}
            {key === "about" ? <ProfileAbout company={company} view={view} cooperation={!unpublished}
              assessment={internal && session && can(session.user.role, "imbc_assessment.read") !== null ? <ProfileAssessment profileId={company.profileId} /> : null}
              work={ownWork ? <WorkQuick go={() => spy.scrollTo("work")} /> : null} /> : null}
            {key === "work" ? <WorkHistory /> : null}
            {key === "history" && sme && session ? <InspectionHistory key={catalogDownloadContext(session.user)} me={session} profileId={company.profileId} active={spy.active===key||tab===key}/> : null}
            {key === "products" ? <ProfileProducts company={company} view={view} rights={rights} /> : null}
            {key === "production" ? <ProfileProduction view={view} profileId={company.profileId} /> : null}
            {key === "docs" ? <ProfileDocuments items={documentItems(company, view.verified)} profileId={company.profileId} session={session} /> : null}
            {key === "interactions" && director ? <DirectorInteractions role="director"
              company={unpublished ? { ...company, worksWithCount: null } : company} /> : null}
            {key === "contacts" ? <ProfileContacts company={company} view={view} rights={rights} canRequestData={canRequestData} /> : null}
          </section>
        ))}
        {adminSections}
      </div>
    </section>
  );
  const body = ownWork && session ? <WorkProvider key={catalogDownloadContext(session.user)+company.profileId} identity={catalogDownloadContext(session.user)} profile={company.profileId} name={view.name} bin={view.bin}>{frame}</WorkProvider> : frame;
  return <ProfileRequestProvider me={internal ? undefined : session} confirmed={!!session && !internal}>{body}</ProfileRequestProvider>;
}

/** Внутренняя карточка без публикации: та же рамка без навигации; состав разделов зависит от роли. */
function InternalProfile({ company, back, showDiligence, session, adminSections }: {
  company: CatalogInternalCompany; back: string; showDiligence: boolean; session: Me | undefined; adminSections: ReactNode;
}) {
  const t = useTranslations("company");
  const portal = useTranslations("portal.company");
  const profile = useTranslations("profile");
  const records = useTranslations("imbcRecords");
  const published = useTranslations("catalogCompany");
  const format = useFormat();
  const locale = useLocale();
  const name = internalProfileName(company, locale) ?? t("title");
  const status = PROFILE_STATUSES.find((value) => value === company.profileStatus);
  const rows: [string, ReactNode][] = [
    [t("bin"), company.bin],
    [profile("status"), status ? profile(`statusValue.${status}`) : "—"],
    [profile("registeredAt"), format.date(company.profileRegisteredAt)],
    [t("verifiedAt"), format.date(company.verifiedAt)],
  ];
  return (
    <section data-screen="OP-03" data-company={company.profileId} className="profile-page">
      <ProfileBreadcrumbs back={back} name={name} />
      <ProfileHeaderFrame
        name={name}
        legalForm={company.legalForm}
        bin={company.bin}
        regions={[]}
        statuses={status ? <Badge label={profile(`statusValue.${status}`)} tone="neutral" /> : null}
      />
      <div className="profile-content">
        <section className="profile-card">
          <header className="profile-card-header">
            <div className="min-w-0">
              <h2>{portal("tab.about")}</h2>
            </div>
          </header>
          <div className="profile-card-body">
            {rows.map(([label, value]) => (
              <div key={label} className="kv-row">
                <span className="kv-label">{label}</span>
                <div className="kv-value">{value}</div>
              </div>
            ))}
            <p className="text-xs text-slate-500 mt-3">{published("noPublishedCard")}</p>
            {showDiligence ? (
              <div className="mt-3">
                <CatalogVisibilityNotice profileId={company.profileId} />
              </div>
            ) : null}
            {session && can(session.user.role, "imbc_records.read", "c_imbc") ? (
              <div className="mt-3">
                <Link className={buttonClass({ small: true })} to={`/imbc/profiles/${company.profileId}/records`}
                  state={{ from: `/companies/${company.profileId}` }}>
                  {records("open")}
                </Link>
              </div>
            ) : null}
          </div>
        </section>
        {adminSections}
        {session?.user.role==="expert" && session.user.organizationType==="imbc" ? <InspectionHistory key={catalogDownloadContext(session.user)} me={session} profileId={company.profileId} active />:null}
        {showDiligence ? <DiligenceCard profileId={company.profileId} companyName={name} bin={company.bin} /> : null}
      </div>
    </section>
  );
}

/** Загрузка: скелет шапки и четыре карточки. */
export function ProfileLoading() {
  return (
    <section className="profile-page">
      <header className="profile-header">
        <div className="profile-header-main">
          <div className="profile-header-context" role="status" aria-busy="true">
            <span className="skeleton skeleton-line" />
            <span className="skeleton skeleton-line" />
          </div>
        </div>
      </header>
      <div className="profile-content">
        <SkeletonCards cards={4} />
      </div>
    </section>
  );
}

/** Не найдено (404, 400, нет прав): перенос ветки `F.views.op03` для Оператора. */
export function ProfileNotFound() {
  const t = useTranslations("portal.company");
  const old = useTranslations("company");
  return (
    <section className="imbc-card" data-screen="OP-03">
      <EmptyState icon="buildings"
        title={t("notFound")}
        subtitle={old("notFound")}
        action={
          <Link className={buttonClass({ primary: true })} to="/catalog">
            <Icon name="arrow-left" />
            <span>{t("backToCatalogue")}</span>
          </Link>
        }
      />
    </section>
  );
}

/** Сбой чтения или сеанса: сообщение и «Повторить». */
export function ProfileError({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations("company");
  return (
    <section className="profile-page">
      <ErrorState title={t("loadError")} onRetry={onRetry} />
    </section>
  );
}
