import type { KcContext } from "./KcContext";
import { use, useState, type ReactNode } from "react";
import { Caption, ClientErrors, describedBy, FieldError, fieldState, Icon, type FieldState, type Ui } from "./parts";

/**
 * Надёжность пароля — `strength` прототипа. Порог «слабый» поднят до нашего минимума (12 символов, политика realm
 * `length(12)`), требований к классам символов в политике нет; «надёжный» — как в прототипе: от 12 символов и знак,
 * не буква и не цифра. Считается из значения поля при вводе; хранится только уровень, не пароль.
 */
export function strength(value: string): 1 | 2 | 3 {
  if (value.length < 12) return 1;
  return /[^\p{L}\d]/u.test(value) ? 3 : 2;
}

/**
 * Пароль — вариант `field()` с `div.auth-password` и кнопкой показа (`bindScreen`: type, aria-pressed, aria-label,
 * eye/eye-slash). `isNew` — новый пароль: minLength 12, autocomplete new-password, проверка совпадения с
 * password-confirm (setCustomValidity; текст под полем — `validateForm` при отправке, без всплывающих сообщений браузера); `withStrength` — блок `div.auth-strength#auth-strength` с нашим требованием к паролю и шкалой.
 */
export function PasswordField(props: {
  kc: KcContext;
  ui: Ui;
  name: "password" | "password-new" | "password-confirm";
  label: string;
  autoFocus?: boolean;
  isNew?: boolean;
  withStrength?: boolean;
  link?: ReactNode;
  /** Своё правило ошибки страницы (см. fieldState); по умолчанию — ключ поля. */
  state?: FieldState;
}) {
  const { kc, ui, name, isNew = false, withStrength = false } = props;
  const [visible, setVisible] = useState(false);
  const [level, setLevel] = useState<0 | 1 | 2 | 3>(0);
  const id = `auth-${name}`;
  const errorKey = name === "password-new" ? "password" : name;
  const server = props.state ?? fieldState(kc, [errorKey]);
  const client = use(ClientErrors)[id];
  const invalid = server.invalid || !!client;
  const error = client ?? server.error;
  return (
    <div className="form-field auth-field">
      <Caption id={id} label={props.label} link={props.link} />
      <div className="auth-password">
        <input
          className="form-input"
          id={id}
          type={visible ? "text" : "password"}
          name={name}
          required
          autoFocus={props.autoFocus}
          minLength={isNew ? 12 : undefined}
          autoComplete={isNew ? "new-password" : "current-password"}
          aria-invalid={invalid ? "true" : undefined}
          aria-describedby={describedBy(error && `${id}-error`, withStrength && "auth-strength")}
          onInput={(event) => {
            const field = event.currentTarget;
            if (withStrength) setLevel(field.value ? strength(field.value) : 0);
            // Состояние validity подтверждения следует за вводом; текст под полем показывает validateForm при отправке.
            const confirm = field.form?.elements.namedItem("password-confirm") as HTMLInputElement | null;
            const first = field.form?.elements.namedItem("password-new") as HTMLInputElement | null;
            if (confirm && first) {
              confirm.setCustomValidity(confirm.value && confirm.value !== first.value ? ui.t.mismatch : "");
            }
          }}
        />
        <button
          type="button"
          className="button button--ghost"
          data-auth-password={name}
          aria-label={visible ? ui.t.hide : ui.t.show}
          aria-pressed={visible}
          aria-controls={id}
          onClick={() => setVisible(!visible)}
        >
          {visible ? <Icon name="eye-slash" /> : <Icon name="eye" />}
        </button>
      </div>
      {withStrength && (
        <div className="auth-strength" id="auth-strength">
          <span>{ui.t.passwordHint}</span>
          <div data-password-strength="" data-level={String(level)} aria-live="polite">
            {level ? `${ui.t.strength} — ${[ui.t.weak, ui.t.medium, ui.t.strong][level - 1]}` : ""}
          </div>
        </div>
      )}
      <FieldError id={`${id}-error`} error={error} />
    </div>
  );
}
