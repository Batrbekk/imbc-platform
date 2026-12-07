import { Button } from "@/portal/ui/button";
import { useFormat } from "@/i18n/format";
import { useTranslations } from "use-intl";
export function Paging({
  offset,
  total,
  disabled,
  change,
}: {
  offset: number;
  total: number;
  disabled?: boolean;
  change: (offset: number) => void;
}) {
  const t = useTranslations("agarCdp"),
    format = useFormat();
  // B-35 (SYS-05): no records — no pager at all (the empty state says it); one page — only the count, no dead arrows.
  if (!total) return null;
  const single = offset === 0 && total <= 25;
  return (
    <nav className="flex flex-wrap items-center gap-2" aria-label={t("pagination")}>
      {single ? null : <Button
        small
        icon="caret-left"
        label={t("previous")}
        disabled={disabled || offset === 0}
        onClick={() => change(Math.max(0, offset - 25))}
      />}
      <span className="text-sm text-muted-foreground">
        {t("count", {
          total: format.number(total),
          from: format.number(total ? Math.min(offset + 1, total) : 0),
          to: format.number(Math.min(offset + 25, total)),
        })}
      </span>
      {single ? null : <Button
        small
        label={t("next")}
        disabled={disabled || offset + 25 >= total}
        onClick={() => change(offset + 25)}
      />}
    </nav>
  );
}
