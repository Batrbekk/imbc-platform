import { useTranslations } from "use-intl";

import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Icon } from "@/portal/ui/icon";
import { useSmallScreen } from "@/portal/ui/use-small-screen";

export type CatalogueView = "table" | "cards";

/** `toggleView` from OP-02. Phones have one dedicated card layout. */
export function CatalogueViewSwitch({ view, onChange }: { view: CatalogueView; onChange: (value: CatalogueView) => void }) {
  const t = useTranslations("portal.catalogue.view");
  const small = useSmallScreen();
  if (small) return null;
  return (
    <ToggleGroup className="view-toggle" aria-label={t("label")} value={[view]}
      onValueChange={([next]) => { if (next === "table" || next === "cards") onChange(next); }}>
      <ToggleGroupItem value="table" data-fa="catalogue-view" data-fv="table">
        <Icon name="list-bullets" />{t("table")}
      </ToggleGroupItem>
      <ToggleGroupItem value="cards" data-fa="catalogue-view" data-fv="cards">
        <Icon name="squares-four" />{t("cards")}
      </ToggleGroupItem>
    </ToggleGroup>
  );
}
