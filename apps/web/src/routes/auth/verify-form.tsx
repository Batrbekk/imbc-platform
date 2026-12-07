import { useMutation, useQueryClient } from "@tanstack/react-query";
import { REGEXP_ONLY_DIGITS } from "input-otp";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useTranslations } from "use-intl";

import { SessionStatus } from "@/components/auth/session-status";
import { InputOTP, InputOTPGroup, InputOTPSeparator, InputOTPSlot } from "@/components/ui/input-otp";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { signInDestination } from "@/lib/auth-navigation";
import { authDestination, meKey, useMe, type Me } from "@/lib/session";
import { useCooldown } from "@/lib/use-cooldown";
import { AuthSubmit } from "@/portal/auth/auth-parts";
import { Icon } from "@/portal/ui/icon";

/**
 * `codeActive` (AUTH-03): with `too_soon`, whether this sign-in already holds a valid code. A code is
 * bound to the sign-in that requested it; after a second sign-in within a minute the earlier e-mail
 * does not work here, and the user has to wait for the countdown.
 */
type SendResult = { sent: boolean; reason?: string; retryAfter?: number; expiresAt?: string; codeActive?: boolean };

export function VerifyForm({ returnTo }: { returnTo: string }) {
  const t = useTranslations("verify");
  const format = useFormat();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const me = useMe();
  const [code, setCode] = useState("");
  const sentFor = useRef<string | null>(null);
  const cooldown = useCooldown();

  const verify = useMutation({
    mutationFn: () =>
      api<{ ok: boolean; responsibility: boolean }>("/auth/otp/verify", { method: "POST", json: { code } }),
    onSuccess: async (result) => {
      await qc.invalidateQueries({ queryKey: meKey });
      const latest = qc.getQueryData<Me>(meKey);
      const target = latest ? authDestination(latest, returnTo) : returnTo;
      const next = latest?.gates.mfa
        ? signInDestination(latest, returnTo)
        : result.responsibility ? target : `/auth/responsibility?returnTo=${encodeURIComponent(target)}`;
      void navigate(next, { replace: true });
    },
  });
  const send = useMutation({
    mutationFn: () => api<SendResult>("/auth/otp/send", { method: "POST" }),
    onSuccess: (result) => {
      if (result.reason === "not_required") {
        void qc.invalidateQueries({ queryKey: meKey });
        return;
      }
      cooldown.start(result.retryAfter ?? 60);
      if (result.sent || result.reason === "development_code") {
        setCode("");
        verify.reset();
      }
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 429) cooldown.start(error.retryAfter ?? 60);
    },
  });
  const sendCode = send.mutate;

  useEffect(() => {
    if (me.error instanceof ApiError && me.error.status === 401) {
      void navigate(`/login?error=session_expired&returnTo=${encodeURIComponent(returnTo)}`, { replace: true });
    } else if (me.data?.gates.mfa) {
      void navigate(signInDestination(me.data, returnTo), { replace: true });
    } else if (me.data && sentFor.current !== me.data.user.id) {
      sentFor.current = me.data.user.id;
      sendCode();
    }
  }, [me.data, me.error, returnTo, navigate, sendCode]);

  const errorCode = verify.error instanceof ApiError ? verify.error.code : undefined;
  const sessionExpired =
    (send.error instanceof ApiError && send.error.status === 401) ||
    (verify.error instanceof ApiError && verify.error.status === 401);
  useEffect(() => {
    if (sessionExpired)
      void navigate(`/login?error=session_expired&returnTo=${encodeURIComponent(returnTo)}`, { replace: true });
  }, [sessionExpired, returnTo, navigate]);

  if (!me.data || me.data.gates.mfa) {
    return (
      <SessionStatus
        error={me.isError && !(me.error instanceof ApiError && me.error.status === 401)}
        retry={() => void me.refetch()}
      />
    );
  }

  const verifyMessage =
    errorCode === "otp_locked"
      ? t("locked")
      : errorCode === "otp_expired"
        ? t("expired")
        : errorCode === "otp_invalid"
          ? t("invalid")
          : t("verifyError");
  const developmentCode = me.data.otpDelivery === "development_code";
  // Последний ответ отправки: у этого входа кода нет (его запросил другой вход меньше минуты назад).
  const noCodeForThisSignIn =
    !send.isPending && !send.isError && send.data?.reason === "too_soon" && send.data.codeActive === false;
  // P1-12 (wave 2, the first `HTTP 400` on otp/verify): a code typed before this sign-in holds one is refused with
  // `otp_expired` — while the first send is still in flight (the fixed test code 000000 is typed at once), during a
  // resend (the new code consumes the old one), or after a second sign-in within a minute (`codeActive: false`, the
  // earlier e-mail belongs to the other sign-in). The form waits for a code of this sign-in instead of sending it.
  const awaitingCode = send.isIdle || send.isPending || noCodeForThisSignIn;
  const sendMessage =
    send.error instanceof ApiError && send.error.status === 429
      ? t(developmentCode ? "developmentTooSoon" : "tooSoon")
      : t(developmentCode ? "developmentSendError" : "sendError");

  const canVerify = code.length === 6 && !verify.isPending && !awaitingCode
    && errorCode !== "otp_locked" && errorCode !== "otp_expired";
  return (
    <>
      <div className="auth-record" aria-live="polite">
        <h3>
          <Icon name="envelope-simple" />
          {me.data.user.email}
        </h3>
        <p>
          {developmentCode
            ? // AUTH-03: у тестовой учётки код тоже привязан к входу. Повторный вход меньше чем через минуту кода
              // не получил (`too_soon`, `codeActive: false`) — сказать сразу, а не после «Код устарел» на 000000.
              noCodeForThisSignIn
              ? cooldown.seconds > 0
                ? t("developmentSentElsewhereWait", { seconds: format.number(cooldown.seconds) })
                : t("developmentSentElsewhere")
              : t("developmentCode")
            : send.isPending
              ? t("sending")
              : send.isError
                ? t("notSent")
                : send.data?.sent
                  ? t("sent")
                  : send.data?.reason === "too_soon"
                    ? noCodeForThisSignIn
                      ? cooldown.seconds > 0
                        ? t("sentElsewhereWait", { seconds: format.number(cooldown.seconds) })
                        : t("sentElsewhere")
                      : t("alreadyRequested")
                    : t("preparing")}
        </p>
      </div>
      {send.isError && (
        <p className="auth-error" role="alert">
          {sendMessage}
        </p>
      )}
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (canVerify) verify.mutate();
        }}
      >
        <div className="form-field auth-field">
          <div className="auth-field-caption"><label htmlFor="auth-code">{t("codeLabel")}</label></div>
          <InputOTP
            id="auth-code"
            name="code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            required
            maxLength={6}
            pattern={REGEXP_ONLY_DIGITS}
            pasteTransformer={(text) => text.replace(/[\s-]/g, "")}
            value={code}
            onChange={setCode}
            aria-describedby="auth-code-hint auth-code-error"
            aria-invalid={verify.isError || undefined}
            containerClassName="auth-code-slots"
          >
            <InputOTPGroup aria-hidden="true">
              {[0, 1, 2].map((index) => <InputOTPSlot key={index} index={index} />)}
            </InputOTPGroup>
            <InputOTPSeparator aria-hidden="true" />
            <InputOTPGroup aria-hidden="true">
              {[3, 4, 5].map((index) => <InputOTPSlot key={index} index={index} />)}
            </InputOTPGroup>
          </InputOTP>
          <div className="auth-strength" id="auth-code-hint"><span>{t("expiryHint")}</span></div>
          <p className="auth-error" id="auth-code-error" role="alert">{verify.isError && verifyMessage}</p>
        </div>
        <AuthSubmit
          label={t("button")}
          pending={verify.isPending}
          disabled={!canVerify}
        />
      </form>
      <button
        type="button"
        className="button button--secondary auth-submit"
        onClick={() => send.mutate()}
        disabled={send.isPending || cooldown.seconds > 0}
        aria-busy={send.isPending ? "true" : undefined}
      >
        <span>
          {cooldown.seconds > 0
            ? t(developmentCode ? "developmentResendIn" : "resendIn", {
                seconds: format.number(cooldown.seconds),
                // `{time}` таймера `auth.twoFactorCountdown` прототипа — минуты и секунды (0:45).
                time: `${Math.floor(cooldown.seconds / 60)}:${String(cooldown.seconds % 60).padStart(2, "0")}`,
              })
            : t(developmentCode ? "developmentResend" : "resend")}
        </span>
      </button>
      {!developmentCode && <p>{t("deliveryHint")}</p>}
      <p>{t("trust")}</p>
    </>
  );
}
