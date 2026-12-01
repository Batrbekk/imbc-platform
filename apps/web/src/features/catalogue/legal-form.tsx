// Delta v1.4 (MAN-06, OPR-06): короткая форма собственности рядом с названием — ТОО / ЖШС / LLP по языку интерфейса.
import type { LegalFormCode } from "@imbc/contracts";
import { useTranslations } from "use-intl";

import { Badge } from "@/portal/ui/badge";

import { useLegalFormLabel } from "./legal-form-label";

/** Текст колонки «Форма»: без формы — ничего (неизвестную форму не угадываем). */
export function LegalFormText({ code, className = "" }: { code: LegalFormCode | null | undefined; className?: string }) {
  const t = useTranslations("portal.catalogue");
  const label = useLegalFormLabel(code);
  return label ? (
    <span className={`whitespace-nowrap ${className}`} title={t("legalFormHint", { form: label })} data-legal-form={code}>
      {label}
    </span>
  ) : null;
}

/** Плашка формы в шапке профиля. */
export function LegalFormBadge({ code }: { code: LegalFormCode | null | undefined }) {
  const label = useLegalFormLabel(code);
  return label ? <span data-legal-form={code}><Badge label={label} tone="neutral" /></span> : null;
}
