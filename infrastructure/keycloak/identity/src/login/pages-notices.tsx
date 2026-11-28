import { kcSanitize } from "keycloakify/lib/kcSanitize";
import type { KcContext } from "./KcContext";
import { AuthBack, AuthCard, AuthRecord, AuthSubmit, Icon, PrimaryLink, ServerMessage, translated, type Ui } from "./parts";

/*
 * Экраны-сообщения и подтверждения — карточка `.auth-single` прототипа: заголовок, текст, основное и вторичное
 * действия, `.auth-back`, где у экрана есть возврат ко входу. Успех — композиция `reset` после отправки письма
 * (`div.auth-success-icon`). Формы — POST на подписанные адреса сервиса с прежними именами и скрытыми полями.
 */
type Page<Id extends KcContext["pageId"]> = Extract<KcContext, { pageId: Id }>;

/** Письмо для подтверждения почты отправлено: вариант `reset` со значком конверта. */
export function VerifyEmailPage({ kc, ui }: { kc: Page<"login-verify-email.ftl">; ui: Ui }) {
  const { t } = ui;
  return (
    <AuthCard title={t.verifyTitle} hint={t.verifyHint} success="envelope" back={<AuthBack href={ui.backUrl} ui={ui} />}>
      <ServerMessage kc={kc} />
      {kc.user?.email && <AuthRecord entries={[[t.sentTo, kc.user.email]]} />}
      <p>{t.noEmail}</p>
      <a className="button button--secondary auth-submit" href={kc.url.loginAction}>
        <span>{t.resend}</span>
      </a>
    </AuthCard>
  );
}

/** Сообщение сервиса: требуемые действия, успех или сведения; «Продолжить» — на адрес, который дал сервис. */
export function InfoPage({ kc, ui }: { kc: Page<"info.ftl">; ui: Ui }) {
  const { t } = ui;
  const target = kc.pageRedirectUri || kc.actionUri || kc.client.baseUrl;
  const actions = kc.requiredActions?.map(
    (action) =>
      ({ UPDATE_PASSWORD: t.requiredPassword, VERIFY_EMAIL: t.requiredEmail, UPDATE_PROFILE: t.requiredProfile })[
        action
      ] ?? translated(`\${requiredAction.${action}}`, kc),
  );
  const success = !kc.actionUri && kc.message.type === "success";
  return (
    <AuthCard
      title={kc.actionUri ? t.actionTitle : success ? t.doneTitle : t.infoTitle}
      hint={kc.actionUri ? t.actionHint : undefined}
      success={success ? "check" : undefined}
    >
      <ServerMessage kc={kc} body />
      {actions?.length ? (
        <div className="auth-record">
          <ul className="auth-details">
            {actions.map((action) => (
              <li className="flex items-center gap-2" key={action}>
                <Icon name="check-circle" />
                {action}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {!kc.skipLink && target && <PrimaryLink href={target} label={t.continue} />}
    </AuthCard>
  );
}

export function ErrorPage({ kc, ui }: { kc: Page<"error.ftl">; ui: Ui }) {
  const { t } = ui;
  return (
    <AuthCard title={t.errorTitle} hint={t.errorHint}>
      <ServerMessage kc={kc} body />
      {!kc.skipLink && <PrimaryLink href={ui.freshLoginUrl} label={t.restart} />}
    </AuthCard>
  );
}

export function PageExpiredPage({ kc, ui }: { kc: Page<"login-page-expired.ftl">; ui: Ui }) {
  const { t } = ui;
  return (
    <AuthCard title={t.expiredTitle} hint={t.expiredHint}>
      <ServerMessage kc={kc} />
      <PrimaryLink href={ui.freshLoginUrl} label={t.restart} />
    </AuthCard>
  );
}

/** Подтверждение выхода: POST на kc.url.logoutConfirmAction с session_code и confirmLogout. */
export function LogoutConfirmPage({ kc, ui }: { kc: Page<"logout-confirm.ftl">; ui: Ui }) {
  const { t } = ui;
  return (
    <AuthCard title={t.logoutTitle} hint={t.logoutHint}>
      <ServerMessage kc={kc} />
      <form action={kc.url.logoutConfirmAction} method="post" onSubmit={ui.onSubmit}>
        <input type="hidden" name="session_code" value={kc.logoutConfirm.code} />
        <input type="hidden" name="confirmLogout" value="true" />
        <AuthSubmit ui={ui} label={t.logout} icon="sign-out" />
      </form>
      {!kc.logoutConfirm.skipLink && kc.client.baseUrl && (
        <a className="button button--ghost auth-submit" href={kc.client.baseUrl}>
          <span>{t.cancel}</span>
        </a>
      )}
    </AuthCard>
  );
}

/** Выбор способа входа: каждая кнопка отправляет authenticationExecution. */
export function SelectAuthenticatorPage({ kc, ui }: { kc: Page<"select-authenticator.ftl">; ui: Ui }) {
  const { t } = ui;
  return (
    <AuthCard title={t.chooseMethod} back={<AuthBack href={ui.backUrl} ui={ui} />}>
      <ServerMessage kc={kc} />
      <form action={kc.url.loginAction} method="post">
        {kc.auth.authenticationSelections.map((choice) => (
          <button
            type="submit"
            name="authenticationExecution"
            value={choice.authExecId}
            className="button button--secondary auth-submit"
            key={choice.authExecId}
          >
            <span>{translated(`\${${choice.displayName}}`, kc)}</span>
          </button>
        ))}
      </form>
    </AuthCard>
  );
}

/** Связь с внешней учётной записью: submitAction = updateProfile | linkAccount. */
export function IdpLinkConfirmPage({ kc, ui }: { kc: Page<"login-idp-link-confirm.ftl">; ui: Ui }) {
  const { t } = ui;
  return (
    <AuthCard title={t.actionTitle} hint={t.actionHint}>
      <ServerMessage kc={kc} />
      <form action={kc.url.loginAction} method="post">
        <button name="submitAction" value="updateProfile" type="submit" className="button button--secondary auth-submit">
          <span>{t.review}</span>
        </button>
        <button name="submitAction" value="linkAccount" type="submit" className="button button--primary auth-submit">
          <span>{t.linkAccount}</span>
          <Icon name="arrow-right" />
        </button>
      </form>
    </AuthCard>
  );
}

export function IdpLinkEmailPage({ kc, ui }: { kc: Page<"login-idp-link-email.ftl">; ui: Ui }) {
  const { t } = ui;
  return (
    <AuthCard title={t.verifyTitle} hint={t.verifyHint} back={<AuthBack href={ui.backUrl} ui={ui} />}>
      <ServerMessage kc={kc} />
      <PrimaryLink href={kc.url.loginAction} label={t.continue} />
    </AuthCard>
  );
}

/** Условия: текст сервиса (через kcSanitize) в записи `.auth-record`, accept / cancel. */
export function TermsPage({ kc, ui }: { kc: Page<"terms.ftl">; ui: Ui }) {
  const { t } = ui;
  return (
    <AuthCard title={t.termsTitle}>
      {/* Штатный terms.ftl: displayMessage=false — общего сообщения на странице условий нет. */}
      <div className="auth-record">
        <div dangerouslySetInnerHTML={{ __html: kcSanitize(kc["x-keycloakify"].messages.termsText ?? "") }} />
      </div>
      <form action={kc.url.loginAction} method="post">
        <button type="submit" name="accept" value="true" className="button button--primary auth-submit">
          <span>{t.accept}</span>
          <Icon name="arrow-right" />
        </button>
        <button type="submit" name="cancel" value="true" className="button button--ghost auth-submit">
          <span>{t.decline}</span>
        </button>
      </form>
    </AuthCard>
  );
}

/** Запасной экран: ненастроенный способ входа не показывает страницу поставщика. */
export function UnavailablePage({ kc, ui }: { kc: KcContext; ui: Ui }) {
  const { t } = ui;
  return (
    <AuthCard title={t.errorTitle} hint={t.unavailable} back={<AuthBack href={ui.backUrl} ui={ui} />}>
      <ServerMessage kc={kc} />
    </AuthCard>
  );
}
