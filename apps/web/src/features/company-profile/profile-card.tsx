import { useTranslations } from "use-intl";
import type { ReactNode } from "react";

import { Missing } from "@/features/catalogue/catalogue-cells";
import { Icon } from "@/portal/ui/icon";

import { contactHref } from "./profile-data";

/** `profileCard`: карточка раздела с заголовком, необязательным описанием и действием в шапке. */
export function ProfileCard({
  title,
  heading: Heading = "h2",
  sectionKind,
  workKind,
  action,
  description,
  children,
}: {
  title: string;
  heading?: "h2" | "h3";
  sectionKind?: string;
  workKind?: string;
  action?: ReactNode;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="profile-card" data-work-section={workKind} data-section-kind={sectionKind}>
      <header className="profile-card-header">
        <div className="min-w-0">
          <Heading>{title}</Heading>
          {description ? (
            <p className="profile-work-description" title={description}>
              {description}
            </p>
          ) : null}
        </div>
        {action}
      </header>
      <div className="profile-card-body">{children}</div>
    </section>
  );
}

/** `profileKv`: строка «подпись — значение»; пустое значение — прочерк. */
export function Kv({ label, children }: { label: string; children?: ReactNode }) {
  const empty = children === null || children === undefined || children === false || children === "";
  return (
    <div className="kv-row">
      <span className="kv-label">{label}</span>
      <div className="kv-value">{empty ? <Missing /> : children}</div>
    </div>
  );
}

/** Подпись под значением строки (`span.block.text-xs.text-slate-500.mt-0.5`). */
export function KvNote({ children }: { children: ReactNode }) {
  return <span className="block text-xs text-slate-500 mt-0.5">{children}</span>;
}

/** `profileContactLink`: безопасная ссылка или значение с пометкой «Контакт недоступен». */
export function ContactLink({ value, kind, bare = false }: { value: string; kind: "email" | "website"; bare?: boolean }) {
  const t=useTranslations("portal.company");
  const href = contactHref(value, kind);
  return href ? (
    <a
      className="profile-value-link"
      href={href}
      {...(kind === "website" ? { target: "_blank", rel: "noopener noreferrer" } : {})}
    >
      {value}
      {/* `bare`: иконка уже стоит перед строкой (карточка контакта, P1-№7) — второй не нужно. */}
      {bare ? null : <Icon name={kind === "email" ? "envelope-simple" : "arrow-up-right"} />}
    </a>
  ) : (
    <span className="profile-contact-unavailable">
      {value}
      {kind === "website" && <span className="block">{t("contactUnavailable")}</span>}
    </span>
  );
}
