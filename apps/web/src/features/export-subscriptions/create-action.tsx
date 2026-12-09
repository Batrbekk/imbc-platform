import { catalogFilterSchema, type ExportSubscriptionIdentity, type PortalExportSelection } from "@imbc/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { useTranslations } from "use-intl";
import { handOffCatalogueSelection } from "./catalogue-draft";
import { meKey, type Me } from "@/lib/session";
import { Button } from "@/portal/ui/button";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { ownerScope, subscriptionsPath } from "./api";

/** The catalogue and Subscriptions open the same operator form. Only the initial selection differs. */
export function CreateSubscriptionAction({
  scope,
  currentSearch,
  authorityCurrent,
  trigger = "default",
}: {
  scope: ExportSubscriptionIdentity;
  currentSearch: string;
  authorityCurrent: boolean;
  trigger?: "default" | "portal";
}) {
  const t = useTranslations("exportSubscriptions"),
    portal = useTranslations("portal.catalogue");
  const client = useQueryClient(),
    navigate = useNavigate(),
    small = useSmallScreen();
  // P1-07: подписка сохраняет текущий поиск целиком — Tier 3, AGAR и «Проверка Adata» в том числе (OPR-15).
  const source = catalogFilterSchema.safeParse(Object.fromEntries(new URLSearchParams(currentSearch)));
  function open() {
    if (!authorityCurrent || (small && trigger!=="portal") || !source.success) return;
    const me = client.getQueryData<Me>(meKey),
      owner = ownerScope(me);
    if (
      !me ||
      me.gates.initialNdaRequired ||
      owner?.expectedAccountId !== scope.expectedAccountId ||
      owner.expectedOrganizationId !== scope.expectedOrganizationId
    )
      return;
    const filters: PortalExportSelection & {register?: string; page?: number; pageSize?: number; dir?: string} = { ...source.data };
    delete filters.register;
    delete filters.page;
    delete filters.pageSize;
    // OP-02: порядок показа каталога не входит в подписку — файл от него не зависит, а прежняя версия приложения (NFR-06)
    // знает только прежние значения `sort`.
    delete filters.dir;
    filters.sort = "name";
    void navigate(subscriptionsPath, { state: { subscriptionDraft: handOffCatalogueSelection(client, scope, filters) } });
  }
  return authorityCurrent ? (
    <Button icon="calendar-blank" label={trigger === "portal" ? portal("subscribe") : t("subscribe")}
      data-fa="catalogue-subscribe" data-mobile-desktop-only={trigger==="portal"?undefined:""} disabled={(small && trigger!=="portal") || !source.success} onClick={open} />
  ) : null;
}
