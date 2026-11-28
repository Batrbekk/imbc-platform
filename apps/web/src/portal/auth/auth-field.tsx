import type { ChangeEventHandler, InputHTMLAttributes } from "react";

import { contactPlaceholder } from "./contact-placeholder";

/**
 * Поле формы входа — `field` прототипа без пароля (формы приложения пароль не принимают, AUTH-01).
 * Работает управляемо (`value`/`onChange`), неуправляемо (`defaultValue`) и с `register(...)`
 * react-hook-form через `inputProps`. Текст ошибки — готовая строка; пустая — `<p>` остаётся, как в прототипе.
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
  error,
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
  inputProps?: InputHTMLAttributes<HTMLInputElement> & { ref?: React.Ref<HTMLInputElement> };
}) {
  const id = `auth-${name}`;
  return (
    <div className="form-field auth-field">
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
      </div>
      <input
        className="form-input"
        id={id}
        type={type}
        name={name}
        readOnly={readOnly}
        required={!readOnly}
        autoComplete={autoComplete}
        placeholder={contactPlaceholder(type)}
        aria-describedby={`${id}-error`}
        aria-invalid={error ? "true" : undefined}
        value={value}
        defaultValue={defaultValue}
        onChange={onChange}
        {...inputProps}
      />
      <p id={`${id}-error`} className="auth-error" role="alert">
        {error}
      </p>
    </div>
  );
}
