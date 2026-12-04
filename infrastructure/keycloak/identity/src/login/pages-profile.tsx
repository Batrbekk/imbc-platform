import type { Attribute } from "keycloakify/login/KcContext";
import type { KcContext } from "./KcContext";
import { use } from "react";
import {
  AuthCard,
  AuthField,
  ClientErrors,
  AuthRecord,
  AuthSubmit,
  describedBy,
  FieldError,
  fieldState,
  ServerMessage,
  translated,
  type Ui,
} from "./parts";

/* Данные учётной записи (login-update-profile, idp-review-user-profile, update-email): POST на kc.url.loginAction. */
type Page<Id extends KcContext["pageId"]> = Extract<KcContext, { pageId: Id }>;
type ProfilePageId = "login-update-profile.ftl" | "idp-review-user-profile.ftl" | "update-email.ftl";

function attributeLabel(a: Attribute, kc: KcContext, ui: Ui) {
  const names: Record<string, string> = {
    username: ui.t.username,
    email: ui.t.email,
    firstName: ui.t.firstName,
    lastName: ui.t.lastName,
  };
  return names[a.name] ?? (translated(a.displayName, kc) || a.name);
}

/** Атрибут, который можно менять: поле как `field()`; выбор из списка — нативный select.form-input. */
function ProfileField({ attribute: a, kc, ui }: { attribute: Attribute; kc: KcContext; ui: Ui }) {
  const label = attributeLabel(a, kc, ui);
  const clientErrors = use(ClientErrors);
  const options = a.validators.options?.options;
  if (options && !a.multivalued) {
    const id = `auth-${a.name}`;
    const server = fieldState(kc, [a.name]);
    const client = clientErrors[id];
    const state = { invalid: server.invalid || !!client, error: client ?? server.error };
    return (
      <div className="form-field auth-field">
        <div className="auth-field-caption">
          <label htmlFor={id}>
            {label}
            {a.required && <> <span aria-hidden="true">*</span></>}
          </label>
        </div>
        <select
          className="form-input"
          id={id}
          name={a.name}
          defaultValue={a.value}
          required={a.required}
          aria-invalid={state.invalid ? "true" : undefined}
          aria-describedby={describedBy(state.error && `${id}-error`)}
        >
          {options.map((option) => (
            <option key={option} value={option}>
              {translated(a.annotations.inputOptionLabels?.[option], kc) || option}
            </option>
          ))}
        </select>
        <FieldError id={`${id}-error`} error={state.error} />
      </div>
    );
  }
  const values = a.multivalued ? (a.values ?? [a.value ?? ""]) : [a.value ?? ""];
  return values.map((value, index) => (
    <AuthField
      key={`${a.name}-${index}`}
      kc={kc}
      id={index === 0 ? `auth-${a.name}` : `auth-${a.name}-${index}`}
      name={a.name}
      label={label}
      star={a.required}
      defaultValue={value}
      type={a.name === "email" ? "email" : "text"}
      autoComplete={a.autocomplete}
      required={a.required}
    />
  ));
}

/**
 * Данные учётной записи: атрибуты только для чтения (логин и почта — их меняет только администратор IMBC, MAN-05)
 * показаны записью `.auth-record` с `details`, как данные приглашения в `invite`, и не отправляются; остальные — поля.
 */
export function ProfilePage({ kc, ui }: { kc: Page<ProfilePageId>; ui: Ui }) {
  const { t } = ui;
  const attributes = Object.values(kc.profile.attributesByName).filter(
    (attribute) => !(attribute.name === "username" && kc.realm.registrationEmailAsUsername),
  );
  const readOnly = attributes.filter((a) => a.readOnly);
  const shown = (a: Attribute) =>
    (a.multivalued ? (a.values ?? []) : [a.value ?? ""])
      .filter(Boolean)
      .map((value) => translated(a.annotations.inputOptionLabels?.[value], kc) || value)
      .join(", ") || "—";
  return (
    <AuthCard title={t.profileTitle} hint={t.profileHint}>
      {/* Штатные login-update-profile.ftl, idp-review-user-profile.ftl, update-email.ftl:
          displayMessage=messagesPerField.exists('global'); ошибки атрибутов — у полей. */}
      <ServerMessage kc={kc} display={kc.messagesPerField.exists("global")} />
      {readOnly.length > 0 && <AuthRecord entries={readOnly.map((a) => [attributeLabel(a, kc, ui), shown(a)])} />}
      <form action={kc.url.loginAction} method="post" onSubmit={ui.onSubmit} noValidate>
        {attributes
          .filter((a) => !a.readOnly)
          .map((attribute) => (
            <ProfileField key={attribute.name} attribute={attribute} kc={kc} ui={ui} />
          ))}
        <AuthSubmit ui={ui} label={t.save} />
        {kc.isAppInitiatedAction && (
          <button type="submit" className="button button--ghost auth-submit" name="cancel-aia" value="true" formNoValidate>
            <span>{t.cancel}</span>
          </button>
        )}
      </form>
    </AuthCard>
  );
}
