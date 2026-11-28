import { type FormEvent, type InputHTMLAttributes, type ReactNode } from "react";
import { kcSanitize } from "keycloakify/lib/kcSanitize";
import type { KcContext } from "./KcContext";
import type { Copy, Locale } from "./translations";

/*
 * Части экранов входа — функции js/auth.js прототипа (`header`, `field`, `primary`, `footerLink`, `back`, `details`,
 * `strength`) и их React-версии в приложении (apps/web/src/portal/auth/*). Тема — отдельный пакет, поэтому части
 * повторены здесь. Каждый класс — из скопированных стилей src/portal/styles (scripts/identity-theme-styles.test.mjs).
 */

/** Всё, что экрану нужно кроме kcContext: строки, язык, состояние отправки, адреса возврата. */
export type Ui = {
  t: Copy;
  locale: Locale;
  submitting: boolean;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  /** Новый вход через BFF (AUTH-01): /api/auth/login?locale=… */
  freshLoginUrl: string;
  /** Куда ведёт «Вернуться ко входу». */
  backUrl: string;
};

/** Подставляет текст сервера для `${key}` (отображаемые имена атрибутов, требуемых действий, способов входа). */
export const translated = (value: string | undefined, kc: KcContext) =>
  value?.replace(/^\$\{(.+)\}$/, (_, key: string) => kc["x-keycloakify"].messages[key] ?? key) ?? "";

/** Значок Phosphor — `UI.icon` прототипа: `<i class="ph ph-{name}" aria-hidden="true">`. */
export function Icon({ name }: { name: string }) {
  return <i className={`ph ph-${name}`} aria-hidden="true" />;
}

/** Ссылка `back` прототипа: над карточкой, на вход. */
export function AuthBack({ href, ui }: { href: string; ui: Ui }) {
  return (
    <a className="auth-back" href={href}>
      <Icon name="arrow-left" />
      {ui.t.back}
    </a>
  );
}

/**
 * Карточка — обёртка `.auth-single` из `invite`/`reset` прототипа: ссылка назад, `section.imbc-card.auth-card`,
 * значок успеха `div.auth-success-icon` (вариант `reset` после отправки письма) и заголовок `header`.
 */
export function AuthCard(props: {
  title: string;
  hint?: string;
  back?: ReactNode;
  success?: "envelope" | "check";
  children?: ReactNode;
}) {
  return (
    <div className="auth-single">
      {props.back}
      <section className="imbc-card auth-card">
        {props.success && (
          <div className="auth-success-icon">
            {props.success === "envelope" ? <Icon name="envelope-simple-open" /> : <Icon name="check-circle" />}
          </div>
        )}
        <header className="auth-heading">
          <h1>{props.title}</h1>
          {props.hint && <p>{props.hint}</p>}
        </header>
        {props.children}
      </section>
    </div>
  );
}

/**
 * Сообщение сервера (kc.message) внутри карточки: ошибка — `p.auth-error[role=alert]`, остальное — абзац
 * `role="status"`. HTML сервера — только через kcSanitize.
 */
export function ServerMessage({ kc }: { kc: KcContext }) {
  if (!kc.message) return null;
  return kc.message.type === "error" ? (
    <p className="auth-error" role="alert" dangerouslySetInnerHTML={{ __html: kcSanitize(kc.message.summary) }} />
  ) : (
    <p role="status" dangerouslySetInnerHTML={{ __html: kcSanitize(kc.message.summary) }} />
  );
}

/** Ошибка поля — `p.auth-error[role=alert]` прототипа; пустой абзац скрыт стилем `.auth-error:empty`. */
export function FieldError({ kc, id, errorKey }: { kc: KcContext; id: string; errorKey: string }) {
  return (
    <p
      id={id}
      className="auth-error"
      role="alert"
      dangerouslySetInnerHTML={{ __html: kcSanitize(kc.messagesPerField.get(errorKey)) }}
    />
  );
}

/** Подпись поля — `div.auth-field-caption > label` (+ звёздочка обязательного, + ссылка справа). */
export function Caption({ id, label, star, link }: { id: string; label: string; star?: boolean; link?: ReactNode }) {
  return (
    <div className="auth-field-caption">
      <label htmlFor={id}>
        {label}
        {star && (
          <>
            {" "}
            <span aria-hidden="true">*</span>
          </>
        )}
      </label>
      {link}
    </div>
  );
}

/**
 * Поле — `field()` прототипа без пароля. Имя (`name`) — то, что ждёт сервис идентификации; `errorKey` — ключ
 * kc.messagesPerField (по умолчанию то же имя). Остальные атрибуты input передаются как есть.
 */
export function AuthField({
  kc,
  name,
  label,
  errorKey = name,
  star,
  link,
  ...input
}: InputHTMLAttributes<HTMLInputElement> & {
  kc: KcContext;
  name: string;
  label: string;
  errorKey?: string;
  star?: boolean;
  link?: ReactNode;
}) {
  const id = input.id ?? `auth-${name}`;
  return (
    <div className="form-field auth-field">
      <Caption id={id} label={label} star={star} link={link} />
      <input
        className="form-input"
        name={name}
        placeholder={input.type === "email" ? "name@company.kz" : undefined}
        aria-invalid={kc.messagesPerField.existsError(errorKey) ? "true" : undefined}
        aria-describedby={`${id}-error`}
        {...input}
        id={id}
      />
      <FieldError kc={kc} id={`${id}-error`} errorKey={errorKey} />
    </div>
  );
}

/** Кнопка отправки — `primary` прототипа; пока форма уходит, недоступна и подписана «Подождите…». */
export function AuthSubmit({
  ui,
  label,
  icon = "arrow-right",
  name,
  value,
}: {
  ui: Ui;
  label: string;
  icon?: "arrow-right" | "send" | "sign-out";
  name?: string;
  value?: string;
}) {
  return (
    <button
      type="submit"
      className="button button--primary auth-submit"
      disabled={ui.submitting}
      aria-busy={ui.submitting ? "true" : undefined}
      name={name}
      value={value}
    >
      <span>{ui.submitting ? ui.t.submitting : label}</span>
      {icon === "send" ? (
        <Icon name="paper-plane-tilt" />
      ) : icon === "sign-out" ? (
        <Icon name="sign-out" />
      ) : (
        <Icon name="arrow-right" />
      )}
    </button>
  );
}

/** Основное действие-ссылка — `a.button.button--primary.auth-submit` (вариант `reset` после отправки). */
export function PrimaryLink({ href, label }: { href: string; label: string }) {
  return (
    <a className="button button--primary auth-submit" href={href}>
      <span>{label}</span>
      <Icon name="arrow-right" />
    </a>
  );
}

/** Ссылка в конце карточки — `footerLink` прототипа. */
export function AuthLink({ href, label }: { href: string; label: string }) {
  return (
    <a className="auth-link" href={href}>
      {label}
      <Icon name="arrow-right" />
    </a>
  );
}

/** Список «название — значение» — `details` прототипа в записи `.auth-record` (как в `invite`). */
export function AuthRecord({ entries }: { entries: [string, string][] }) {
  return (
    <div className="auth-record">
      <dl className="auth-details">
        {entries.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
