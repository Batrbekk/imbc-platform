import { useTranslations } from "use-intl";

import { Icon } from "@/portal/ui/icon";
import { useSmallScreen } from "@/portal/ui/use-small-screen";

export type CatalogueView = "table" | "cards";

/** `toggleView` from OP-02. Phones have one dedicated card layout. */
export function CatalogueViewSwitch({
  view,
  onChange,
}: {
  view: CatalogueView;
  onChange: (value: CatalogueView) => void;
}) {
  const t = useTranslations("portal.catalogue.view");
  const small = useSmallScreen();
  if (small) return null;
  return (
    <div className="view-toggle" role="group" aria-label={t("label")}>
      {(["table", "cards"] as const).map((mode) => (
        <button
          key={mode}
          type="button"
          aria-pressed={mode === view}
          data-fa="catalogue-view"
          data-fv={mode}
          onClick={() => onChange(mode)}
        >
          <Icon name={mode === "table" ? "list-bullets" : "squares-four"} />
          {t(mode)}
        </button>
      ))}
    </div>
  );
}
