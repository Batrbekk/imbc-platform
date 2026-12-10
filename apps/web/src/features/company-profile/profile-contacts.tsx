// «Контакты» (`profileContacts`, `profileContactCard`): основной контакт первым, шесть видны, остальные по кнопке
// (OPR-09, GEN-08, GEN-13). Основной контакт — только при праве `focal_point.read` и ключе `focalPoint` в ответе.
import type { CatalogPublicCompany, CompanyPage, Locale } from "@imbc/contracts";
import { useId, useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { useFormat } from "@/i18n/format";
import { Button, GhostButton } from "@/portal/ui/button";
import { useCopyValue } from "@/portal/ui/copy-value";
import { EmptyState } from "@/portal/ui/empty-state";
import { Icon } from "@/portal/ui/icon";

import { ContactLink, ProfileCard } from "./profile-card";
import { ClarifySection } from "./profile-header";
import { contactCards, type ContactCardModel } from "./contact-display";
import { contactHref, type ProfileRights, type ProfileView, personInitials, refLabel } from "./profile-data";
import { Missing } from "@/features/catalogue/catalogue-cells";

const VISIBLE = 6;

function ContactCard({ contact, operator }: { contact: ContactCardModel; operator: boolean }) {
  const t = useTranslations("portal.company");
  const copy = useCopyValue();
  const [lead, ...others] = contact.people;
  const email = contact.emails[0] ?? null;
  const mail = contactHref(email, "email");
  return (
    <article
      className={`profile-card profile-contact-card${contact.primary ? " profile-contact-primary" : ""}`}
      data-contact-merged={contact.merged ? "" : undefined}
    >
      <div className="profile-contact-heading">
        <span className="profile-contact-avatar" aria-hidden="true">
          {personInitials(lead?.name ?? null)}
        </span>
        <div className="min-w-0">
          <h3>{lead?.name || <Missing />}</h3>
          <p>{lead?.role || <Missing />}</p>
          {others.map((person, index) => (
            <div key={index} className="profile-contact-person">
              <h3>{person.name}</h3>
              <p>{person.role || <Missing />}</p>
            </div>
          ))}
        </div>
        {contact.primary ? <span className="profile-contact-primary-badge">{t("focal")}</span> : null}
      </div>
      <div className="profile-contact-details">
        {(contact.emails.length ? contact.emails : [null]).map((value, index) => (
          <span key={`e${index}`}>
            <Icon name="envelope-simple" />
            {/* Одна иконка конверта на строку: у ссылки своей нет (P1-№7). */}
            {value ? <ContactLink value={value} kind="email" bare /> : <Missing />}
          </span>
        ))}
        {(contact.phones.length ? contact.phones : [null]).map((value, index) => (
          <span key={`p${index}`} className="tabular-nums">
            <Icon name="phone" />
            {value ?? <Missing />}
            {value && contact.phones.length > 1 ? operator ? (
              <button type="button" className="profile-contact-action" aria-label={`${t("copyPhoneNumber")}: ${value}`}
                data-fa="profile-contact-copy" data-fv={value} onClick={()=>void copy(value)}>
                <Icon name="copy"/><span>{t("copyPhoneNumber")}</span>
              </button>
            ) : (
              <GhostButton icon="copy" label={`${t("copyPhone")}: ${value}`} data-fa="profile-contact-copy" data-fv={value} onClick={() => void copy(value)} />
            ) : null}
          </span>
        ))}
        {contact.merged && contact.phones.length + contact.emails.length > 0 ? (
          <small className="profile-contact-note">{t("contactPhonesUnlinked")}</small>
        ) : null}
      </div>
      {mail || contact.phones.length ? (
        <div className="profile-contact-actions">
          {mail ? (
            <a href={mail} className="profile-contact-action">
              <Icon name="envelope-simple" />
              <span>{t("write")}</span>
            </a>
          ) : null}
          {contact.phones.length === 1 ? (
            // Одна высота и кегль с «Написать» (`profile-contact-action`), как в макете.
            <button
              type="button"
              className="profile-contact-action"
              data-fa="profile-contact-copy"
              data-fv={contact.phones[0]}
              onClick={() => void copy(contact.phones[0]!)}
            >
              <Icon name="copy" />
              <span>{t(operator ? "copyPhoneNumber" : "copy")}</span>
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
  canRequestData, operator=false,
}: {
  company: CompanyPage | CatalogPublicCompany;
  view: ProfileView;
  rights: ProfileRights;
  canRequestData: boolean; operator?:boolean;
}) {
  const t = useTranslations("portal.company");
  const locale = useLocale() as Locale;
  const format = useFormat();
  const [expanded, setExpanded] = useState(false);
  const moreId = useId();

  const focal = rights.focalPoint ? company.focalPoint : null;
  // Only translate the built-in dictionary labels. Preserve an administrator's custom label and the person's position.
  const roleText = (role: NonNullable<ProfileView["verified"]>["contacts"]["contacts"][number]["role"]) => {
    const label=refLabel(role,locale);
    const standard={technical:["Техническая","Техникалық","Technical"],commercial:["Коммерческая","Коммерциялық","Commercial"],management:["Управленческая","Басқарушылық","Management"]};
    const code=role?.code;
    return operator && (code==="technical"||code==="commercial"||code==="management") && label && standard[code].includes(label)
      ? t(`contactAreas.${code}`) : label;
  };
  const contacts: ContactCardModel[] = [
    ...(focal
      ? [{
          key: "focal",
          people: [{ name: focal.fullName, role: focal.position }],
          emails: focal.email ? [focal.email] : [],
          phones: focal.phone ? [focal.phone] : [],
          primary: true,
          merged: false,
        }]
      : []),
    ...contactCards(
      (view.verified?.contacts.contacts ?? []).map((item) => ({ ...item, role: roleText(item.role) })),
    ),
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
          <ContactCard key={contact.key} contact={contact} operator={operator} />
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
                <ContactCard key={contact.key} contact={contact} operator={operator} />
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
