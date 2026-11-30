import {
  can, isTechnicalRequirementsStaffRole, manufacturerTechnicalRequirementsPageSchema,
  TECHNICAL_REQUIREMENTS_ZOOMS,
  type ManufacturerTechnicalRequirementsPage,
  type TechnicalRequirementsKind,
} from "@imbc/contracts";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useLocale, useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { Icon } from "@/portal/ui/icon";
import { Button as PortalButton, GhostButton } from "@/portal/ui/button";
import { Panel } from "@/portal/ui/panel";
import { StandardsGrid } from "@/features/technical-requirements/standards-grid";
import { Button, buttonVariants } from "@/components/ui/button";

import { Spinner } from "@/components/ui/spinner";
import { CurrentRequirementsAgreement } from "@/features/technical-requirements/current-agreement";
import {
  readRequirementsPage, requirementsPath, type RequirementsReader, type RequirementsScope,
} from "@/features/technical-requirements/page-image";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { meKey, useMe, type Me } from "@/lib/session";
import { cn } from "@/lib/utils";
import "@/features/manufacturer-portal/manufacturer-portal.css";

const zooms = TECHNICAL_REQUIREMENTS_ZOOMS;
const freshAccess = {
  staleTime: 0,
  refetchOnMount: "always",
  refetchOnWindowFocus: "always",
  refetchOnReconnect: "always",
} as const;
type Product = ManufacturerTechnicalRequirementsPage["groups"][number]["products"][number];
type Document = Product["files"][number];

function combineGroups(pages: ManufacturerTechnicalRequirementsPage[]) {
  const groups = new Map<string, ManufacturerTechnicalRequirementsPage["groups"][number]>();
  for (const page of pages) for (const group of page.groups) {
    const previous = groups.get(group.id);
    groups.set(group.id, { ...group, products: previous ? [...previous.products, ...group.products] : group.products });
  }
  return [...groups.values()];
}

function isAccountChanged(error: unknown) {
  return error instanceof ApiError && error.status === 409 && error.code === "technical_requirements_account_changed";
}

function isAuthorityLoss(error: unknown) {
  return isAccountChanged(error) || (error instanceof ApiError &&
    (error.status === 401 || error.status === 403 || error.code === "technical_requirements_document_unavailable"));
}

function accountKey(account: Me["user"]) {
  return [account.role, account.organizationType, account.id, account.organizationId].join(":");
}

export function Component({ expertWorkspace=false }:{expertWorkspace?:boolean}={}) {
  const t = useTranslations("technicalRequirements");
  const design=useTranslations("portalStandards");
  const client = useQueryClient();
  const user = useMe({ revalidateSensitiveView: true });
  const { refetch } = user;
  const [rejectedScope, setRejectedScope] = useState<string>();
  const checkedAutomatically = useRef(new Set<string>());
  const checking = user.isPending || user.fetchStatus !== "idle";
  const account = user.isSuccess && !checking ? user.data.user : undefined;
  const currentKey = account && accountKey(account);
  const blocked = !!currentKey && currentKey === rejectedScope;
  const reader = account && can(account.role, "forecast.read", "f_forecast") ?
    (account.role === "manufacturer" && account.organizationType === "manufacturer" ? "manufacturer" :
      account.organizationType === "imbc" && isTechnicalRequirementsStaffRole(account.role) ? "staff" : undefined) : undefined;
  const recoverAccount = useCallback(async (expected: string, manual = false) => {
    const before = client.getQueryState<Me>(meKey);
    // An old document response must never fence an already replaced account.
    if (!before?.data || accountKey(before.data.user) !== expected) return;
    setRejectedScope(expected);
    if (!manual && checkedAutomatically.current.has(expected)) return;
    checkedAutomatically.current.add(expected);
    await refetch({ cancelRefetch: false });
    if (!manual) return;
    const after = client.getQueryState<Me>(meKey);
    // If the user switched back, a completed fresh Me check permits one fresh list
    // attempt for the same account. A canceled check cannot unlock rejected data.
    if (after?.status === "success" && after.fetchStatus === "idle" && after.dataUpdateCount > before.dataUpdateCount) {
      setRejectedScope((rejected) => rejected === expected ? undefined : rejected);
    }
  }, [client, refetch]);
  const accountChanged = useCallback(() => {
    if (currentKey) void recoverAccount(currentKey);
  }, [currentKey, recoverAccount]);
  return <section data-screen={reader==="staff"?"IMBC-STANDARDS":"MFR-STANDARDS"} className="mfr-dev-page space-y-4 print:hidden">
    {!expertWorkspace && <><PageTitle title={t("title")}/><PortalPageTitle title={design("standards")}/>
    <div className="mfr-dev-note" role="note"><Icon name="info"/><p>{design("standardsInfo")}</p></div></>}
    {checking && <p className="flex items-center gap-2 text-sm" role="status"><Spinner />{t("loading")}</p>}
    {blocked && <Alert variant="destructive">
      <AlertTitle>{t("accountChanged")}</AlertTitle>
      <AlertDescription><Button variant="link" onClick={() => void recoverAccount(currentKey, true)}>{t("retry")}</Button></AlertDescription>
    </Alert>}
    {account && reader && !blocked && <Catalog key={currentKey} reader={reader} expertWorkspace={expertWorkspace && account.role==="expert" && !!can(account.role,"forecast.publish","f_forecast")} scope={{
      expectedAccountId: account.id, expectedOrganizationId: account.organizationId,
    }} onAccountChanged={accountChanged} />}
    {account && !reader && <Alert variant="destructive"><AlertTitle>{t("staffDenied")}</AlertTitle></Alert>}
  </section>;
}

function Catalog({ scope, reader, onAccountChanged, expertWorkspace }: {
  expertWorkspace: boolean;
  scope: RequirementsScope; reader: RequirementsReader; onAccountChanged(): void;
}) {
  const t = useTranslations("technicalRequirements");
  const locale = useLocale();
  const client = useQueryClient();
  const { expectedAccountId, expectedOrganizationId } = scope;
  const key = ["technical-requirements", "catalog", reader, expectedAccountId, expectedOrganizationId, locale] as const;
  const catalog = useInfiniteQuery({
    queryKey: key,
    initialPageParam: null as string | null,
    getNextPageParam: (last: ManufacturerTechnicalRequirementsPage) => last.nextCursor,
    queryFn: async ({ pageParam, signal }): Promise<ManufacturerTechnicalRequirementsPage> => {
      const query = new URLSearchParams({ ...scope, locale });
      if (pageParam) query.set("cursor", pageParam);
      return manufacturerTechnicalRequirementsPageSchema.parse(await api<unknown>(`${requirementsPath[reader]}?${query}`, { signal, cache: "no-store" }));
    },
    ...freshAccess,
    gcTime: 0,
    retry: false,
  });
  const reload = useCallback(async () => {
    await client.resetQueries({ queryKey: ["technical-requirements", "catalog", reader, expectedAccountId, expectedOrganizationId, locale], exact: true });
  }, [client, reader, expectedAccountId, expectedOrganizationId, locale]);
  const accountMismatch = isAccountChanged(catalog.error);
  useLayoutEffect(() => { if (accountMismatch) onAccountChanged(); }, [accountMismatch, onAccountChanged]);
  const authorityLost = useCallback((error: unknown) => {
    if (isAccountChanged(error)) {
      onAccountChanged();
      return;
    }
    if (error instanceof ApiError && error.status === 401) void client.invalidateQueries({ queryKey: meKey });
    void reload();
  }, [client, onAccountChanged, reload]);
  if (accountMismatch || catalog.isPending || (catalog.fetchStatus !== "idle" && !catalog.isFetchingNextPage)) {
    return <p className="flex items-center gap-2 text-sm" role="status"><Spinner />{t("loading")}</p>;
  }
  if (catalog.isError) {
    const error = catalog.error instanceof ApiError ? catalog.error : undefined;
    if (reader === "manufacturer" && error?.code === "nda_acceptance_required") return <CurrentRequirementsAgreement scope={scope} onAccepted={reload} />;
    if (reader === "manufacturer" && error?.code === "profile_verification_required") return <Alert>
      <AlertTitle>{t("verificationTitle")}</AlertTitle>
      <AlertDescription>
        <p>{t("verificationDescription")}</p>
        <Link className={cn(buttonVariants({ variant: "outline" }), "mt-2")} to="/profile">{t("openProfile")}</Link>
      </AlertDescription>
    </Alert>;
    if (reader === "staff" && error?.status === 403)
      return <Alert variant="destructive"><AlertTitle>{t("staffDenied")}</AlertTitle></Alert>;
    return <Alert variant="destructive">
      <AlertTitle>{error?.code === "technical_requirements_page_changed" ? t("catalogChanged") : t("catalogUnavailable")}</AlertTitle>
      <AlertDescription><Button variant="link" onClick={() => void reload()}>{t("retry")}</Button></AlertDescription>
    </Alert>;
  }
  const groups = combineGroups(catalog.data.pages);
  return <StandardsGrid expertWorkspace={expertWorkspace} groups={groups} reader={reader} hasNext={!!catalog.hasNextPage} loading={catalog.isFetchingNextPage} more={()=>catalog.fetchNextPage({cancelRefetch:false})}
    renderViewer={(p,d,close)=><DocumentViewer key={d.id} close={close} product={p} document={d} scope={scope} reader={reader} onAuthorityLoss={authorityLost}/>}/>;
}
/**
 * PD:209 `openDocument`: панель `mfr-standard-document` (ui.panel) — строка инструментов с именем документа и масштабом
 * («−», «По ширине», «+»), лист документа, строка «Страница N из M» и подвал «Только просмотр» / «Закрыть».
 * Страницы — растровые изображения с сервера (без скачивания файла, как и раньше).
 */
export function DocumentViewer({product,document,scope,reader,onAuthorityLoss,close}:{product:Pick<Product,"id"|"label">;document:Document;scope:RequirementsScope;reader:RequirementsReader;onAuthorityLoss(error:unknown):void;close:()=>void}){
  const t=useTranslations("technicalRequirements");
  const pdf=useTranslations("portalForecastEditions");
  return <Panel open title={`${t(document.kind)} · ${product.label}`} icon="file-text" kind="mfr-standard-document" dirty={false} onClose={close}
    footer={<><p className="mfr-doc-readonly"><Icon name="lock-simple"/>{pdf("readOnly")}</p><PortalButton label={t("close")} data-fa="close-panel"/></>}>
    <PageReader scope={scope} reader={reader} product={product} document={document.id} kind={document.kind} onAuthorityLoss={onAuthorityLoss}/>
  </Panel>;
}

function PageReader({ scope, reader, product, document, kind, onAuthorityLoss }: {
  scope: RequirementsScope; reader: RequirementsReader; product: Pick<Product, "id" | "label">; document: string; kind: TechnicalRequirementsKind; onAuthorityLoss(error: unknown): void;
}) {
  const t = useTranslations("technicalRequirements");
  const format = useFormat();
  const [page, setPage] = useState(1);
  const [scale, setScale] = useState(0);
  const zoom = zooms[scale]!;
  const image = useQuery({
    queryKey: ["technical-requirements", "image", reader, scope.expectedAccountId, scope.expectedOrganizationId, product.id, document, page, zoom],
    queryFn: ({ signal }) => readRequirementsPage(scope, product.id, document, page, zoom, signal, reader),
    ...freshAccess,
    gcTime: 0,
    retry: false,
  });
  const error = image.error;
  useLayoutEffect(() => { if (isAuthorityLoss(error)) onAuthorityLoss(error); }, [error, onAuthorityLoss]);
  const view = image.fetchStatus === "idle" && !image.isError ? image.data : undefined;
  const pages = view?.pages;
  return <>
    <div className="mfr-doc-toolbar">
      <div className="mfr-doc-file"><Icon name="file-pdf"/><span translate="no">{t(kind)} · {product.label}</span></div>
      <div className="mfr-doc-zoom">
        <GhostButton icon="minus" label={t("zoomOut")} data-fa="mfr-document-zoom" data-fv="out" disabled={scale === 0} onClick={() => setScale(scale - 1)}/>
        <PortalButton small label={t("fit")} data-fa="mfr-document-zoom" data-fv="fit" disabled={scale === 0} onClick={() => setScale(0)}/>
        <GhostButton icon="plus" label={t("zoomIn")} data-fa="mfr-document-zoom" data-fv="in" disabled={scale === zooms.length - 1} onClick={() => setScale(scale + 1)}/>
        <span className="sr-only" aria-live="polite">{t(zoom)}</span>
      </div>
    </div>
    <div key={`${page}:${zoom}`} tabIndex={0} role="region" aria-label={t("pageViewport")} className="forecast-pdf-canvas mfr-doc-canvas" onContextMenu={(event) => event.preventDefault()}>
      {image.isFetching && <p className="flex items-center gap-2 p-2" role="status"><Spinner />{t("loadingPage")}</p>}
      {image.isError && <div className="p-4" role="alert">
        {isAuthorityLoss(error) ? t("sessionChanged") : t("pageUnavailable")}
        {!isAuthorityLoss(error) && <> <PortalButton small label={t("retry")} onClick={() => void image.refetch()}/></>}
      </div>}
      {view && <img src={view.src} draggable={false} onContextMenu={(event) => event.preventDefault()} className={cn("mx-auto h-auto", zoom === "fit" ? "max-w-full" : "max-w-none")}
        alt={t("pageAlt", { kind: t(kind), page: format.number(page) })} />}
    </div>
    <div className="mfr-doc-meta">
      <GhostButton icon="caret-left" label={t("previous")} disabled={page <= 1 || image.isFetching} onClick={() => setPage(page - 1)}/>
      <span className="tabular-nums" aria-live="polite">{pages ? t("pageOf", { page: format.number(page), pages: format.number(pages) }) : t("pageIndex", { page: format.number(page) })}</span>
      <GhostButton icon="caret-right" label={t("next")} disabled={!pages || page >= pages} onClick={() => setPage(page + 1)}/>
    </div>
  </>;
}
