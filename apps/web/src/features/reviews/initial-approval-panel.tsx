// «Одобрить и опубликовать» первичной анкеты (прототип `js/sme-profile-review.js decision(true)` без режима правок):
// панель `sme-review-decision` с выбором «Начальный уровень Tier *» (Tier 1/2/3, по умолчанию Tier 1).
// Решение владельца 30.11.2026: уровень выбирает эксперт вместо вычисления по IMBC-19…21; сервер пишет его в аудит.
import { PROFILE_TIERS, type ProfileTier } from "@imbc/contracts";
import { type ReactNode, useState } from "react";
import { useTranslations } from "use-intl";

import { Button } from "@/portal/ui/button";
import { Panel } from "@/portal/ui/panel";

export function InitialApprovalPanel({
  open,
  pending,
  disabled,
  error,
  onCancel,
  onSubmit,
}: {
  open: boolean;
  pending: boolean;
  /** Отправить нельзя (несохранённые решения, изменилась проверка): кнопка недоступна, как в прежнем окне. */
  disabled: boolean;
  /** Ошибка отправки — показывается в панели. */
  error?: ReactNode;
  onCancel: () => void;
  onSubmit: (tier: ProfileTier) => void;
}) {
  return open ? <ApprovalForm pending={pending} disabled={disabled} error={error} onCancel={onCancel} onSubmit={onSubmit} /> : null;
}

function ApprovalForm({
  pending,
  disabled,
  error,
  onCancel,
  onSubmit,
}: {
  pending: boolean;
  disabled: boolean;
  error?: ReactNode;
  onCancel: () => void;
  onSubmit: (tier: ProfileTier) => void;
}) {
  const r = useTranslations("smeReview"),
    t = useTranslations("reviewWorkflow"),
    label = useTranslations("portal.catalogue.tier"),
    // Как в прототипе: `m('cancel')` анкеты производителя — «Отменить изменения».
    editor = useTranslations("profileEditor");
  const [tier, setTier] = useState<ProfileTier>("tier_1");
  return (
    <Panel
      open
      title={r("publish")}
      icon="seal-check"
      kind="sme-review-decision"
      dirty={false}
      onClose={() => {
        if (!pending) onCancel();
      }}
      footer={
        <>
          <Button label={editor("cancel")} data-fa="close-panel" disabled={pending} />
          <Button
            primary
            type="submit"
            form="sme-review-decision"
            disabled={pending || disabled}
            aria-busy={pending || undefined}
            label={pending ? t("submitting") : r("publish")}
          />
        </>
      }
    >
      <form
        id="sme-review-decision"
        className="mfr-stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (!pending && !disabled) onSubmit(tier);
        }}
      >
        {/* REV-07: что произойдёт после отправки — подсказка из прежнего окна подтверждения. */}
        <p className="section-subtitle">{t("confirmText.initial_approve", { sections: "—" })}</p>
        <fieldset>
          <legend className="text-sm font-medium">{r("tier")} *</legend>
          <div className="radio-group mt-2">
            {PROFILE_TIERS.map((value) => (
              <label key={value} className="subscription-radio">
                <input
                  type="radio"
                  name="tier"
                  value={value}
                  checked={tier === value}
                  disabled={pending}
                  onChange={() => setTier(value)}
                />
                {label(value)}
              </label>
            ))}
          </div>
        </fieldset>
        {error}
      </form>
    </Panel>
  );
}
