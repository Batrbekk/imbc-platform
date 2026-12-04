import { can, catalogDownloadContext, type Role } from "@imbc/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { createContext, type ReactNode, use } from "react";
import { useLocation } from "react-router";
import { useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { useCatalogSessionInvalidated } from "@/features/catalog-downloads/session-proof";
import { ownerKey, ownerScope } from "@/features/export-subscriptions/api";
import { CreateSubscriptionAction } from "@/features/export-subscriptions/create-action";
import { useFormat } from "@/i18n/format";
import { ApiError } from "@/lib/api";
import { ProfileRequestProvider } from "@/features/portal-inquiries/profile-request";
import { meKey, useMe, type Me } from "@/lib/session";
import { Button } from "@/portal/ui/button";
import { ErrorState } from "@/portal/ui/error-state";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { toast } from "@/portal/ui/toast-store";

import { CatalogueExportButton } from "./catalogue-export-dialog";
import { useCatalogueLabels } from "./catalogue-labels";
import { CatalogueMenuExtras, type CatalogueMenuItems } from "./catalogue-menu-context";
import { CatalogueTable } from "./catalogue-table";
import { MobileCardSkeleton } from "@/portal/ui/mobile-cards";
import { SkeletonTable } from "@/portal/ui/skeleton";
import { useSmallScreen } from "@/portal/ui/use-small-screen";

import { CatalogueToolbar } from "./catalogue-toolbar";
import { useCatalogueSearch } from "./use-catalogue-search";

// Presentation only: retained on return from a profile, absent from search, subscriptions and exports.
const viewParser = parseAsStringLiteral(["table", "cards"] as const).withDefault("table").withOptions({ history: "replace", shallow: false });

/**
 * Встраивание каталога в кабинет (`catalogueTabs` и `companyMenuItems` прототипа): у администратора — вкладки
 * «Производители / Локализация» под заголовком, пункты меню строки и блок после выдачи (delta v1.4).
 */
export type CatalogueEmbedding = {
  tabs?: ReactNode;
  after?: ReactNode;
  menuExtras?: CatalogueMenuItems;
};
const Embedding = createContext<CatalogueEmbedding>({});

/** Рамка экрана OP-02: единственный `PageTitle` и шапка в любом состоянии страницы, в том числе до подтверждения сеанса. */
function CatalogueFrame({ subtitle, actions, children }: { subtitle?: string; actions?: ReactNode; children?: ReactNode }) {
  const portal = useTranslations("portal.catalogue");
  const { tabs } = use(Embedding);
  return (
    <section data-screen="OP-02" className="space-y-5">
      <PageTitle title={portal("title")} />
      <PortalPageTitle title={portal("title")} subtitle={subtitle} actions={actions} />
      {tabs}
      {children}
    </section>
  );
}

/** OP-02 в кабинете другой роли: те же гейты и выдача с вкладками и меню кабинета. */
export function EmbeddedCataloguePage(embedding: CatalogueEmbedding) {
  return (
    <Embedding value={embedding}>
      <CatalogueMenuExtras value={embedding.menuExtras ?? null}>
        <CataloguePage />
      </CatalogueMenuExtras>
    </Embedding>
  );
}

/** Первая загрузка и перепроверка сеанса: заготовки формы выдачи (NFR-14 — на телефоне карточки, без таблицы). */
function ResultsSkeleton() {
  return useSmallScreen() ? <MobileCardSkeleton cards={3} /> : <SkeletonTable rows={6} columns={8} />;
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
    return <CatalogueFrame>{me.isError ? <p role="alert">{t("error")}</p> : <ResultsSkeleton />}</CatalogueFrame>;
  if (!session.gates.mfa || !session.gates.responsibility || session.gates.initialNdaRequired)
    return <CatalogueFrame><p role="alert">{t("error")}</p></CatalogueFrame>;
  const { role, organizationType } = session.user;
  if (!can(role, "catalog.search") || organizationType !== (role === "operator" || role === "observer" ? role : "imbc"))
    return <CatalogueFrame><p role="alert">{t("error")}</p></CatalogueFrame>;
  const identity = catalogDownloadContext(session.user);
  // Preserve same-owner write intent through a transient Me check; each new proof rereads private data.
  const authority = me.isSuccess && me.fetchStatus === "idle" && !invalidated;
  const proof = client.getQueryState(meKey)?.dataUpdateCount ?? 0;
  // «Запросить данные» из меню строки открывает шторку запроса поверх каталога (`profile-request`, OPR-26).
  return (
    <ProfileRequestProvider me={session}>
      <CatalogueWorkspace key={identity} identity={identity} session={session} refresh={me.refetch}
        authority={authority} sessionError={(me.isError || invalidated) && me.fetchStatus === "idle"} proof={proof} />
    </ProfileRequestProvider>
  );
}

function CatalogueWorkspace({ identity, session, refresh, authority, sessionError, proof }: {
  identity: string; session: Me; refresh: () => Promise<unknown>;
  authority: boolean; sessionError: boolean; proof: number;
}) {
  const t = useTranslations("catalog");
  const portal = useTranslations("portal.catalogue");
  const filterText = useTranslations("catalog.filters");
  const common = useTranslations("common");
  const format = useFormat();
  const { pathname, search: locationSearch } = useLocation();
  const subscriptionOwner = ownerScope(session);
  const role: Role = session.user.role;
  const search = useCatalogueSearch({ identity, proof, authority });
  const [view, setView] = useQueryState("view", viewParser);
  const { filters, set, reset, query, shown, valid, pageSize, result, ready, requestAuthority } = search;
  const labels = useCatalogueLabels(requestAuthority, role, authority);
  const { after } = use(Embedding);

  const rows = result.isError ? undefined : result.data;

  const copyLink = async () => {
    try {
      // Адрес строит URL, как и сам браузер: абсолютный, не-ASCII символы закодированы (OPR-05).
      const url = new URL(pathname + shown, window.location.origin);
      if (view === "cards") url.searchParams.set("view", view);
      await navigator.clipboard.writeText(url.href);
      toast(t("linkCopied"), { type: "success" });
    } catch {
      // Буфер обмена недоступен (нет разрешения, не HTTPS): сообщение вместо необработанной ошибки.
      toast(t("linkCopyFailed"), { type: "error" });
    }
  };

  // Порядок действий шапки — как в прототипе: ссылка (действие OPR-05, в дизайне её нет), подписка, выгрузка.
  // «Подписки» отсюда убраны: тот же переход есть в меню Оператора. Кнопки выгрузки и подписки на телефоне прячет
  // стиль прототипа по `data-mobile-desktop-only` (NFR-14).
  const actions = (
    <>
      {/* У наблюдателя и директора действий в шапке прототипа нет (`canSubscribe`/`canExport` = false, `rbac.js`). */}
      {authority && role !== "observer" && role !== "director" && (
        // На телефоне шапка прототипа без кнопок: ссылку даёт адресная строка браузера (OP-02, delta v1.4).
        <Button icon="link-simple" label={portal("copyLink")} onClick={copyLink} disabled={!valid} data-mobile-desktop-only="" />
      )}
      {subscriptionOwner && (
        // Keep mutation state and its operation key while Me is unresolved; this action renders nothing then.
        <CreateSubscriptionAction key={JSON.stringify(ownerKey(subscriptionOwner))} trigger="portal"
          scope={subscriptionOwner} currentSearch={shown} refresh={refresh} authorityCurrent={authority} />
      )}
      {/* Выше проверки `authority`: окно выгрузки переживает повторное подтверждение сеанса того же владельца. */}
      {role !== "director" && (
        <CatalogueExportButton session={session} authority={requestAuthority} confirmed={authority} target={query} ready={ready} />
      )}
    </>
  );

  return (
    <CatalogueFrame
      subtitle={authority && rows && valid ? portal("subtitle", { count: rows.total, total: format.number(rows.total) }) : undefined}
      actions={actions}
    >
      {!authority && (sessionError ? (
        <ErrorState title={common("error")} onRetry={() => void refresh()} />
      ) : (
        // R11/R19: the toolbar and its drawer close while Me is rechecked; the frame keeps the table's shape meanwhile.
        <ResultsSkeleton />
      ))}
      {authority && <CatalogueToolbar canFilterPublication={role === "administrator"} canFilterProfileStatus={can(role, "catalog.search", "a_register") === "all"} canFilterCooperation={role !== "observer" && role !== "director"} canReadAgarSummary={role === "observer" || !!can(role, "tier.read_products", "a_register")} canReadWork={role === "operator" && can(role,"operator_notes.read","d_operator") === "own" && can(role,"operator_marks.write","d_operator") === "own"} search={search} labels={labels} canReadProductTier={!!can(role, "tier.read_products", "a_register")}
        view={view} onViewChange={(next) => void setView(next)} />}
      {authority && !valid && (
        <p role="alert" className="text-xs text-red-700">
          {filterText("invalid")}
        </p>
      )}

      {authority && valid && (
        <CatalogueTable
          view={view}
          busy={result.isFetching}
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
      )}
      {authority && after}
    </CatalogueFrame>
  );
}
