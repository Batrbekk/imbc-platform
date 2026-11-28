import { useTranslations } from "use-intl";

import { GhostButton } from "./button";
import { toast } from "./toast-store";

/**
 * `F.copy` (js/ui.js): `navigator.clipboard.writeText`, при отказе — `textarea` и `execCommand('copy')`;
 * тост «Значение скопировано» или ошибка «Не удалось скопировать значение».
 * Хук живёт рядом с `CopyValue`; правка файла перезагрузит страницу целиком.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useCopyValue(): (text: string) => Promise<void> {
  const t = useTranslations("portal.ui");
  return async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(t("valueCopied"));
    } catch {
      const field = document.createElement("textarea");
      field.value = text;
      field.style.cssText = "position:fixed;left:-9999px";
      document.body.append(field);
      field.select();
      let copied = false;
      try {
        copied = document.execCommand("copy");
      } catch {
        copied = false;
      }
      field.remove();
      toast(copied ? t("valueCopied") : t("copyFailed"), { type: copied ? "success" : "error" });
    }
  };
}

/**
 * `copy()` из shared-views.js: значение и кнопка «копировать»; без значения — прочерк `.catalogue-missing`.
 * `copyLabel` — готовая подпись кнопки («Скопировать БИН»), её передаёт вызывающий.
 */
export function CopyValue({ value, copyLabel }: { value: string | null; copyLabel: string }) {
  const copy = useCopyValue();
  if (!value) return <span className="catalogue-missing text-xs font-normal text-slate-400">—</span>;
  return (
    <span className="inline-flex items-center gap-1 min-w-0">
      <span className="text-xs text-slate-500 tabular-nums break-all">{value}</span>
      <GhostButton icon="copy" data-fa="copy" data-fv={value} label={copyLabel} onClick={() => void copy(value)} />
    </span>
  );
}
