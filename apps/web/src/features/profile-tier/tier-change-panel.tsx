// «Изменить Tier» (прототип `js/roles/sme.js manageStatus` через `formPanel`): панель с радио Tier 1/2/3,
// над заголовком — название компании, «Отмена» и «Сохранить». Решение владельца 30.11.2026: уровень компании
// выбирает эксперт IMBC; право `tier.edit` и аудит проверяет сервер (GEN-08), интерфейс только прячет пункт.
import { PROFILE_TIERS, type ProfileTier, type ProfileTierChangeResult } from "@imbc/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { ApiError } from "@/lib/api";
import { Button } from "@/portal/ui/button";
import { Field } from "@/portal/ui/field";
import { Panel } from "@/portal/ui/panel";
import { toast } from "@/portal/ui/toast-store";
import { useSmallScreen } from "@/portal/ui/use-small-screen";

import { changeProfileTier } from "./api";

export type TierChangePanelProps = {
  open: boolean;
  profileId: string;
  /** Название компании — eyebrow панели, как `{eyebrow: c.name}` в прототипе. */
  companyName: string;
  /** Текущий уровень; без значения отмечен Tier 1 (`c.tier || 'Tier 1'`). */
  current: ProfileTier | null;
  /** Действует обследование площадки: показываем это независимо от выбранного уровня (подсказка тестировщику, РЗ-02). */
  surveyed?: boolean | null;
  onClose: () => void;
  onSaved?: (result: ProfileTierChangeResult) => void;
};

/**
 * Панель «Изменить Tier» для эксперта IMBC. Подключается в меню ⋯ строки каталога и в «Панель специалиста IMBC»
 * страницы компании. На телефоне не показывается (в прототипе `formPanel` без `allowMobile`).
 */
export function TierChangePanel({ open, ...props }: TierChangePanelProps) {
  const small = useSmallScreen();
  return open && !small ? <TierChangeForm {...props} /> : null;
}

function TierChangeForm({ profileId, companyName, current, surveyed, onClose, onSaved }: Omit<TierChangePanelProps, "open">) {
  const t = useTranslations("smeTier");
  const label = useTranslations("portal.catalogue.tier");
  const client = useQueryClient();
  const [tier, setTier] = useState<ProfileTier>(current ?? "tier_1");
  const save = useMutation({
    mutationFn: (value: ProfileTier) => changeProfileTier(profileId, value),
    retry: false,
    onSuccess: (result) => {
      // Каталог, обзор и страница компании перечитывают уровень с сервера.
      void client.invalidateQueries({ queryKey: ["catalog"] });
      void client.invalidateQueries({ queryKey: ["company"] });
      toast(t("saved"), { type: "success" });
      onSaved?.(result);
      onClose();
    },
  });
  const error = save.error instanceof ApiError && save.error.status === 403 ? t("forbidden") : save.isError ? t("failed") : "";
  const formId = "sme-tierManage-form";
  return (
    <Panel
      open
      title={t("title")}
      icon="pencil-simple"
      kind="sme-tierManage"
      eyebrow={companyName}
      dirty={false}
      onClose={() => {
        if (!save.isPending) onClose();
      }}
      footer={
        <>
          <Button label={t("cancel")} data-fa="close-panel" disabled={save.isPending} />
          <Button
            primary
            type="submit"
            form={formId}
            data-fa="sme-submit"
            data-fv={formId}
            disabled={save.isPending}
            aria-busy={save.isPending || undefined}
            label={save.isPending ? t("saving") : t("save")}
          />
        </>
      }
    >
      <form
        noValidate
        className="sme-form"
        id={formId}
        onSubmit={(event) => {
          event.preventDefault();
          if (!save.isPending) save.mutate(tier);
        }}
      >
        <Field label={t("field")} hint={surveyed ? t("siteSurveyed") : undefined}>
          <div className="sme-radios" role="radiogroup" aria-label={t("field")}>
            {PROFILE_TIERS.map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name="tier"
                  value={value}
                  checked={tier === value}
                  disabled={save.isPending}
                  onChange={() => setTier(value)}
                />
                {label(value)}
              </label>
            ))}
          </div>
        </Field>
        <p data-form-error="" className="sme-error" role="alert">
          {error}
        </p>
      </form>
    </Panel>
  );
}
