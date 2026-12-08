// Предпросмотр «Как видят Операторы» (P:187 previewWorkspace): плашка режима и та же карточка компании OP-03,
// что видит оператор, — шапка с плашками, якорная навигация, «Сведения», «Продукция», «Производство», «Документы»,
// «Контакты». Данные — опубликованная редакция разделов из `/v1/profiles/own/portal/preview` (как видят операторы)
// и признаки кабинета (`/v1/profiles/own/portal`): Tier, обследование, дата проверки, актуальность.
import type { CatalogPublicCompany, Locale } from "@imbc/contracts";
import { type ReactNode, useRef } from "react";
import { Link, useLocation } from "react-router";
import { useLocale, useTranslations } from "use-intl";

import { ProfileAbout } from "@/features/company-profile/profile-about";
import { ProfileContacts } from "@/features/company-profile/profile-contacts";
import { documentItems, NO_RIGHTS, PROFILE_TABS, profileView, fileUrl, type ProfileView } from "@/features/company-profile/profile-data";
import { ProfileDocuments } from "@/features/company-profile/profile-documents";
import { ProfileHeader, ProfileStickyBar } from "@/features/company-profile/profile-header";
import { ProfileProduction } from "@/features/company-profile/profile-production";
import { ProfileProducts } from "@/features/company-profile/profile-products";
import { useProfileSpy } from "@/features/company-profile/use-profile-spy";
import { buttonClass } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";

export function OperatorCardPreview({ company, hidden, banner, cooperation, lifecycle, embedded, published }: {
  company: CatalogPublicCompany;
  hidden: boolean;
  embedded: boolean;
  published: boolean;
  lifecycle?: ProfileView["unpublished"];
  banner: ReactNode;
  /** Счётчик «Работают крупные операторы» пришёл с сервера (решение владельца 30.11.2026: показывать). */
  cooperation: boolean;
}) {
  const t = useTranslations("portal.company"),
    docs = useTranslations("profileDocuments");
  const rights = { ...NO_RIGHTS, focalPoint: Boolean(company.focalPoint) };
  const view = profileView(company, useLocale() as Locale, rights, lifecycle);
  const logo = company.verifiedSections?.main_information.logo;
  const brand = useTranslations("manufacturerProfileWorkspace");
  const page = useRef<HTMLElement>(null);
  const header = useRef<HTMLElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const { key } = useLocation();
  const spy = useProfileSpy({ tabs: PROFILE_TABS, initialTab: "about", memory: `${key}|preview|${company.profileId}`, header, bar, page });
  return (
    <section className="space-y-4" data-screen={embedded ? undefined : "MFR-PREVIEW"} data-preview-profile={company.profileId} data-published={published}
      data-hidden-from-operators={hidden || undefined}>
      {banner}
      <section ref={page} data-screen="OP-03" data-company={company.profileId} className="profile-page">
        <ProfileHeader avatar={logo && fileUrl(logo) && ["image/png","image/jpeg"].includes(logo.mediaType ?? "") ? <img className="mfr-logo" src={fileUrl(logo)!} alt={brand("logo")} /> : undefined} tabs={PROFILE_TABS} view={view} active={spy.active} actions={null} headerRef={header} onSelect={spy.scrollTo} />
        <ProfileStickyBar tabs={PROFILE_TABS} view={view} active={spy.active} visible={spy.stickyVisible} actions={null} barRef={bar}
          onSelect={spy.scrollTo} />
        <div className="profile-content">
          {PROFILE_TABS.map((tab) => (
            <section key={tab} id={`sec-${tab}`} className="profile-anchor-section" data-profile-section={tab} aria-label={t(`tab.${tab}`)}>
              {tab === "about" ? <ProfileAbout company={company} view={view} cooperation={cooperation} /> : null}
              {tab === "products" ? <ProfileProducts company={company} view={view} rights={NO_RIGHTS} /> : null}
              {tab === "production" ? <ProfileProduction profileId={company.profileId} view={view} /> : null}
              {tab === "docs" ? (
                <ProfileDocuments
                  profileId={company.profileId}
                  savedPreview={!published}
                  items={documentItems(company, view.verified)}
                  // Предпросмотр не читает реестр от имени Оператора: ZIP здесь не собирается — объясняем почему (B-03).
                  archiveNote={
                    <>
                      {docs("archivePreview")}{" "}
                      {!embedded && <Link to="/profile/documents">
                        {docs("archivePreviewLink")}
                      </Link>}
                    </>
                  }
                />
              ) : null}
              {tab === "contacts" ? <ProfileContacts company={company} view={view} rights={rights} canRequestData={false} /> : null}
            </section>
          ))}
        </div>
      </section>
    </section>
  );
}

/** Плашка режима предпросмотра с «Вернуться к редактированию» (P:187). */
export function PreviewBanner({ text }: { text: string }) {
  const t = useTranslations("manufacturerPortal");
  return (
    <div className="imbc-card p-4 flex flex-wrap items-center justify-between gap-3" data-manufacturer-preview>
      <div className="flex items-center gap-2 min-w-0">
        <Icon name="eye" />
        <span>{text}</span>
      </div>
      <Link className={buttonClass({})} to="/profile">
        <Icon name="arrow-left" />
        {t("previewBack")}
      </Link>
    </div>
  );
}
