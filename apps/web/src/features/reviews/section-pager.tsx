import { useTranslations } from "use-intl";
import { Button } from "@/portal/ui/button";
import { useFormat } from "@/i18n/format";

export function ReviewSectionPager({ index, total, previous, next }: {
  index: number; total: number; previous?: () => void; next?: () => void;
}) {
  const t = useTranslations("smeReview"), format = useFormat();
  return (
    <nav className="review-section-actions" aria-label={t("navigation")}>
      <Button small label={t("previous")} icon="caret-left" disabled={!previous} onClick={previous} />
      <span>{t("page", { current: format.number(index + 1), total: format.number(total) })}</span>
      <Button small label={t("next")} icon="caret-right" disabled={!next} onClick={next} />
    </nav>
  );
}
