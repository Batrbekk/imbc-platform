import { createContext, type FormEvent, type InputHTMLAttributes, type ReactNode, use } from "react";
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

/**
 * Ошибки проверки формы до отправки (wave 2 дизайнера 04.12.2026, Auth): браузерные всплывающие сообщения выключены
 * (`noValidate`), потому что они на языке браузера, а не страницы; свои тексты на языке страницы стоят под полем,
 * как ошибки сервера, и связаны с ним через aria-describedby. Ключ — id поля.
 */
export const ClientErrors = createContext<Record<string, string>>({});

type Checked = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
/** Почта латиницей в формате браузера (`type=email`): та же подсказка, что в приложении (`auth.emailError` прототипа). */
const emailInvalid = (field: Checked) =>
  field instanceof HTMLInputElement && field.type === "email" && (field.validity.typeMismatch || /[^\x21-\x7e]/.test(field.value));

/**
 * Проверка формы перед отправкой — те же правила, что прежде проверял браузер: обязательное поле, формат почты,
 * минимальная длина нового пароля, совпадение подтверждения. Возвращает ошибки по id поля (пусто — можно отправлять).
 */
export function validateForm(form: HTMLFormElement, t: Copy): Record<string, string> {
  const errors: Record<string, string> = {};
  const fields = [...form.elements].filter(
    (element): element is Checked =>
      (element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement) &&
      !!element.id && !element.disabled && !(element instanceof HTMLInputElement && ["hidden", "checkbox", "radio"].includes(element.type)),
  );
  const first = form.elements.namedItem("password-new");
  for (const field of fields) {
    const value = field.value;
    if (field.required && !value.trim()) errors[field.id] = t.required;
    else if (value && emailInvalid(field)) errors[field.id] = t.emailError;
    else if (field instanceof HTMLInputElement && field.minLength > 0 && value.length < field.minLength) errors[field.id] = t.passwordHint;
    else if (field.name === "password-confirm" && first instanceof HTMLInputElement && value !== first.value) errors[field.id] = t.mismatch;
  }
  return errors;
}

/** Подставляет текст сервера для `${key}` (отображаемые имена атрибутов, требуемых действий, способов входа). */
export const translated = (value: string | undefined, kc: KcContext) =>
  value?.replace(/^\$\{(.+)\}$/, (_, key: string) => kc["x-keycloakify"].messages[key] ?? key) ?? "";

/** Значок Phosphor — `UI.icon` прототипа: `<i class="ph ph-{name}" aria-hidden="true">`. */
export function Icon({ name }: { name: string }) {
  return <i className={`ph ph-${name}`} aria-hidden="true" />;
}

/** Ссылка `back` прототипа: в шапке формы над заголовком (редизайн 03.12.2026), на вход. */
export function AuthBack({ href, ui }: { href: string; ui: Ui }) {
  return (
    <a className="auth-back" href={href}>
      <Icon name="arrow-left" />
      {ui.t.back}
    </a>
  );
}

/**
 * Карточка — обёртка `.auth-single` из `invite`/`reset` прототипа: `section.imbc-card.auth-card` со ссылкой назад
 * в шапке (рамку снимает auth-layout.css), значок успеха `div.auth-success-icon` (вариант `reset` после отправки письма) и заголовок `header`.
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
      <section className="imbc-card auth-card">
        {props.back}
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

/** Есть ли в HTML сервера видимый текст после kcSanitize (пробелы и разметка без текста, например `<br>`, — нет). */
export function hasVisibleText(html: string | undefined): boolean {
  if (!html?.trim()) return false;
  return !!new DOMParser().parseFromString(kcSanitize(html), "text/html").body.textContent?.trim();
}

// Trim only the sentence-ending period; sanitize the result at the HTML sink.
function trimNotice(html: string): string {
  return html.replace(/(?<!\.)\.(?=(?:\s|<\/[^>]+>)*$)/u, "");
}

/**
 * Сообщение сервера (kc.message) внутри карточки: ошибка — `p.auth-error[role=alert]`, остальное — абзац
 * `role="status"`. HTML сервера — только через kcSanitize. `display` — правило `displayMessage` штатного шаблона
 * Keycloak 26 для страницы (например, на login.ftl сообщения нет, если ошибка уже стоит у полей); как в штатном
 * template.ftl, предупреждение не показывается при действии, начатом приложением, — кроме страниц, где сообщение и
 * есть текст страницы (`body`: info.ftl и error.ftl, штатные Info/Error печатают message.summary всегда).
 * Сообщение без видимого текста не выводится: области оповещения без текста на странице нет.
 */
export function ServerMessage({ kc, display = true, body = false }: { kc: KcContext; display?: boolean; body?: boolean }) {
  const message = kc.message;
  if (!display || !message || !hasVisibleText(message.summary)) return null;
  if (!body && message.type === "warning" && kc.isAppInitiatedAction) return null;
  return message.type === "error" ? (
    <p className="auth-error" role="alert" dangerouslySetInnerHTML={{ __html: kcSanitize(trimNotice(message.summary)) }} />
  ) : (
    <p role="status" dangerouslySetInnerHTML={{ __html: kcSanitize(trimNotice(message.summary)) }} />
  );
}

/** Состояние поля: `invalid` — для aria-invalid, `error` — текст (HTML сервера) под полем или пусто. */
export type FieldState = { invalid: boolean; error: string };

/**
 * Состояние поля по ключам kc.messagesPerField, как в штатных шаблонах: aria-invalid — existsError(…keys),
 * текст — getFirstError(…keys); `withText: false` — поле помечено, но текст стоит у другого поля. Текст без видимых
 * символов считается пустым здесь, один раз: тогда нет ни FieldError, ни ссылки на него в aria-describedby.
 */
export function fieldState(kc: KcContext, keys: string[], withText = true): FieldState {
  const [first, ...rest] = keys;
  const invalid = kc.messagesPerField.existsError(first!, ...rest);
  const text = invalid && withText ? kc.messagesPerField.getFirstError(...keys) : "";
  return { invalid, error: hasVisibleText(text) ? text : "" };
}

/** Значение aria-describedby из непустых id (undefined, если связывать не с чем). */
export const describedBy = (...ids: (string | false | undefined)[]) => ids.filter(Boolean).join(" ") || undefined;

/**
 * Ошибка поля — `p.auth-error[role=alert]` прототипа. Выводится только с текстом: пустой области оповещения нет
 * (в прототипе пустой абзац скрыт стилем `.auth-error:empty`, но остаётся в дереве доступности).
 */
export function FieldError({ id, error }: { id: string; error: string }) {
  if (!error) return null;
  return <p id={id} className="auth-error" role="alert" dangerouslySetInnerHTML={{ __html: kcSanitize(trimNotice(error)) }} />;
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
 * kc.messagesPerField (по умолчанию то же имя); `state` — своё правило ошибки страницы (см. fieldState).
 * Остальные атрибуты input передаются как есть.
 */
export function AuthField({
  kc,
  name,
  label,
  errorKey = name,
  state,
  star,
  link,
  ...input
}: InputHTMLAttributes<HTMLInputElement> & {
  kc: KcContext;
  name: string;
  label: string;
  errorKey?: string;
  state?: FieldState;
  star?: boolean;
  link?: ReactNode;
}) {
  const id = input.id ?? `auth-${name}`;
  const server = state ?? fieldState(kc, [errorKey]);
  // Своя проверка до отправки — поверх ответа сервера: она про то, что введено сейчас.
  const client = use(ClientErrors)[id];
  const invalid = server.invalid || !!client;
  const error = client ?? server.error;
  return (
    <div className="form-field auth-field">
      <Caption id={id} label={label} star={star} link={link} />
      <input
        className="form-input"
        name={name}
        placeholder={input.type === "email" ? "name@company.kz" : undefined}
        aria-invalid={invalid ? "true" : undefined}
        aria-describedby={describedBy(error && `${id}-error`)}
        {...input}
        id={id}
      />
      <FieldError id={`${id}-error`} error={error} />
    </div>
  );
}

/** Кнопка отправки — `primary` прототипа; пока форма уходит, недоступна и подписана «Подождите…». */
export function AuthSubmit({
  ui,
  label,
  icon,
  name,
  value,
}: {
  ui: Ui;
  label: string;
  /** Значок после подписи; стрелки «→» у кнопок нет (редизайн 03.12.2026). */
  icon?: "send" | "sign-out";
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
      {icon === "send" ? <Icon name="paper-plane-tilt" /> : icon === "sign-out" ? <Icon name="sign-out" /> : null}
    </button>
  );
}

/** Основное действие-ссылка — `a.button.button--primary.auth-submit` (вариант `reset` после отправки). */
export function PrimaryLink({ href, label }: { href: string; label: string }) {
  return (
    <a className="button button--primary auth-submit" href={href}>
      <span>{label}</span>
    </a>
  );
}

/** Ссылка в конце карточки — `footerLink` прототипа. */
export function AuthLink({ href, label }: { href: string; label: string }) {
  return (
    <a className="auth-link" href={href}>
      {label}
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
