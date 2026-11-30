import { catalogFilterSchema, type ExportSubscriptionIdentity, type PortalExportSelection } from "@imbc/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useNavigate } from "react-router";
import { useTranslations } from "use-intl";
import { ExportSelectionForm } from "@/features/portal-exports/selection-form";
import { meKey, type Me } from "@/lib/session";
import { Button } from "@/portal/ui/button";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { ownerScope, subscriptionsPath } from "./api";

/** The catalogue and Subscriptions open the same operator form. Only the initial selection differs. */
export function CreateSubscriptionAction({
  scope,
  currentSearch,
  refresh,
  authorityCurrent,
  trigger = "default",
}: {
  scope: ExportSubscriptionIdentity;
  currentSearch: string;
  refresh: () => Promise<unknown>;
  authorityCurrent: boolean;
  trigger?: "default" | "portal";
}) {
  const t = useTranslations("exportSubscriptions"),
    portal = useTranslations("portal.catalogue");
  const client = useQueryClient(),
    navigate = useNavigate(),
    small = useSmallScreen(),
    id = useId();
  const source = catalogFilterSchema.safeParse(Object.fromEntries(new URLSearchParams(currentSearch)));
  const unsupported =
    source.success &&
    (source.data.productTier3 !== undefined ||
      source.data.agarYear !== undefined ||
      source.data.agarStatus !== undefined ||
      // «Проверка Adata» (delta v1.4): плановые выгрузки этот фильтр не принимают.
      source.data.adata !== undefined);
  const [draft, setDraft] = useState<{ filters: PortalExportSelection; me: Me } | null>(null);
  function open() {
    if (!authorityCurrent || small || !source.success || unsupported) return;
    const me = client.getQueryData<Me>(meKey),
      owner = ownerScope(me);
    if (
      !me ||
      me.gates.initialNdaRequired ||
      owner?.expectedAccountId !== scope.expectedAccountId ||
      owner.expectedOrganizationId !== scope.expectedOrganizationId
    )
      return;
    const filters: PortalExportSelection & {register?: string; page?: number; pageSize?: number} = { ...source.data };
    delete filters.register;
    delete filters.page;
    delete filters.pageSize;
    setDraft({ filters, me });
  }
  return (
    <>
      {authorityCurrent && (
        <>
          <Button
            icon="calendar-blank"
            label={trigger === "portal" ? portal("subscribe") : t("subscribe")}
            data-fa="catalogue-subscribe"
            data-mobile-desktop-only=""
            disabled={small || !source.success || unsupported}
            aria-describedby={unsupported ? id : undefined}
            onClick={open}
          />
          {unsupported && (
            <small id={id} className="basis-full text-slate-600" data-mobile-desktop-only="">
              {portal("subscriptionFilterUnavailable")}
            </small>
          )}
        </>
      )}
      {draft && (
        <ExportSelectionForm
          mode="create"
          scope={scope}
          me={draft.me}
          initialFilters={draft.filters}
          visible={authorityCurrent && !small}
          onClose={() => setDraft(null)}
          onDenied={() => void refresh()}
          onAcknowledgedOutOfView={() => setDraft(null)}
          onSaved={() => {
            setDraft(null);
            void navigate(subscriptionsPath);
          }}
        />
      )}
    </>
  );
}
