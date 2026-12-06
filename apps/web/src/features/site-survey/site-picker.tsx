import { useTranslations } from "use-intl";
import { Choice } from "@/portal/ui/choice";
import { Field } from "@/portal/ui/field";
import type { useInspectionSites } from "./site-choice";

type Sites = ReturnType<typeof useInspectionSites>;

/** «Город, адрес» площадки — тот же порядок, что в профиле (P2-08, MAN-11). */
function siteName(site: Sites["list"][number]): string {
  return [site.city, site.address].filter(Boolean).join(", ");
}

/**
 * P2-07 (QA 02.12.2026): площадка обследования выбирается не нативным `<select>`, а общим `Choice` портала — тем же,
 * что у SME в «Обследовании» (`survey-field.tsx`): мышью и клавиатурой, Escape закрывает только список.
 * SYS-01: его поповер учитывает закреплённый подвал окна и не перекрывает «Отмена / Отправить запрос»
 * (раньше список shadcn `select` ложился на кнопки). Единственная площадка выбрана сразу (`useInspectionSites`).
 */
export function InspectionSitePicker({ state, locked = false }: { state: Sites; locked?: boolean }) {
  const t = useTranslations("smeField"),
    c = useTranslations("common");
  if (state.failed) return <p role="alert">{c("error")}</p>;
  if (state.pending) return <p role="status">{c("loading")}</p>;
  if (!state.list.length) return <p role="status">{t("noSites")}</p>;
  if (locked && state.selected)
    return (
      <p>
        {t("site")}: {siteName(state.selected) || t("unknown")}
      </p>
    );
  const options = state.list.map((site) => ({ value: state.key(site), label: siteName(site) || t("unknown") }));
  return (
    <Field id="inspection-request-site" label={t("site")}>
      <Choice
        id="inspection-request-site"
        ariaLabel={t("site")}
        placeholder={t("choose")}
        value={state.selected ? state.key(state.selected) : ""}
        options={options}
        onChange={(next) => state.set(next)}
        fieldPopover
      />
    </Field>
  );
}
