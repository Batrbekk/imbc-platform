import type { KcContext } from "./KcContext";
import {
  AuthBack,
  AuthCard,
  AuthField,
  AuthLink,
  AuthSubmit,
  fieldState,
  FieldError,
  ServerMessage,
  type Ui,
} from "./parts";
import { PasswordField } from "./password";

/*
 * Экраны с формами: вход, восстановление пароля, новый пароль, одноразовый код (данные учётной записи — pages-profile.tsx).
 * Формы отправляются на подписанные адреса сервиса идентификации (kc.url.loginAction) методом POST; имена полей —
 * те, что ждёт сервис. Всплывающие сообщения браузера выключены (`noValidate`, wave 2 дизайнера 04.12.2026): правила
 * прежние (required, type=email, minLength, совпадение паролей), тексты — на языке страницы под полем (`validateForm`).
 */
type Page<Id extends KcContext["pageId"]> = Extract<KcContext, { pageId: Id }>;

/** `login` прототипа: почта, пароль с показом и «Забыли пароль?», кнопка; ниже — регистрация производителя. */
export function LoginPage({ kc, ui }: { kc: Page<"login.ftl" | "login-username.ftl" | "login-password.ftl">; ui: Ui }) {
  const { t, locale } = ui;
  const passwordOnly = kc.pageId === "login-password.ftl";
  const usernameOnly = kc.pageId === "login-username.ftl";
  const hiddenUsername = passwordOnly || ("usernameHidden" in kc && kc.usernameHidden);
  const login = "login" in kc ? kc.login : undefined;
  const resetAllowed = "resetPasswordAllowed" in kc.realm && kc.realm.resetPasswordAllowed;
  const rememberMe = "rememberMe" in kc.realm && kc.realm.rememberMe && !hiddenUsername;
  const forgot = resetAllowed ? (
    <a className="auth-link" href={`/api/auth/password-reset?locale=${locale}`}>
      {t.forgot}
    </a>
  ) : undefined;
  const usernameAllowed = !kc.realm.registrationEmailAsUsername;
  const selectedCredential = "selectedCredential" in (kc.auth ?? {});
  const hint = passwordOnly && kc.auth?.attemptedUsername ? kc.auth.attemptedUsername : t.loginHint;
  // DES-09: refusal of the pair belongs to the form; field-format and single-step errors stay with their input.
  const fields = passwordOnly ? ["password"] : usernameOnly ? ["username"] : ["username", "password"];
  const pair = !hiddenUsername && !usernameOnly && fieldState(kc, ["username"]).invalid && fieldState(kc, ["password"]).invalid;
  const sharedError = pair ? fieldState(kc, fields).error : "";
  const display = !fieldState(kc, fields).invalid || (pair && !sharedError);
  const clean = { invalid: false, error: "" };
  const both = fieldState(kc, ["username", "password"], false);
  const usernameState = fieldState(kc, usernameOnly ? ["username"] : ["username", "password"]);
  const passwordState = hiddenUsername ? { invalid: both.invalid, error: fieldState(kc, fields).error } : both;
  return (
    <AuthCard title={t.login} hint={hint}>
      <ServerMessage kc={kc} display={display} />
      <form id="kc-form-login" action={kc.url.loginAction} method="post" onSubmit={ui.onSubmit} noValidate>
        {sharedError && <FieldError id="auth-login-error" error={sharedError} />}
        {!hiddenUsername && (
          <AuthField
            kc={kc}
            name="username"
            label={usernameAllowed ? t.username : t.email}
            type={usernameAllowed ? "text" : "email"}
            inputMode={usernameAllowed ? "text" : "email"}
            defaultValue={login?.username ?? ""}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus
            required
            state={pair ? clean : usernameState}
            link={usernameOnly ? forgot : undefined}
          />
        )}
        {!usernameOnly && (
          <PasswordField
            kc={kc}
            ui={ui}
            name="password"
            label={t.password}
            autoFocus={!!hiddenUsername}
            link={forgot}
            state={pair ? clean : passwordState}
          />
        )}
        {rememberMe && (
          <label className="auth-agree">
            <input
              type="checkbox"
              name="rememberMe"
              defaultChecked={!!(login && "rememberMe" in login && login.rememberMe)}
            />
            {t.remember}
          </label>
        )}
        {selectedCredential && (
          <input
            type="hidden"
            name="credentialId"
            value={(kc.auth as { selectedCredential?: string }).selectedCredential ?? ""}
          />
        )}
        <AuthSubmit ui={ui} label={usernameOnly ? t.continue : t.signIn} />
      </form>
      {hiddenUsername && <AuthLink href={kc.url.loginRestartFlowUrl} label={t.otherAccount} />}
      {"social" in kc && kc.social?.providers?.length
        ? kc.social.providers.map((provider) => (
            <a className="button button--secondary auth-submit" href={provider.loginUrl} key={provider.alias}>
              <span>{provider.displayName}</span>
            </a>
          ))
        : null}
      <div className="auth-entry-links">
        <div>
          <span>{t.forManufacturers}</span>
          <AuthLink href={`/register?locale=${locale}`} label={t.registerLink} />
        </div>
      </div>
    </AuthCard>
  );
}

/** `reset` прототипа: назад ко входу, почта, кнопка с paper-plane-tilt. */
export function ResetPasswordPage({ kc, ui }: { kc: Page<"login-reset-password.ftl">; ui: Ui }) {
  const { t } = ui;
  return (
    <AuthCard title={t.reset} hint={t.resetHint} back={<AuthBack href={ui.backUrl} ui={ui} />}>
      {/* Штатный login-reset-password.ftl: displayMessage=!existsError('username'). */}
      <ServerMessage kc={kc} display={!fieldState(kc, ["username"]).invalid} />
      <form id="kc-reset-password-form" action={kc.url.loginAction} method="post" onSubmit={ui.onSubmit} noValidate>
        <AuthField
          kc={kc}
          name="username"
          label={t.email}
          type="email"
          inputMode="email"
          defaultValue={kc.auth.attemptedUsername ?? ""}
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus
          required
        />
        <AuthSubmit ui={ui} label={t.resetSend} icon="send" />
      </form>
    </AuthCard>
  );
}

/** Форма `invite` прототипа: пароль со шкалой надёжности и подтверждение; требование к паролю — наше (12 символов). */
export function UpdatePasswordPage({ kc, ui }: { kc: Page<"login-update-password.ftl">; ui: Ui }) {
  const { t } = ui;
  // Штатный login-update-password.ftl: displayMessage=!existsError('password','password-confirm'); aria-invalid
  // у обоих полей — existsError('password','password-confirm'), текст — у своего поля.
  const either = fieldState(kc, ["password", "password-confirm"], false);
  const first = { invalid: either.invalid, error: fieldState(kc, ["password"]).error };
  const second = { invalid: either.invalid, error: fieldState(kc, ["password-confirm"]).error };
  return (
    <AuthCard title={t.updateTitle} hint={t.updateHint}>
      <ServerMessage kc={kc} display={!either.invalid} />
      <form id="kc-passwd-update-form" action={kc.url.loginAction} method="post" onSubmit={ui.onSubmit} noValidate>
        <PasswordField kc={kc} ui={ui} name="password-new" label={t.password} isNew withStrength autoFocus state={first} />
        <PasswordField kc={kc} ui={ui} name="password-confirm" label={t.confirm} isNew state={second} />
        <input type="hidden" name="logout-sessions" value="on" />
        <div className="auth-strength">
          <span>{t.logoutOthers}</span>
        </div>
        <AuthSubmit ui={ui} label={t.savePassword} />
        {kc.isAppInitiatedAction && (
          <button type="submit" className="button button--ghost auth-submit" name="cancel-aia" value="true" formNoValidate>
            <span>{t.cancel}</span>
          </button>
        )}
      </form>
    </AuthCard>
  );
}

/** Одноразовый код приложения: выбор устройства (если их несколько) и поле кода. */
export function OtpPage({ kc, ui }: { kc: Page<"login-otp.ftl">; ui: Ui }) {
  const { t } = ui;
  const credentials = kc.otpLogin.userOtpCredentials;
  return (
    <AuthCard title={t.codeTitle} hint={t.codeHint}>
      {/* Штатный login-otp.ftl: displayMessage=!existsError('totp'). */}
      <ServerMessage kc={kc} display={!fieldState(kc, ["totp"]).invalid} />
      <form action={kc.url.loginAction} method="post" onSubmit={ui.onSubmit} noValidate>
        {credentials.length > 1 && (
          <div className="form-field auth-field">
            <div className="auth-field-caption">
              <label htmlFor="auth-selectedCredentialId">{t.otpDevice}</label>
            </div>
            <select
              className="form-input"
              id="auth-selectedCredentialId"
              name="selectedCredentialId"
              defaultValue={kc.otpLogin.selectedCredentialId}
            >
              {credentials.map((credential) => (
                <option key={credential.id} value={credential.id}>
                  {credential.userLabel}
                </option>
              ))}
            </select>
          </div>
        )}
        <AuthField
          kc={kc}
          name="otp"
          errorKey="totp"
          label={t.code}
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          required
        />
        <AuthSubmit ui={ui} label={t.continue} />
      </form>
    </AuthCard>
  );
}
