import type { ChangeEventHandler, ReactNode } from "react";
import { Link } from "react-router";

import { Icon } from "@/portal/ui/icon";

/**
 * Кнопка отправки — `primary`. Пока `pending`, подпись заменяется на `pendingLabel` («checking»/«saving») и кнопка
 * недоступна. Значка по умолчанию нет: стрелки «→» у кнопок убраны (редизайн 03.12.2026); `icon` — по выбору экрана. `disabled` — своё условие экрана (в прототипе его нет: код шага входа проверяется до отправки).
 */
export function AuthSubmit({
  label,
  icon,
  pending,
  pendingLabel,
  disabled,
  describedBy,
}: {
  label: string;
  icon?: string;
  pending?: boolean;
  pendingLabel?: string;
  disabled?: boolean;
  /** Элемент, объясняющий, почему кнопка недоступна (`aria-describedby`). */
  describedBy?: string;
}) {
  return (
    <button
      type="submit"
      className="button button--primary auth-submit"
      disabled={pending || disabled}
      aria-busy={pending ? "true" : undefined}
      aria-describedby={describedBy}
    >
      <span>{pending && pendingLabel ? pendingLabel : label}</span>
      {icon && <Icon name={icon} />}
    </button>
  );
}

/** Ссылка в конце карточки — `footerLink`: внутренний адрес (`to`) или внешний (`href`); без стрелки «→». */
export function AuthLink({ to, href, label }: { to?: string; href?: string; label: string }) {
  return to ? (
    <Link className="auth-link" to={to}>
      {label}
    </Link>
  ) : (
    <a className="auth-link" href={href}>
      {label}
    </a>
  );
}

/** Список «название — значение» — `details`. */
export function AuthDetails({ entries }: { entries: [string, string][] }) {
  return (
    <dl className="auth-details">
      {entries.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Найденная запись — `resultMarkup`: заголовок со значком и список. */
export function AuthRecord({ title, entries }: { title: string; entries: [string, string][] }) {
  return (
    <div className="auth-record">
      <h3>
        <Icon name="seal-check" />
        {title}
      </h3>
      <AuthDetails entries={entries} />
    </div>
  );
}

/** Сообщение об ошибке поля — `p.auth-error[role=alert]`; для полей `AuthField` оно уже есть внутри. */
export function AuthError({ id, children }: { id: string; children?: ReactNode }) {
  return (
    <p id={id} className="auth-error" role="alert">
      {children}
    </p>
  );
}

/** Согласие с правилами — блок `label.auth-agree` и ошибка из `register` прототипа. */
export function AuthAgree({
  name,
  checked,
  onChange,
  disabled,
  error,
  hint,
  action,
  children,
}: {
  name: string;
  checked: boolean;
  onChange: ChangeEventHandler<HTMLInputElement>;
  disabled?: boolean;
  error?: string;
  /** Пояснение под подписью (вне `label`, чтобы не попасть в имя галочки): `div.auth-strength > span`. */
  hint?: string;
  /**
   * Действие в той же строке, что и подпись (wave 2 дизайнера, Auth: «Прочитать» рядом с текстом согласия), вне `label`:
   * щелчок по нему не ставит галочку и не входит в её имя. Длинная подпись переносится внутри строки.
   */
  action?: ReactNode;
  children: ReactNode;
}) {
  const label = (
    <label className="auth-agree">
      <input
        type="checkbox"
        name={name}
        id={`auth-${name}`}
        required
        checked={checked}
        onChange={onChange}
        disabled={disabled}
        aria-describedby={hint ? `auth-${name}-hint auth-${name}-error` : `auth-${name}-error`}
        aria-invalid={error ? "true" : undefined}
      />
      {children}
    </label>
  );
  return (
    <div className="auth-consent">
      {action ? (
        <div className="auth-agree-row">
          {label}
          {action}
        </div>
      ) : (
        label
      )}
      {hint && (
        <div id={`auth-${name}-hint`} className="auth-strength">
          <span>{hint}</span>
        </div>
      )}
      <AuthError id={`auth-${name}-error`}>{error}</AuthError>
    </div>
  );
}
