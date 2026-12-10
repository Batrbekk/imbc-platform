import {
  can, isTechnicalRequirementsStaffRole, manufacturerTechnicalRequirementsPageSchema,
  type ManufacturerTechnicalRequirementsPage,
  type TechnicalRequirementsKind,
} from "@imbc/contracts";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useLocale, useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { Icon } from "@/portal/ui/icon";
import { Button as PortalButton, buttonClass as portalButtonClass } from "@/portal/ui/button";
import { EmptyState } from "@/portal/ui/empty-state";
import { Panel } from "@/portal/ui/panel";
import { ProtectedPageViewer } from "@/portal/ui/page-viewer";
import { StandardsGrid } from "@/features/technical-requirements/standards-grid";
import { ReplaceDocumentPanel } from "@/features/technical-requirements/replace-panel";
import { toast } from "@/portal/ui/toast-store";
import { Button } from "@/components/ui/button";

import { Spinner } from "@/components/ui/spinner";
import { CurrentRequirementsAgreement } from "@/features/technical-requirements/current-agreement";
import {
  readRequirementsPage, requirementsPath, type RequirementsReader, type RequirementsScope,
} from "@/features/technical-requirements/page-image";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { meKey, useMe, type Me } from "@/lib/session";
import "@/features/manufacturer-portal/manufacturer-portal.css";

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
  const [filterHost, setFilterHost] = useState<HTMLDivElement | null>(null);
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
    {!expertWorkspace && <>
      <PageTitle title={t("title")}/>
      <header className="imbc-card standards-header">
        <PortalPageTitle title={design("standards")}
          subtitle={<span role="note" className="standards-source"><Icon name="info"/>{design("standardsInfo")}</span>}
          actions={<div ref={setFilterHost} className="standards-controls"/>}/>
      </header>
    </>}
    {checking && <p className="flex items-center gap-2 text-sm" role="status"><Spinner />{t("loading")}</p>}
    {blocked && <Alert variant="destructive">
      <AlertTitle>{t("accountChanged")}</AlertTitle>
      <AlertDescription><Button variant="link" onClick={() => void recoverAccount(currentKey, true)}>{t("retry")}</Button></AlertDescription>
    </Alert>}
    {account && reader && !blocked && <Catalog key={currentKey} reader={reader} filterHost={expertWorkspace ? undefined : filterHost} expertWorkspace={expertWorkspace && account.role==="expert" && !!can(account.role,"forecast.publish","f_forecast")} scope={{
      expectedAccountId: account.id, expectedOrganizationId: account.organizationId,
    }} onAccountChanged={accountChanged} />}
    {account && !reader && <Alert variant="destructive"><AlertTitle>{t("staffDenied")}</AlertTitle></Alert>}
  </section>;
}

function Catalog({ scope, reader, onAccountChanged, expertWorkspace, filterHost }: {
  filterHost?: HTMLDivElement | null;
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
  const [replacing, setReplacing] = useState<{ id: string; label: string; kind: TechnicalRequirementsKind } | null>(null);
  const sme = useTranslations("expertPublication");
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
    // Как у «Прогноза спроса» (`Status`): состояние производителя — карточка с `F.empty` прототипа, без shadcn Alert.
    if (reader === "manufacturer" && error?.code === "profile_verification_required") return <div className="imbc-card" role="status">
      <EmptyState icon="file-text" title={t("verificationTitle")} subtitle={t("verificationDescription")}
        action={<Link className={portalButtonClass({})} to="/profile">{t("openProfile")}</Link>} />
    </div>;
    if (reader === "manufacturer") return <div className="imbc-card" role="status">
      <EmptyState icon="file-text" title={error?.code === "technical_requirements_page_changed" ? t("catalogChanged") : t("catalogUnavailable")}
        action={<PortalButton label={t("retry")} icon="arrow-clockwise" onClick={() => void reload()} />} />
    </div>;
    if (reader === "staff" && error?.status === 403)
      return <Alert variant="destructive"><AlertTitle>{t("staffDenied")}</AlertTitle></Alert>;
    return <Alert variant="destructive">
      <AlertTitle>{error?.code === "technical_requirements_page_changed" ? t("catalogChanged") : t("catalogUnavailable")}</AlertTitle>
      <AlertDescription><Button variant="link" onClick={() => void reload()}>{t("retry")}</Button></AlertDescription>
    </Alert>;
  }
  const groups = combineGroups(catalog.data.pages);
  return <><StandardsGrid filterHost={filterHost} expertWorkspace={expertWorkspace} groups={groups} reader={reader} hasNext={!!catalog.hasNextPage} loading={catalog.isFetchingNextPage} more={()=>catalog.fetchNextPage({cancelRefetch:false})}
    replace={expertWorkspace ? (p, kind) => setReplacing({ id: p.id, label: p.label, kind }) : undefined}
    renderViewer={(p,d,close)=><DocumentViewer key={d.id} close={close} product={p} document={d} scope={scope} reader={reader} onAuthorityLoss={authorityLost}/>}/>
    {replacing && <ReplaceDocumentPanel key={replacing.id + replacing.kind} reviewer={scope} productId={replacing.id} productLabel={replacing.label} kind={replacing.kind}
      close={() => setReplacing(null)} saved={() => { setReplacing(null); toast(sme("saved")); void reload(); }} />}</>;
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
  // SYS-04, A-39: общий просмотрщик страниц — панель страниц над подвалом окна, временный 503 — «Повторить».
  return <ProtectedPageViewer
    queryKey={["technical-requirements", "image", reader, scope.expectedAccountId, scope.expectedOrganizationId, product.id, document]}
    read={(page, zoom, signal) => readRequirementsPage(scope, product.id, document, page, zoom, signal, reader)}
    fileLabel={<>{t(kind)} · {product.label}</>}
    alt={(page) => t("pageAlt", { kind: t(kind), page: format.number(page) })}
    fatal={isAuthorityLoss}
    fatalMessage={() => t("sessionChanged")}
    onFatal={onAuthorityLoss}
  />;
}
