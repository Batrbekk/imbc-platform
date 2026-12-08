import type { AgarCdpProductOption, AgarCdpRecordView } from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import { useLocale, useTranslations } from "use-intl";
import { CompanyWorkHeader } from "@/features/company-work/header";
import { Badge as PortalBadge } from "@/portal/ui/badge";
import { Button } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";
import { EmptyState } from "@/portal/ui/empty-state";
import { useFormat } from "@/i18n/format";
import { ApiError } from "@/lib/api";
import { meKey, type Me } from "@/lib/session";
import { readActor, readList, readOptions, readRecord, rootKey, type Scope } from "./api";
import { identity, params, productName, staffAllowed, terminal } from "./data";
import { Failure } from "./feedback";
import { Paging } from "./paging";
import { Editor } from "./editor";
import { RecordHistory } from "./history";
import { Report, type Authority } from "./report";
import { SmeAgarApplicability } from "@/features/agar-requests/applicability";
import type { AgarScope } from "@/features/agar-requests/api";
import { useLiveRefresh } from "@/lib/live-refresh";
export function AgarCdpPage({ profileId }: { profileId: string }) {
  // Check authority even while an editor is open. A successful proof does not refresh its content.
  const me = useQuery({
      queryKey: meKey,
      queryFn: ({ signal }) => readActor({ signal, passive: true }),
      retry: false,
      staleTime: 60_000,
      refetchOnWindowFocus: "always",
      refetchOnReconnect: "always",
    }),
    t = useTranslations("agarCdp");
  useLiveRefresh(staffAllowed(me.data) && !terminal(me.error), 60_000, () => {
    if (me.fetchStatus === "idle") return me.refetch({ cancelRefetch: false, throwOnError: true });
  });
  if (me.isPending) return <p role="status">{t("loading")}</p>;
  if (terminal(me.error)) return <Failure error={me.error} />;
  if (!me.data || !staffAllowed(me.data)) return <Failure error={new ApiError(403, "forbidden", "")} />;
  return (
    <Workbench
      key={`${profileId}:${identity(me.data)}`}
      profileId={profileId}
      actorIdentity={identity(me.data)}
      sessionError={me.error}
      sessionChecking={me.fetchStatus !== "idle"}
      smeScope={
        me.data.user.role === "expert"
          ? {
              expectedAccountId: me.data.user.id,
              expectedOrganizationId: me.data.user.organizationId,
            }
          : null
      }
    />
  );
}
function Workbench({
  profileId,
  actorIdentity,
  sessionError,
  sessionChecking,
  smeScope,
}: {
  profileId: string;
  actorIdentity: string;
  sessionError: unknown;
  sessionChecking: boolean;
  smeScope: AgarScope | null;
}) {
  const t = useTranslations("agarCdp"),
    request = useTranslations("agarRequests"),
    roster = useTranslations("agarRoster"),
    locale = useLocale(),
    format = useFormat(),
    client = useQueryClient(),
    location = useLocation();
  const [search, setSearch] = useSearchParams(),
    parsed = params(search),
    { offset, productOffset, product: selectedId } = parsed.value;
  const [retainedScope, setRetainedScope] = useState<Scope | null>(null);
  const [applicability, setApplicability] = useState<AgarCdpProductOption | null>(null);
  const [barrier, setBarrier] = useState<unknown>(sessionError),
    [busy, setBusy] = useState(false),
    [editing, setEditing] = useState<{ product: AgarCdpProductOption; row: AgarCdpRecordView | null } | null>(null);
  const [history, setHistory] = useState<string | null>(null),
    [active, setActive] = useState(false),
    [receipt, setReceipt] = useState<AgarCdpRecordView | null>(null),
    [failure, setFailure] = useState<unknown>(null);
  const mounted = useRef(true),
    live = useRef(true),
    blocked = useRef(barrier !== null),
    operation = useRef(false),
    epoch = useRef(0);
  useLayoutEffect(() => {
    live.current =
      identity(client.getQueryData<Me>(meKey)) === actorIdentity &&
      staffAllowed(client.getQueryData<Me>(meKey)) &&
      client.getQueryState(meKey)?.status === "success";
    blocked.current = barrier !== null || sessionError !== null;
  });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      live.current = false;
      void client.cancelQueries({ queryKey: rootKey(profileId, actorIdentity) });
      client.removeQueries({ queryKey: rootKey(profileId, actorIdentity) });
    };
  }, [client, profileId, actorIdentity]);
  const current = useCallback(
    (ticket?: number) =>
      mounted.current && live.current && !blocked.current && (ticket === undefined || ticket === epoch.current),
    [],
  );
  const lost = useCallback(
    (error: unknown) => {
      if (!terminal(error)) return;
      epoch.current++;
      blocked.current = true;
      setBarrier(error);
      setHistory(null);
      setReceipt(null);
      setFailure(null);
      void client.cancelQueries({ queryKey: rootKey(profileId, actorIdentity) });
      client.removeQueries({ queryKey: rootKey(profileId, actorIdentity) });
    },
    [client, profileId, actorIdentity],
  );
  useEffect(() => {
    if (sessionError !== null) {
      epoch.current++;
      blocked.current = true;
      queueMicrotask(() => {
        if (mounted.current) {
          setBarrier(sessionError);
          setHistory(null);
          setReceipt(null);
        }
      });
      void client.cancelQueries({ queryKey: rootKey(profileId, actorIdentity) });
      client.removeQueries({ queryKey: rootKey(profileId, actorIdentity) });
    }
  }, [sessionError, client, profileId, actorIdentity]);
  const list = useQuery({
    queryKey: [...rootKey(profileId, actorIdentity), "list", offset],
    enabled: parsed.valid && barrier === null,
    queryFn: async ({ signal }) => {
      try {
        const rows = await readList(profileId, offset, signal);
        if (!signal.aborted && mounted.current) setRetainedScope({ profileId, organizationId: rows.organizationId });
        return rows;
      } catch (error) {
        lost(error);
        throw error;
      }
    },
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const scope: Scope | null = list.data ? { profileId, organizationId: list.data.organizationId } : retainedScope;
  const options = useQuery({
    queryKey: [...rootKey(profileId, actorIdentity), "options", productOffset, scope?.organizationId],
    enabled: parsed.valid && !!scope && barrier === null && !list.isError,
    queryFn: async ({ signal }) => {
      try {
        return await readOptions(scope!, { offset: productOffset }, signal);
      } catch (error) {
        lost(error);
        throw error;
      }
    },
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const selected = useQuery({
    queryKey: [...rootKey(profileId, actorIdentity), "selected", selectedId, scope?.organizationId],
    enabled: !!selectedId && !!scope && parsed.valid && barrier === null && !list.isError,
    queryFn: async ({ signal }) => {
      try {
        return await readOptions(scope!, { ids: [selectedId!] }, signal);
      } catch (error) {
        lost(error);
        throw error;
      }
    },
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const ids = [...new Set(list.data?.items.map((row) => row.productLineIdentityId) ?? [])];
  const names = useQuery({
    queryKey: [...rootKey(profileId, actorIdentity), "names", ids.join(","), scope?.organizationId],
    enabled: ids.length > 0 && !!scope && barrier === null && !list.isError,
    queryFn: async ({ signal }) => {
      try {
        return await readOptions(scope!, { ids }, signal);
      } catch (error) {
        lost(error);
        throw error;
      }
    },
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  async function checkpoint(edit = false, recover = false): Promise<Scope> {
    const fresh = await readActor();
    if (!mounted.current || identity(fresh) !== actorIdentity || !staffAllowed(fresh))
      throw new ApiError(403, "forbidden", "");
    if (identity(client.getQueryData<Me>(meKey)) !== actorIdentity) throw new ApiError(403, "forbidden", "");
    const rows = await readList(profileId, offset);
    if (edit && (fresh.user.role !== "expert" || !rows.canEdit)) throw new ApiError(403, "forbidden", "");
    if (scope && rows.organizationId !== scope.organizationId) throw new ApiError(404, "not_found", "");
    if (!mounted.current || identity(client.getQueryData<Me>(meKey)) !== actorIdentity)
      throw new ApiError(403, "forbidden", "");
    if (recover) {
      client.setQueryData(meKey, fresh);
      client.setQueryData([...rootKey(profileId, actorIdentity), "list", offset], rows);
      live.current = true;
      blocked.current = false;
      setBarrier(null);
      setHistory(null);
      setReceipt(null);
    } else if (!current()) throw new ApiError(403, "forbidden", "");
    return { profileId, organizationId: rows.organizationId };
  }
  const canEdit = list.data?.canEdit === true && client.getQueryData<Me>(meKey)?.user.role === "expert";
  const authority: Authority = { checkpoint: () => checkpoint(canEdit), current, lost, epoch: () => epoch.current };
  async function recover() {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    try {
      await checkpoint(false, true);
    } catch (error) {
      setBarrier(error);
      lost(error);
    } finally {
      operation.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  const [openingProduct, setOpeningProduct] = useState<string | null>(null);
  async function open(product: AgarCdpProductOption) {
    if (operation.current || active) return;
    const ticket = epoch.current;
    operation.current = true;
    setBusy(true);
    setOpeningProduct(product.productLineIdentityId);
    setFailure(null);
    try {
      const authorized = await checkpoint();
      const exact = await readOptions(authorized, { ids: [product.productLineIdentityId] });
      const descriptor = exact.items[0];
      const row = descriptor.recordId ? await readRecord(authorized, descriptor.recordId) : null;
      if (row && row.productLineIdentityId !== descriptor.productLineIdentityId)
        throw new ApiError(404, "not_found", "");
      if (current(ticket)) setEditing({ product: descriptor, row });
    } catch (error) {
      if (mounted.current) {
        setFailure(error);
        lost(error);
      }
    } finally {
      operation.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  const inaccessible =
    sessionError !== null ||
    barrier !== null ||
    [list.error, options.error, selected.error, names.error].some(terminal);
  const state = location.state as { from?: unknown; catalogued?: unknown } | null;
  const from = state?.from;
  const backToInbox = typeof from === "string" && (from === "/reviews" || from.startsWith("/reviews?"));
  // B-05: из реестра AGAR/CDP — назад в него с теми же условиями, страницей и размером; при прямом входе — реестр
  // по умолчанию. Внутренние записи IMBC — отдельная подписанная ссылка.
  const fromRoster = typeof from === "string" && (from === "/imbc/agar-cdp" || from.startsWith("/imbc/agar-cdp?"));
  const fromCompany = from === `/companies/${profileId}`;
  const back = backToInbox || fromCompany || fromRoster ? (from as string) : "/imbc/agar-cdp";
  // B-41: строка реестра знает, видна ли компания операторам; страница компании показывает ту же метку.
  const hidden = state?.catalogued === false;
  function page(key: "offset" | "productOffset", value: number) {
    const next = new URLSearchParams(search);
    next.set(key, String(value));
    setSearch(next, { state: location.state });
  }
  const choose = (product: AgarCdpProductOption) => (
    <Button
      small
      primary={!product.recordId}
      aria-haspopup="dialog"
      aria-busy={busy && openingProduct === product.productLineIdentityId}
      icon={product.recordId ? "eye" : "plus"}
      label={t(
        busy && openingProduct === product.productLineIdentityId
          ? "loading"
          : product.recordId
            ? "openRecord"
            : "createRecord",
      )}
      disabled={busy || active}
      onClick={() => void open(product)}
    />
  );
  const selectApplicability = (product: AgarCdpProductOption) =>
    canEdit &&
    smeScope && (
      <Button
        small
        icon="sliders-horizontal"
        label={request("setupTitle")}
        disabled={busy || sessionChecking || active}
        aria-haspopup="dialog"
        aria-expanded={applicability?.productLineIdentityId === product.productLineIdentityId}
        onClick={() => setApplicability(product)}
      />
    );
  const productCard = (product: AgarCdpProductOption, historical: boolean) => (
    <li key={product.productLineIdentityId} className="agar-co-product">
      <header className="agar-product-row">
        <span className="agar-product-icon">
          <Icon name="package" />
        </span>
        <div className="min-w-0">
          <h3 className="agar-co-name">{productName(product, locale) ?? t("removedProduct")}</h3>
          {historical ? <small className="record-note-updated">{t("historicalProduct")}</small> : null}
        </div>
        <div className="records-card-actions">
          {(product.recordId || canEdit) && choose(product)}
          {selectApplicability(product)}
        </div>
      </header>
      {failure !== null && openingProduct === product.productLineIdentityId && (
        <Failure error={failure} retry={() => void open(product)} />
      )}
    </li>
  );
  return (
    <section className="space-y-5" data-screen="AGAR-CO">
      {/* Решение владельца 06.12.2026: экрана нет в прототипе — он остаётся, но выглядит как соседние страницы компании
          (CompanyWorkHeader: название компании, «Назад», переключатель внутренних страниц). */}
      <CompanyWorkHeader
        profileId={profileId}
        page="agar"
        title={t("title")}
        company={!inaccessible && list.data ? list.data.organizationName : undefined}
        back={{ to: back, label: backToInbox ? request("backToInbox") : fromCompany ? t("back") : t("backRoster") }}
        from={typeof from === "string" ? from : undefined}
      />
      {!parsed.valid ? (
        <>
          <Failure error={new ApiError(400, "validation", "")} />
          <Button label={t("resetFilters")} onClick={() => setSearch({}, { state: location.state })} />
        </>
      ) : (
        <>
          {inaccessible ? (
            <Failure error={barrier ?? new ApiError(403, "forbidden", "")} retry={() => void recover()} />
          ) : list.isError ? (
            <Failure error={list.error} retry={() => void list.refetch()} />
          ) : list.isPending ? (
            <p role="status">{t("loading")}</p>
          ) : (
            list.data && (
              <>
                <p className="section-subtitle agar-co-hint">
                  {hidden ? <PortalBadge label={roster("notCatalogued")} tone="warning" /> : null}
                  <span>
                    {t("privateHint")}
                    {!canEdit ? <> · {t("readOnly")}</> : null}
                  </span>
                </p>
                {receipt && (
                  <details className="min-w-0 rounded-lg border p-3">
                    <summary>{t("saveReceipt")}</summary>
                    <p className="mt-2 text-sm">
                      {t(`kind.${receipt.kind}`)} · {t(`statuses.${receipt.status}`)} ·{" "}
                      {format.dateTime(receipt.updatedAt)}
                    </p>
                    <Report file={receipt.report} authority={authority} />
                  </details>
                )}
                <section className="imbc-card agar-co-section" aria-label={t("records")}>
                  <header className="agar-section-header">
                    <h2 className="section-title">{t("records")}</h2>
                  </header>
                  {names.isError ? (
                    <Failure error={names.error} />
                  ) : !list.data.items.length ? (
                    <EmptyState variant="inline" title={t("empty")} />
                  ) : (
                    <ul className="agar-co-rows">
                      {list.data.items.map((row) => {
                        const product = names.data?.items.find(
                          (item) => item.productLineIdentityId === row.productLineIdentityId,
                        );
                        return (
                          <li key={row.id} className="record-note">
                            <header className="record-note-header">
                              <div className="min-w-0 space-y-2">
                                <h3 className="agar-co-name">
                                  {product ? (productName(product, locale) ?? t("removedProduct")) : t("loading")}
                                </h3>
                                <div className="record-note-meta">
                                  <PortalBadge label={t(`kind.${row.kind}`)} tone="neutral" />
                                  <PortalBadge label={t(`statuses.${row.status}`)} tone="info" />
                                  <time dateTime={row.updatedAt}>
                                    {t("updatedAt")}: {format.dateTime(row.updatedAt)}
                                  </time>
                                </div>
                              </div>
                              <div className="records-card-actions">
                                {product && choose(product)}
                                <Button
                                  small
                                  icon="clock-counter-clockwise"
                                  label={t("history")}
                                  disabled={busy || active}
                                  onClick={() => setHistory(row.id)}
                                />
                              </div>
                            </header>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  <Paging
                    offset={offset}
                    total={list.data.total}
                    disabled={busy || active || list.isFetching}
                    change={(value) => page("offset", value)}
                  />
                </section>
                <section className="imbc-card agar-co-section" aria-label={t("products")}>
                  <header className="agar-section-header">
                    <h2 className="section-title">{t("products")}</h2>
                    {/* B-41: подсказка выбора — только тому, кто может создать запись; в чтении её нет. */}
                    {canEdit ? <p className="section-subtitle">{t("productHint")}</p> : null}
                  </header>
                  {selectedId && selected.isError ? <Failure error={selected.error} /> : null}
                  {options.isError ? (
                    <Failure error={options.error} retry={() => void options.refetch()} />
                  ) : options.isPending ? (
                    <p role="status">{t("loading")}</p>
                  ) : (
                    options.data && (
                      <>
                        {!options.data.items.length && !selected.data?.items.length ? (
                          <div className="imbc-card">
                            <EmptyState icon="package" title={t("emptyProducts")} />
                          </div>
                        ) : (
                          <ul className="agar-co-rows">
                            {selectedId && !selected.isError
                              ? selected.data?.items.map((product) => productCard(product, false))
                              : null}
                            {options.data.items
                              .filter(
                                (product) =>
                                  !selected.data?.items.some(
                                    (item) => item.productLineIdentityId === product.productLineIdentityId,
                                  ),
                              )
                              .map((product) => productCard(product, !product.isCurrent))}
                          </ul>
                        )}
                        <Paging
                          offset={productOffset}
                          total={options.data.total}
                          disabled={busy || active || options.isFetching}
                          change={(value) => page("productOffset", value)}
                        />
                      </>
                    )
                  )}
                </section>
              </>
            )
          )}
          {!inaccessible && canEdit && smeScope && applicability && (
            <SmeAgarApplicability
              key={applicability.productLineIdentityId}
              profileId={profileId}
              stable={applicability.productLineIdentityId}
              productLabel={productName(applicability, locale) ?? t("removedProduct")}
              scope={smeScope}
              checking={sessionChecking}
              close={() => setApplicability(null)}
            />
          )}
          {editing && scope && (
            <Editor
              key={editing.product.productLineIdentityId}
              scope={scope}
              product={editing.product}
              initial={editing.row}
              blocked={inaccessible}
              canEdit={canEdit}
              authority={{ ...authority, checkpoint: () => checkpoint(canEdit) }}
              activity={setActive}
              recover={() => void recover()}
              close={() => setEditing(null)}
              saved={(row) => {
                setReceipt(row);
                void client.invalidateQueries({ queryKey: rootKey(profileId, actorIdentity) });
              }}
            />
          )}
          {!inaccessible && history && scope && (
            <RecordHistory
              scope={scope}
              id={history}
              identity={actorIdentity}
              authority={authority}
              close={() => setHistory(null)}
            />
          )}
        </>
      )}
    </section>
  );
}
