import { useTranslations } from "use-intl";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Field } from "@/portal/ui/field";
import type { useInspectionSites } from "./site-choice";

type Sites = ReturnType<typeof useInspectionSites>;

/** «Город, адрес» площадки — тот же порядок, что в профиле (P2-08, MAN-11). */
function siteName(site: Sites["list"][number]): string {
  return [site.city, site.address].filter(Boolean).join(", ");
}

/**
 * P2-07 (QA 02.12.2026): площадка обследования выбирается компонентом UI Kit (shadcn `select` на Base UI), а не
 * нативным `<select>`: тот же вид в окне на компьютере и в нижней панели на телефоне, выбор мышью и клавиатурой
 * (стрелки, Enter, Escape закрывает только список). Единственная площадка выбрана сразу (`useInspectionSites`).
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
  const items = state.list.map((site) => ({ value: state.key(site), label: siteName(site) || t("unknown") }));
  const value = state.selected ? state.key(state.selected) : null;
  return (
    <Field id="inspection-request-site" label={t("site")}>
      <Select
        items={[{ value: null, label: t("choose") }, ...items]}
        value={value}
        disabled={locked}
        onValueChange={(next) => {
          if (typeof next === "string") state.set(next);
        }}
      >
        <SelectTrigger id="inspection-request-site" className="w-full">
          <SelectValue>{items.find((item) => item.value === value)?.label ?? t("choose")}</SelectValue>
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}
