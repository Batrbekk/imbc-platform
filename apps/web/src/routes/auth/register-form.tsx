import {
  checkBin,
  DEFAULT_LOCALE,
  isIdentityLoginAllowed,
  normalizeKazakhstanPhone,
  type RegistrationRequest,
  registrationTermsReadSchema,
} from "@imbc/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type ChangeEvent, type FormEvent, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";

import { PHONE_MASK_PLACEHOLDER } from "@/features/profile/phone-mask";
import { useFormat } from "@/i18n/format";
import { isLocale } from "@/i18n/locale";
import { api, ApiError, passwordResetUrl } from "@/lib/api";
import { useCooldown } from "@/lib/use-cooldown";
import { AuthCard } from "@/portal/auth/auth-card";
import { AuthField } from "@/portal/auth/auth-field";
import { AuthError, AuthLink, AuthSubmit } from "@/portal/auth/auth-parts";

import { Consent } from "./register-consents";
import { RegisterSent } from "./register-sent";

type TextField = "bin" | "phone" | "email" | "heardAboutUs";
type FieldName = TextField | "acceptPlatformTerms" | "acceptPersonalData" | "acceptNda";
type ErrorCode =
  | "bin_format"
  | "bin_check_digit"
  | "bin_exists"
  | "phone_required"
  | "phone_format"
  | "email_invalid"
  | "email_characters"
  | "email_rejected"
  | "email_exists"
  | "heard_about_us"
  | "heard_about_us_required"
  | "platform_terms_required"
  | "personal_data_required"
  | "nda_required"
  | "nda_version_changed";
/** Ошибки сервера, которые показываются у своего поля, а не общим сообщением. */
const FIELD_CODES = new Set([
  "bin_format",
  "bin_check_digit",
  "bin_exists",
  "email_exists",
  "email_invalid",
  "nda_version_changed",
]);
/** Ошибки сервера, после которых фокус уходит на поле с ошибкой. */
const FOCUS_CODES = new Set(["bin_format", "bin_check_digit", "bin_exists", "email_exists", "email_invalid"]);
const TERMS_STATUS = "registration-terms-status";

/**
 * Заявка производителя (MAN-01, решение владельца 06.12.2026): БИН с контрольной цифрой (MAN-02), телефон, почта,
 * ответ «Как вы узнали о нас», согласие с условиями платформы и политикой персональных данных, принятие текущей
 * версии NDA (FC-02). Пароля в форме нет: письмо для пароля уходит с сервера (AUTH-01). Юридического названия в
 * форме нет: его приносят e-Ondiris и Adata, когда создаётся профиль (MAN-06, MAN-07, MAN-09); во время заявки
 * Adata не вызывается (IMBC-07). Телефон — по маске телефона профиля, `+7` и 10 цифр, отправляется в E.164.
 */
export function RegisterForm() {
  const t = useTranslations("register");
  const legal = useTranslations("legal");
  const format = useFormat();
  const common = useTranslations("common");
  const portal = useTranslations("portal.auth");
  const locale = useLocale();
  const [form, setForm] = useState({
    bin: "",
    phone: "",
    email: "",
    heardAboutUs: "",
    acceptPlatformTerms: false,
    acceptPersonalData: false,
    // Номер версии NDA, которую отметил человек: новая версия с сервера снимает галочку сама.
    ndaVersion: null as number | null,
  });
  const [errors, setErrors] = useState<Partial<Record<FieldName, ErrorCode>>>({});
  const formRef = useRef<HTMLFormElement>(null);
  // Просьба перевести фокус на первое поле с ошибкой — после отрисовки ошибок.
  const [focusRequest, setFocusRequest] = useState(0);
  const cooldown = useCooldown();
  const terms = useQuery({
    queryKey: ["registration", "terms", locale],
    // Ответ неверной формы — ошибка загрузки, а не «undefined нұсқа» и галочка без номера версии.
    queryFn: async () => registrationTermsReadSchema.parse(await api<unknown>("/v1/registrations/terms?locale="+encodeURIComponent(locale))),
  });
  const ndaUnavailable = terms.error instanceof ApiError && terms.error.code === "nda_unavailable";
  // Последний удачный ответ остаётся на экране и при сбое перечитывания; устаревшую версию отвергнет сервер (409).
  // NDA снята с публикации (503 nda_unavailable) — отправка получила бы тот же 503: галочку заменяет сообщение.
  const nda = ndaUnavailable ? undefined : terms.data?.nda;
  const ndaAccepted = nda !== undefined && form.ndaVersion === nda.version;
  // Отмечена версия, которой больше нет: фоновое перечитывание принесло новую.
  const ndaOutdated = nda !== undefined && form.ndaVersion !== null && form.ndaVersion !== nda.version;
  useEffect(() => {
    if (focusRequest) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [focusRequest]);
  const submit = useMutation({
    mutationFn: (input: RegistrationRequest) =>
      api<{ status: string }>("/v1/registrations", { method: "POST", json: input }),
    onSuccess: () => cooldown.start(60),
    onError: (error) => {
      if (!(error instanceof ApiError)) return;
      if (error.status === 429) cooldown.start(error.retryAfter ?? 60);
      if (FOCUS_CODES.has(error.code)) setFocusRequest((n) => n + 1);
      if (error.code === "nda_version_changed") {
        // IMBC опубликовала новую версию, пока форма была открыта: прочитать текст и принять заново (FC-02).
        setForm((current) => ({ ...current, ndaVersion: null }));
        setErrors((current) => ({ ...current, acceptNda: "nda_version_changed" }));
        setFocusRequest((n) => n + 1);
        void terms.refetch();
      }
      if (error.code === "nda_unavailable") void terms.refetch();
    },
  });
  const resend = useMutation({
    mutationFn: () =>
      api<{ status: string }>("/v1/registrations/resend", {
        method: "POST",
        json: { email: submit.variables?.email ?? form.email.trim() },
      }),
    onSuccess: () => cooldown.start(60),
    onError: (error) => {
      if (error instanceof ApiError && error.status === 429) cooldown.start(error.retryAfter ?? 60);
    },
  });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    // Недоступность кнопки доходит до DOM на такт позже: второй Enter не шлёт заявку дважды.
    if (submit.isPending) return;
    const next: Partial<Record<FieldName, ErrorCode>> = {};
    const phone = normalizeKazakhstanPhone(form.phone);
    const email = form.email.trim();
    const heardAboutUs = form.heardAboutUs.trim();
    const bin = checkBin(form.bin.trim());
    if (!bin.valid) next.bin = bin.reason === "format" ? "bin_format" : "bin_check_digit";
    // Та же запись, что у телефона профиля (MAN-11): маска `+7 (___) ___-__-__`, ровно 10 цифр после +7.
    if (!form.phone.trim()) next.phone = "phone_required";
    else if (!phone) next.phone = "phone_format";
    if (!z.email().max(254).safeParse(email).success) next.email = "email_invalid";
    // Почта — имя пользователя службы входа: её символы проверяются до отправки, как на сервере (AUTH-01).
    else if (!isIdentityLoginAllowed(email)) next.email = "email_characters";
    if (!heardAboutUs) next.heardAboutUs = "heard_about_us_required";
    else if (heardAboutUs.length > 500) next.heardAboutUs = "heard_about_us";
    if (!form.acceptPlatformTerms) next.acceptPlatformTerms = "platform_terms_required";
    if (!form.acceptPersonalData) next.acceptPersonalData = "personal_data_required";
    if (!ndaAccepted) next.acceptNda = ndaOutdated ? "nda_version_changed" : "nda_required";
    setErrors(next);
    if (Object.keys(next).length) setFocusRequest((n) => n + 1);
    if (Object.keys(next).length || !bin.valid || !phone || !ndaAccepted) return;
    // Ровно поля registrationRequestSchema: принятие NDA — номер отмеченной версии (FC-02).
    submit.mutate({
      bin: bin.bin,
      phone,
      email,
      heardAboutUs,
      acceptPlatformTerms: true,
      acceptPersonalData: true,
      ndaVersion: nda.version,
      locale: isLocale(locale) ? locale : DEFAULT_LOCALE,
    });
  };

  const serverCode = submit.error instanceof ApiError ? submit.error.code : undefined;
  const fieldError = (field: FieldName): ErrorCode | undefined => {
    if (errors[field]) return errors[field];
    if (
      field === "bin" &&
      (serverCode === "bin_format" || serverCode === "bin_check_digit" || serverCode === "bin_exists")
    )
      return serverCode;
    if (field === "email" && serverCode === "email_exists") return serverCode;
    // 400 email_invalid: Keycloak не принял адрес-логин — ошибка поля, а не «служба недоступна».
    if (field === "email" && serverCode === "email_invalid") return "email_rejected";
    if (field === "acceptNda" && ndaOutdated) return "nda_version_changed";
    return undefined;
  };
  const change = (field: TextField, value: string) => {
    setForm((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
    if (submit.isError) submit.reset();
  };
  const tick = (field: "acceptPlatformTerms" | "acceptPersonalData") => (checked: boolean) => {
    setForm((current) => ({ ...current, [field]: checked }));
    setErrors((current) => ({ ...current, [field]: undefined }));
  };
  // Без текста NDA сообщение стоит на месте галочки, при сбое перечитывания — под ней.
  const termsAlert = terms.isError && (
    <div>
      <AuthError id={TERMS_STATUS}>{ndaUnavailable ? t("ndaUnavailable") : t("termsLoadError")}</AuthError>
      {!ndaUnavailable && (
        <button
          type="button"
          className="button button--secondary"
          disabled={terms.isFetching}
          aria-busy={terms.isFetching ? "true" : undefined}
          onClick={() => void terms.refetch()}
        >
          {common("retry")}
        </button>
      )}
    </div>
  );
  // Текст «NDA не опубликована» уже стоит на месте галочки NDA — общим сообщением он не повторяется.
  const showSubmitError =
    submit.isError && !FIELD_CODES.has(serverCode ?? "") && !(serverCode === "nda_unavailable" && terms.isError);
  const registrationError =
    submit.error instanceof ApiError && submit.error.status === 429
      ? t("rateLimited")
      : serverCode === "nda_unavailable"
        ? t("ndaUnavailable")
        : serverCode === "identity_validation_failed"
          ? t("identityValidationFailed")
          : t("requestError");

  if (submit.isSuccess) {
    return (
      <RegisterSent
        email={submit.variables?.email ?? form.email}
        resend={resend}
        seconds={cooldown.seconds}
        secondsLabel={t("resendIn", { seconds: format.number(cooldown.seconds) })}
      />
    );
  }

  const textField = (
    field: TextField,
    props: {
      label: string;
      type?: string;
      autoComplete?: string;
      hint?: string;
      max: number;
      inputMode?: "numeric" | "tel";
      placeholder?: string;
    },
  ) => (
    <AuthField
      name={field}
      star
      label={props.label}
      type={props.type}
      autoComplete={props.autoComplete}
      value={form[field]}
      onChange={(event: ChangeEvent<HTMLInputElement>) => change(field, event.target.value)}
      onPhoneChange={field === "phone" ? (val) => change(field, val) : undefined}
      hint={props.hint}
      error={field === "phone" && form.phone === "+7" ? t("errors.phone_format") : fieldError(field) && t(`errors.${fieldError(field)}`)}
      inputProps={{
        maxLength: props.max,
        inputMode: props.inputMode,
        ...(props.placeholder ? { placeholder: props.placeholder } : {}),
      }}
    />
  );

  return (
    <AuthCard
      wide
      back
      title={t("title")}
      hint={t.rich("subtitle", {
        validity: (text) => <strong className="block">{text}</strong>,
      })}
    >
      <form id="auth-register-form" ref={formRef} onSubmit={onSubmit} noValidate>
        <section className="auth-form-section">
          <h2>{t("sectionCompany")}</h2>
          {/* БИН и телефон — короткая пара: на широком экране в две колонки (auth-layout.css). */}
          <div className="auth-form-pair">
            {/* Wave 2: подпись «БИН (12 цифр)» прототипа уже называет формат — подсказки «12 цифр» под полем нет. */}
            {textField("bin", { label: t("bin"), max: 12, inputMode: "numeric" })}
            {/* MAN-01 (06.12.2026): маска и запись — как у телефона компании в профиле (phone-mask.ts, MAN-11). */}
            {textField("phone", {
              label: t("phone"),
              type: "tel",
              autoComplete: "tel",
              hint: t("phoneHint"),
              max: 30,
              inputMode: "tel",
              placeholder: PHONE_MASK_PLACEHOLDER,
            })}
          </div>
        </section>
        <section className="auth-form-section">
          <h2>{portal("account")}</h2>
          {textField("email", {
            label: t("email"),
            type: "email",
            autoComplete: "email",
            hint: t("emailHint"),
            max: 254,
          })}
          {serverCode === "email_exists" && (
            <AuthLink href={passwordResetUrl("/", locale)} label={t("recoverAccount")} />
          )}
          {textField("heardAboutUs", { label: t("heardAboutUs"), max: 500 })}
        </section>
        <section className="auth-form-section">
          <h2>{t("sectionConsents")}</h2>
          <Consent
            name="acceptPlatformTerms"
            label={t("acceptPlatformTerms")}
            checked={form.acceptPlatformTerms}
            onCheckedChange={tick("acceptPlatformTerms")}
            error={fieldError("acceptPlatformTerms") && t(`errors.${fieldError("acceptPlatformTerms")}`)}
            legalText={{ title: legal("terms.title"), body: legal("terms.body") }}
          />
          <Consent
            name="acceptPersonalData"
            label={t("acceptPersonalData")}
            checked={form.acceptPersonalData}
            onCheckedChange={tick("acceptPersonalData")}
            error={fieldError("acceptPersonalData") && t(`errors.${fieldError("acceptPersonalData")}`)}
            legalText={{ title: legal("privacy.title"), body: legal("privacy.body") }}
          />
          {nda ? (
            <Consent
              name="acceptNda"
              label={t("acceptNda", { version: format.number(nda.version) })}
              hint={t("ndaHint")}
              checked={ndaAccepted}
              onCheckedChange={(checked) => {
                setForm((current) => ({ ...current, ndaVersion: checked ? nda.version : null }));
                setErrors((current) => ({ ...current, acceptNda: undefined }));
              }}
              error={fieldError("acceptNda") && t(`errors.${fieldError("acceptNda")}`)}
              legalText={{ title: legal("nda.title", { version: format.number(nda.version) }), body: nda.body }}
            />
          ) : null}
          {termsAlert}
          {!nda && !terms.isError && (
            <div id={TERMS_STATUS} className="auth-strength" role="status">
              <span>{common("loading")}</span>
            </div>
          )}
        </section>
        {showSubmitError && <AuthError id="auth-register-error">{registrationError}</AuthError>}
        <AuthSubmit
          label={cooldown.seconds > 0 ? t("resendIn", { seconds: format.number(cooldown.seconds) }) : t("submit")}
          pending={submit.isPending}
          disabled={cooldown.seconds > 0 || !nda}
          // Без текста NDA отправить нельзя: причина — сообщение на месте галочки NDA.
          describedBy={nda ? undefined : TERMS_STATUS}
        />
      </form>
      <div className="auth-entry-links">
        <div>
          <span>{t("alreadyRegistered")}</span>
          <AuthLink to="/login" label={common("signIn")} />
        </div>
      </div>
    </AuthCard>
  );
}
