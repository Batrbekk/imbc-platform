import type { ChangeEventHandler, InputHTMLAttributes } from "react";

import { KzPhoneInput } from "@/portal/ui/kz-phone-input";
import { contactPlaceholder } from "./contact-placeholder";

/**
 * Поле формы входа — `field` прототипа без пароля (формы приложения пароль не принимают, AUTH-01).
 * Работает управляемо (`value`/`onChange`), неуправляемо (`defaultValue`) и с `register(...)`
 * react-hook-form через `inputProps`. Текст ошибки — готовая строка; пустая — `<p>` остаётся, как в прототипе.
 * `hint` — пояснение под полем: `div.auth-strength > span` (единственная подсказка поля в прототипе — под паролем, без шкалы
 * надёжности; разметка `field()` — div со span, не абзац: `.auth-card p` перебил бы размер 12 px); идёт в `aria-describedby` перед ошибкой.
 */
export function AuthField({
  name,
  label,
  type = "text",
  star,
  autoComplete = "off",
  readOnly,
  value,
  defaultValue,
  onChange,
  onPhoneChange,
  error,
  hint,
  inputProps,
}: {
  name: string;
  label: string;
  type?: string;
  star?: boolean;
  autoComplete?: string;
  readOnly?: boolean;
  value?: string;
  defaultValue?: string;
  onChange?: ChangeEventHandler<HTMLInputElement>;
  error?: string;
  hint?: string;
  onPhoneChange?: (value: string) => void;
  inputProps?: InputHTMLAttributes<HTMLInputElement> & { ref?: React.Ref<HTMLInputElement> };
}) {
  const id = `auth-${name}`;
  return (
    <div className="form-field auth-field">
      <div className="auth-field-caption">
        <label htmlFor={id}>
          {label}
          {star && <span aria-hidden="true" className="auth-required-mark" />}
        </label>
      </div>
      {onPhoneChange ? (
        <KzPhoneInput {...inputProps} id={id} name={name} className="form-input" required={!readOnly} readOnly={readOnly}
          aria-describedby={hint ? `${id}-hint ${id}-error` : `${id}-error`} aria-invalid={error ? true : undefined}
          value={value ?? ""} onValueChange={onPhoneChange} />
      ) : <input
        className="form-input"
        id={id}
        type={type}
        name={name}
        readOnly={readOnly}
        required={!readOnly}
        autoComplete={autoComplete}
        placeholder={contactPlaceholder(type)}
        aria-describedby={hint ? `${id}-hint ${id}-error` : `${id}-error`}
        aria-invalid={error ? "true" : undefined}
        value={value}
        defaultValue={defaultValue}
        onChange={onChange}
        {...inputProps}
      />}
      {hint && (
        <div id={`${id}-hint`} className="auth-strength">
          <span>{hint}</span>
        </div>
      )}
      <p id={`${id}-error`} className="auth-error" role="alert">
        {error}
      </p>
    </div>
  );
}
