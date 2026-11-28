import { can, catalogDownloadContext, type Role } from "@imbc/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { LinkIcon } from "lucide-react";
import { type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { toast } from "sonner";
import { useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { Button, buttonVariants } from "@/components/ui/button";
import { CatalogDownloadAction } from "@/features/catalog-downloads/actions";
import { useCatalogSessionInvalidated } from "@/features/catalog-downloads/session-proof";
import { ownerKey, ownerScope, subscriptionsPath } from "@/features/export-subscriptions/api";
import { CreateSubscriptionAction } from "@/features/export-subscriptions/create-action";
import { useFormat } from "@/i18n/format";
import { ApiError } from "@/lib/api";
import { meKey, useMe, type Me } from "@/lib/session";
import { ErrorState } from "@/portal/ui/error-state";
import { PortalPageTitle } from "@/portal/ui/page-title";

import { useCatalogueLabels } from "./catalogue-labels";
import { CatalogueTable } from "./catalogue-table";
import { CatalogueToolbar } from "./catalogue-toolbar";
import { useCatalogueSearch } from "./use-catalogue-search";

/** Рамка экрана OP-02: единственный `PageTitle` и шапка в любом состоянии страницы, в том числе до подтверждения сеанса. */
function CatalogueFrame({ subtitle, actions, children }: { subtitle?: string; actions?: ReactNode; children?: ReactNode }) {
  const portal = useTranslations("portal.catalogue");
  return (
    <section data-screen="OP-02" className="space-y-5">
      <PageTitle title={portal("title")} />
      <PortalPageTitle title={portal("title")} subtitle={subtitle} actions={actions} />
      {children}
    </section>
  );
}

/** OP-02: гейты сеанса — как у прежнего `CatalogView`; результаты — в `CatalogueWorkspace` с ключом по владельцу. */
export function CataloguePage() {
  const t = useTranslations("common");
  const client = useQueryClient();
  const me = useMe({ revalidateSensitiveView: true });
  const invalidated = useCatalogSessionInvalidated(client);
  const session = me.data;
  if (me.error instanceof ApiError && [401, 403].includes(me.error.status))
    return <CatalogueFrame><p role="alert">{t("error")}</p></CatalogueFrame>;
  if (!session)
    return <CatalogueFrame>{me.isError ? <p role="alert">{t("error")}</p> : <p role="status">{t("loading")}</p>}</CatalogueFrame>;
  if (!session.gates.mfa || !session.gates.responsibility || session.gates.initialNdaRequired)
    return <CatalogueFrame><p role="alert">{t("error")}</p></CatalogueFrame>;
  const { role, organizationType } = session.user;
  if (!can(role, "catalog.search") || organizationType !== (role === "operator" || role === "observer" ? role : "imbc"))
    return <CatalogueFrame><p role="alert">{t("error")}</p></CatalogueFrame>;
  const identity = catalogDownloadContext(session.user);
  // Preserve same-owner write intent through a transient Me check; each new proof rereads private data.
  const authority = me.isSuccess && me.fetchStatus === "idle" && !invalidated;
  const proof = client.getQueryState(meKey)?.dataUpdateCount ?? 0;
  return <CatalogueWorkspace key={identity} identity={identity} session={session} refresh={me.refetch}
    authority={authority} sessionError={(me.isError || invalidated) && me.fetchStatus === "idle"} proof={proof} />;
}

function CatalogueWorkspace({ identity, session, refresh, authority, sessionError, proof }: {
  identity: string; session: Me; refresh: () => Promise<unknown>;
  authority: boolean; sessionError: boolean; proof: number;
}) {
  const t = useTranslations("catalog");
  const portal = useTranslations("portal.catalogue");
  const filterText = useTranslations("catalog.filters");
  const common = useTranslations("common");
  const tSubscriptions = useTranslations("exportSubscriptions");
  const format = useFormat();
  const { pathname, search: locationSearch } = useLocation();
  const subscriptionOwner = ownerScope(session);
  const role: Role = session.user.role;
  const search = useCatalogueSearch({ identity, proof, authority });
  const { filters, set, reset, query, shown, valid, pageSize, result, ready, requestAuthority } = search;
  const labels = useCatalogueLabels(requestAuthority, role, authority);

  const rows = result.isError ? undefined : result.data;

  const copyLink = async () => {
    try {
      // Адрес строит URL, как и сам браузер: абсолютный, не-ASCII символы закодированы (OPR-05).
      await navigator.clipboard.writeText(new URL(pathname + shown, window.location.origin).href);
      toast.success(t("linkCopied"));
    } catch {
      // Буфер обмена недоступен (нет разрешения, не HTTPS): сообщение вместо необработанной ошибки.
      toast.error(t("linkCopyFailed"));
    }
  };

  // До задачи 6 шапка держит прежние действия: ссылка, выгрузка, подписки.
  const actions = (
    <>
      {authority && (
        <Button variant="outline" onClick={copyLink} disabled={!valid}>
          <LinkIcon />
          {t("copyLink")}
        </Button>
      )}
      {/* На телефоне выгрузка и подписка скрыты стилем прототипа (`[data-mobile-desktop-only]`, NFR-14); `contents` не меняет раскладку шапки. */}
      {authority && (
        <div className="contents" data-mobile-desktop-only="">
          <CatalogDownloadAction kind="catalog" me={session} target={query} ready={ready} />
        </div>
      )}
      {subscriptionOwner && <>
        {/* Keep mutation state and its operation key while Me is unresolved; this action renders nothing then. */}
        <div className="contents" data-mobile-desktop-only="">
          <CreateSubscriptionAction key={JSON.stringify(ownerKey(subscriptionOwner))}
            scope={subscriptionOwner} currentSearch={shown} refresh={refresh} authorityCurrent={authority} />
        </div>
        {authority && <Link className={cn(buttonVariants({ variant: "ghost" }))} to={subscriptionsPath}>
          {tSubscriptions("title")}
        </Link>}
      </>}
    </>
  );

  return (
    <CatalogueFrame
      subtitle={authority && rows && valid ? portal("subtitle", { count: rows.total, total: format.number(rows.total) }) : undefined}
      actions={actions}
    >
      {!authority && (sessionError ? (
        <ErrorState title={common("error")} onRetry={() => void refresh()} />
      ) : <p role="status">{common("loading")}</p>)}
      {authority && <CatalogueToolbar search={search} labels={labels} />}
      {authority && !valid && (
        <p role="alert" className="text-sm text-destructive">
          {filterText("invalid")}
        </p>
      )}

      {authority && valid && (
        <div className={cn(result.isFetching && "opacity-70 transition-opacity")}>
          <CatalogueTable
            data={rows}
            error={result.isError}
            onRetry={() => void result.refetch()}
            search={locationSearch}
            labels={labels}
            role={role}
            sort={filters.sort}
            onSort={(sort) => set({ sort })}
            page={filters.page}
            pageSize={pageSize}
            onPage={(page) => set({ page })}
            onPageSize={(size) => set({ pageSize: size })}
            onReset={reset}
          />
        </div>
      )}
    </CatalogueFrame>
  );
}
