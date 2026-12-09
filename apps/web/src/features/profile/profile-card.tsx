/**
 * Карточка раздела, плашка и примечание профиля — разметка прототипа (`js/manufacturer-profile.js`):
 * `card(title, body, action, description)` PP:351, `alert(title, message, warning)` PP:348, `note(message)` PP:347.
 * Одни и те же для просмотра, правки и проверки анкеты: свои карточки в разделах не рисуются.
 */
import { useId, type ReactNode } from "react";

import { Icon } from "@/portal/ui/icon";

export function ProfileCard({
  title,
  description,
  titleAside,
  action,
  children,
  id,
  flagged = false,
  headingLevel = 3,
  as: Container = "section",
}: {
  title: ReactNode;
  description?: ReactNode;
  titleAside?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  id?: string;
  /**
   * MAN-44, REV-06…08: решение SME «на доработку» по содержимому карточки. Как `feedbackWrap` прототипа:
   * обёртка `.mfr-flagged` даёт карточке янтарную рамку, комментарий — внутри карточки (`review-note`).
   */
  flagged?: boolean;
  headingLevel?: 2 | 3 | 4;
  as?: "section" | "div";
}) {
  const heading = useId();
  const Heading = ({2: "h2", 3: "h3", 4: "h4"} as const)[headingLevel];
  const card = (
    <Container id={id} className="profile-card mfr-card" aria-labelledby={Container === "section" && title ? heading : undefined}>
      {(title || action || description) && <header className="profile-card-header">
        <div>
          {titleAside ? <div className="profile-card-title-line"><Heading id={heading}>{title}</Heading>{titleAside}</div> : <Heading id={heading}>{title}</Heading>}
          {description ? <p className="section-subtitle">{description}</p> : null}
        </div>
        {action}
      </header>}
      <div className="profile-card-body">{children}</div>
    </Container>
  );
  return flagged ? (
    <div className="mfr-flagged" data-feedback="">
      {card}
    </div>
  ) : (
    card
  );
}

/** `alert(title, message, warning)` (PP:348): информационная или жёлтая плашка раздела. */
export function ProfileNotice({
  title,
  text,
  warning = false,
  role,
  children,
}: {
  title: ReactNode;
  text?: ReactNode;
  warning?: boolean;
  role?: "status" | "alert";
  children?: ReactNode;
}) {
  return (
    <div className={warning ? "mfr-notice mfr-notice-warning" : "mfr-notice"} role={role}>
      <Icon name={warning ? "warning" : "info"} />
      <div>
        <p>{title}</p>
        {text ? <p className="section-subtitle">{text}</p> : null}
        {children}
      </div>
    </div>
  );
}

/** `note(message)` (PP:347). */
export function Note({ children }: { children: ReactNode }) {
  return <p className="section-subtitle">{children}</p>;
}
