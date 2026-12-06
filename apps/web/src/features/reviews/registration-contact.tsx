import type { ReviewWorkbench } from "@imbc/contracts";
import { useTranslations } from "use-intl";

import { formatPhone } from "@/portal/ui/validate";

/**
 * MAN-01 (решение владельца 06.12.2026), раздел «Вне объёма»: IMBC проверяет заявителя звонком. В шапке рассмотрения —
 * телефон из заявки (ссылка `tel:` в E.164) и ответ «Откуда вы узнали о платформе?». Только сотрудникам IMBC: эти
 * экраны открывает SME. Ничего не пришло (старый API, мигрированный профиль) — ничего не показывается.
 */
export function ReviewRegistrationContact({ registration }: { registration: ReviewWorkbench["registration"] }) {
  const r = useTranslations("smeReview");
  if (!registration) return null;
  return (
    <>
      {registration.phone && (
        <span data-review-registration-phone="">
          {r("registrationPhone")}{" "}
          <a className="tabular-nums font-semibold" href={`tel:${registration.phone}`}>
            {formatPhone(registration.phone)}
          </a>
        </span>
      )}
      {registration.heardAboutUs && (
        <span data-review-registration-heard="" className="whitespace-pre-wrap break-words">
          {r("registrationHeard")} <b>{registration.heardAboutUs}</b>
        </span>
      )}
    </>
  );
}
