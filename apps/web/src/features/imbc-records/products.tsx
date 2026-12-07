import type { ImbcProductContextRead } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useLocale, useTranslations } from "use-intl";
import { ProfileCard } from "@/features/company-profile/profile-card";
import { Badge } from "@/portal/ui/badge";
import { Button as PortalButton } from "@/portal/ui/button";
import { EmptyState } from "@/portal/ui/empty-state";
import { ApiError } from "@/lib/api";
import { readProducts, readContextProducts, readContext, recordsKey, type RecordScope } from "./api";
import { productName } from "./names";
import { RecordsFailure } from "./feedback";
import { RecordsPaging } from "./paging";
import { RecordSnapshot } from "./snapshot";
type Shared = {
  scope: RecordScope;
  actorId: string;
  expert: boolean;
  canEdit: boolean;
  busy: boolean;
  lost: (error: unknown) => void;
  edit: (row: ImbcProductContextRead | null, id: string, name: string, button: HTMLButtonElement) => void;
  history: (id: string, button: HTMLButtonElement) => void;
};
export function ProductsView(
  props: Shared & {
    offset: number;
    contextOffset: number;
    selectedId?: string;
    change: (patch: Record<string, string>) => void;
  },
) {
  const { scope, actorId, lost, offset, contextOffset, selectedId, change, busy } = props,
    t = useTranslations("imbcRecords"),
    locale = useLocale();
  const options = useQuery({
    queryKey: [...recordsKey(scope.profileId, actorId), "products", offset],
    queryFn: async ({ signal }) => {
      try {
        return await readProducts(scope, offset, 25, signal);
      } catch (error) {
        lost(error);
        throw error;
      }
    },
    staleTime: 0,
    gcTime: 0,
  });
  const contexts = useQuery({
    queryKey: [...recordsKey(scope.profileId, actorId), "context-products", contextOffset],
    queryFn: async ({ signal }) => {
      try {
        return await readContextProducts(scope, { offset: contextOffset }, signal);
      } catch (error) {
        lost(error);
        throw error;
      }
    },
    staleTime: 0,
    gcTime: 0,
  });
  const current = options.data?.items.find((row) => row.productLineIdentityId === selectedId),
    listed = contexts.data?.items.find((row) => row.product.productLineIdentityId === selectedId);
  const exact = useQuery({
    queryKey: [...recordsKey(scope.profileId, actorId), "context-product", selectedId],
    enabled: !!selectedId && !current && !listed && options.isSuccess && contexts.isSuccess,
    queryFn: async ({ signal }) => {
      try {
        return await readContextProducts(scope, { ids: [selectedId!] }, signal);
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) lost(error);
        throw error;
      }
    },
    staleTime: 0,
    gcTime: 0,
  });
  const retained = listed ?? exact.data?.items[0],
    selected = current ?? retained?.product,
    selectedIsCurrent = current !== undefined || retained?.product.isCurrent === true;
  return (
    // Замечания владельца 06.12.2026: продукция и сохранённый контекст — карточки портала, выбор продукции — карточки
    // с названием, выбранная продукция открывает свой контекст (программа, приоритет) с действиями в шапке.
    <div className="min-w-0 space-y-5" role="tabpanel" aria-label={t("products")} data-records-view="products">
      <section className="imbc-card sme-block" aria-label={t("currentProducts")}>
        <header>
          <div>
            <h2 className="section-title">{t("currentProducts")}</h2>
            <p className="section-subtitle">{t("productHint")}</p>
          </div>
        </header>
        {options.isPending ? (
          <p role="status">{t("loading")}</p>
        ) : options.isError ? (
          <RecordsFailure error={options.error} retry={() => void options.refetch()} />
        ) : options.data ? (
          <>
            {!options.data.items.length ? (
              <EmptyState icon="package" title={t("noProducts")} />
            ) : (
              <ul className="records-products">
                {options.data.items.map((row) => (
                  <li key={row.productLineIdentityId} className="min-w-0">
                    <button
                      type="button"
                      className="record-product"
                      disabled={busy || options.isFetching}
                      aria-pressed={selectedId === row.productLineIdentityId}
                      onClick={() => change({ product: row.productLineIdentityId })}
                    >
                      {productName(row, locale, t("unnamedProduct"))}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <RecordsPaging
              label="currentProductPagination"
              offset={offset}
              total={options.data.total}
              disabled={busy || options.isFetching}
              change={(next) => change({ productOffset: String(next), product: "" })}
            />
          </>
        ) : null}
      </section>
      <section className="imbc-card sme-block" aria-label={t("recordedContexts")}>
        <header>
          <div>
            <h2 className="section-title">{t("recordedContexts")}</h2>
            <p className="section-subtitle">{t("retainedContextsHint")}</p>
          </div>
        </header>
        {contexts.isPending ? (
          <p role="status">{t("loading")}</p>
        ) : contexts.isError ? (
          <RecordsFailure error={contexts.error} retry={() => void contexts.refetch()} />
        ) : contexts.data ? (
          <>
            {!contexts.data.items.length ? (
              <EmptyState icon="bookmark-simple" title={t("noRecordedContexts")} subtitle={t("retainedContextsHint")} />
            ) : (
              <ul className="records-products">
                {contexts.data.items.map((item) => (
                  <li key={item.product.productLineIdentityId} className="min-w-0">
                    <button
                      type="button"
                      className="record-product"
                      disabled={busy || contexts.isFetching}
                      aria-label={
                        t("recordedProduct", { name: productName(item.product, locale, t("unnamedProduct")) }) +
                        (item.product.isCurrent ? "" : " " + t("productRemoved"))
                      }
                      aria-pressed={selectedId === item.product.productLineIdentityId}
                      onClick={() => change({ product: item.product.productLineIdentityId })}
                    >
                      <span>{t("recordedProduct", { name: productName(item.product, locale, t("unnamedProduct")) })}</span>
                      {!item.product.isCurrent && <small className="record-product-removed">{t("productRemoved")}</small>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <RecordsPaging
              label="contextPagination"
              offset={contextOffset}
              total={contexts.data.total}
              disabled={busy || contexts.isFetching}
              change={(next) => change({ contextOffset: String(next), product: "" })}
            />
          </>
        ) : null}
      </section>
      {selected ? (
        <ContextView
          key={selected.productLineIdentityId}
          {...props}
          canEdit={props.canEdit && !options.isFetching && !contexts.isFetching}
          id={selected.productLineIdentityId}
          name={productName(selected, locale, t("unnamedProduct"))}
          isCurrent={selectedIsCurrent}
        />
      ) : selectedId && exact.isError ? (
        <RecordsFailure error={exact.error} retry={() => void exact.refetch()} />
      ) : selectedId && exact.isFetching ? (
        <p role="status">{t("loading")}</p>
      ) : (
        <div className="imbc-card">
          <EmptyState variant="inline" title={t("chooseProduct")} />
        </div>
      )}
    </div>
  );
}
function ContextView({
  scope,
  actorId,
  expert,
  canEdit,
  busy,
  lost,
  id,
  name,
  isCurrent,
  edit,
  history,
}: Shared & { id: string; name: string; isCurrent: boolean }) {
  const t = useTranslations("imbcRecords"),
    record = useQuery({
      queryKey: [...recordsKey(scope.profileId, actorId), "context", id],
      queryFn: async ({ signal }) => {
        try {
          return await readContext(scope, id, signal);
        } catch (error) {
          lost(error);
          throw error;
        }
      },
      staleTime: 0,
      gcTime: 0,
    });
  const actions = (
    <div className="records-card-actions">
      {record.data && (
        <PortalButton
          small
          icon="clock-counter-clockwise"
          label={t("history")}
          disabled={busy || record.isFetching}
          onClick={(event) => history(id, event.currentTarget)}
        />
      )}
      {expert && !record.isPending && !record.isError && (isCurrent || record.data) && (
        <PortalButton
          small
          primary={!record.data}
          icon="pencil-simple"
          label={t("editProductContext")}
          disabled={!canEdit || busy || record.isFetching}
          onClick={(event) => edit(record.data ?? null, id, name, event.currentTarget)}
        />
      )}
    </div>
  );
  return (
    <ProfileCard title={name} heading="h3" sectionKind="product-context" action={actions}>
      {!isCurrent && (
        <div className="records-context-note">
          <Badge label={t("productRemoved")} tone="warning" />
        </div>
      )}
      {record.isPending ? (
        <p role="status" className="sme-empty">{t("loading")}</p>
      ) : record.isError ? (
        <RecordsFailure error={record.error} retry={() => void record.refetch()} />
      ) : record.data ? (
        <RecordSnapshot row={record.data} {...scope} actorId={actorId} lost={lost} />
      ) : (
        <EmptyState icon="bookmark-simple" title={t("noProductContext")} />
      )}
    </ProfileCard>
  );
}
