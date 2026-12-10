import type { ReactNode } from "react";
import { useTranslations } from "use-intl";

/** `F.property`: подпись и значение; пустое значение заменяется на «Не указано». */
export function Property({ label, children, suffix }: { label: string; children?: ReactNode; suffix?: ReactNode }) {
  const t = useTranslations("portal.ui");
  return (
    <div>
      <div className="text-xs text-slate-500">{label}</div>
      <div className="text-[13px] font-medium text-slate-900 mt-1 break-words">{children || t("notSpecified")}{suffix}</div>
    </div>
  );
}
