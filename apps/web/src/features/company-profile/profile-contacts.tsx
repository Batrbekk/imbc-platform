// «Контакты» (`profileContacts`, `profileContactCard`): основной контакт первым, шесть видны, остальные по кнопке
// (OPR-09, GEN-08, GEN-13). Основной контакт — только при праве `focal_point.read` и ключе `focalPoint` в ответе.
import type { CatalogPublicCompany, CompanyPage, Locale } from "@imbc/contracts";
import { useId, useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { useFormat } from "@/i18n/format";
import { Button } from "@/portal/ui/button";
import { useCopyValue } from "@/portal/ui/copy-value";
import { EmptyState } from "@/portal/ui/empty-state";
import { Icon } from "@/portal/ui/icon";

import { ContactLink, ProfileCard } from "./profile-card";
import { ClarifySection } from "./profile-header";
import { contactHref, joinParts, type ProfileRights, type ProfileView, personInitials, refLabel } from "./profile-data";
import { Missing } from "@/features/catalogue/catalogue-cells";

type Contact = { key: string; name: string; role: string | null; email: string | null; phone: string | null; primary: boolean };

const VISIBLE = 6;

function ContactCard({ contact }: { contact: Contact }) {
  const t = useTranslations("portal.company");
  const copy = useCopyValue();
  const mail = contactHref(contact.email, "email");
  return (
    <article className={`profile-card profile-contact-card${contact.primary ? " profile-contact-primary" : ""}`}>
      {contact.primary ? <span className="profile-contact-primary-badge">{t("focal")}</span> : null}
      <div className="profile-contact-heading">
        <span className="profile-contact-avatar" aria-hidden="true">
          {personInitials(contact.name)}
        </span>
        <div className="min-w-0">
          <h3>{contact.name || <Missing />}</h3>
          <p>{contact.role || <Missing />}</p>
        </div>
      </div>
      <div className="profile-contact-details">
        <span>
          <Icon name="envelope-simple" />
          {contact.email ? <ContactLink value={contact.email} kind="email" /> : <Missing />}
        </span>
        <span className="tabular-nums">
          <Icon name="phone" />
          {contact.phone ?? <Missing />}
        </span>
      </div>
      {contact.email || contact.phone ? (
        <div className="profile-contact-actions">
          {mail ? (
            <a href={mail} className="profile-contact-action">
              <Icon name="envelope-simple" />
              <span>{t("write")}</span>
            </a>
          ) : null}
          {contact.phone ? (
            // Одна высота и кегль с «Написать» (`profile-contact-action`), как в макете.
            <button type="button" className="profile-contact-action" data-fa="profile-contact-copy" data-fv={contact.phone} onClick={() => void copy(contact.phone!)}>
              <Icon name="copy" />
              <span>{t("copy")}</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

export function ProfileContacts({
  company,
  view,
  rights,
  canRequestData,
}: {
  company: CompanyPage | CatalogPublicCompany;
  view: ProfileView;
  rights: ProfileRights;
  canRequestData: boolean;
}) {
  const t = useTranslations("portal.company");
  const locale = useLocale() as Locale;
  const format = useFormat();
  const [expanded, setExpanded] = useState(false);
  const moreId = useId();

  const focal = rights.focalPoint ? company.focalPoint : null;
  const contacts: Contact[] = [
    ...(focal ? [{ key: "focal", name: focal.fullName, role: focal.position, email: focal.email, phone: focal.phone, primary: true }] : []),
    ...(view.verified?.contacts.contacts ?? []).map((item, index) => ({
      key: `contact-${index}`,
      name: item.fullName ?? "",
      role: joinParts([item.position, refLabel(item.role, locale)]),
      email: item.email,
      phone: item.phone,
      primary: false,
    })),
  ];
  const remaining = Math.max(0, contacts.length - VISIBLE);
  const heading = (
    <div className="profile-section-heading">
      <div className="profile-section-caption">
        <h2>{t("tab.contacts")}</h2>
        <span>{t("contactCount", { count: contacts.length, total: format.number(contacts.length) })}</span>
      </div>
      <ClarifySection profileId={company.profileId} section="contacts" />
    </div>
  );
  if (!contacts.length)
    return (
      <>
        {heading}
        <ProfileCard title={t("card.contacts")}>
          <EmptyState icon="address-book" title={t("contactsEmpty")} subtitle={canRequestData ? t("contactsEmptyHint") : ""} />
        </ProfileCard>
      </>
    );
  return (
    <div className="profile-contacts-section" data-profile-contacts={company.profileId}>
      {heading}
      <div className="profile-contacts-grid">
        {contacts.slice(0, VISIBLE).map((contact) => (
          <ContactCard key={contact.key} contact={contact} />
        ))}
      </div>
      {remaining ? (
        <>
          <div
            id={moreId}
            className="profile-contacts-more"
            data-contacts-extra=""
            aria-hidden={!expanded}
            {...(expanded ? {} : { hidden: true, inert: true })}
            style={{ height: expanded ? "auto" : "0px", opacity: expanded ? 1 : 0 }}
          >
            <div className="profile-contacts-grid">
              {contacts.slice(VISIBLE).map((contact) => (
                <ContactCard key={contact.key} contact={contact} />
              ))}
            </div>
          </div>
          <div className="profile-contacts-toggle-wrap">
            <Button
              icon={expanded ? "caret-up" : "caret-down"}
              label={expanded ? t("collapse") : t("showAllContacts", { count: format.number(remaining) })}
              data-fa="profile-contacts-toggle"
              data-fv={company.profileId}
              aria-expanded={expanded}
              aria-controls={moreId}
              onClick={() => setExpanded(!expanded)}
            />
          </div>
        </>
      ) : null}
    </div>
  );
}
