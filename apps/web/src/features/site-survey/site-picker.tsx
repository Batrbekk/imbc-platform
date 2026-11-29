import { useTranslations } from "use-intl";
import { Field, inputClass } from "@/portal/ui/field";
import type { useInspectionSites } from "./site-choice";
export function InspectionSitePicker({
  state,
  locked = false,
}: {
  state: ReturnType<typeof useInspectionSites>;
  locked?: boolean;
}) {
  const t = useTranslations("smeField"),
    c = useTranslations("common");
  if (state.failed) return <p role="alert">{c("error")}</p>;
  if (state.pending) return <p role="status">{c("loading")}</p>;
  if (!state.list.length) return <p role="status">{t("noSites")}</p>;
  if (locked && state.selected)
    return (
      <p>
        {t("site")}: {[state.selected.address, state.selected.city].filter(Boolean).join(", ") || t("unknown")}
      </p>
    );
  return (
    <Field id="inspection-request-site" label={t("site")}>
      <select
        id="inspection-request-site"
        className={inputClass}
        value={state.selected ? state.key(state.selected) : ""}
        onChange={(e) => state.set(e.currentTarget.value)}
        disabled={locked}
      >
        <option value="" disabled>
          {t("choose")}
        </option>
        {state.list.map((s) => (
          <option value={state.key(s)} key={state.key(s)}>
            {[s.address, s.city].filter(Boolean).join(", ") || t("unknown")}
          </option>
        ))}
      </select>
    </Field>
  );
}
