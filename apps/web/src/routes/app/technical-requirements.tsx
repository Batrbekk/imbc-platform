import {
  can, isTechnicalRequirementsStaffRole, manufacturerTechnicalRequirementsPageSchema,
  TECHNICAL_REQUIREMENTS_ZOOMS,
  type ManufacturerTechnicalRequirementsPage,
  type TechnicalRequirementsKind,
} from "@imbc/contracts";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpenIcon, ChevronLeftIcon, ChevronRightIcon, FileTextIcon, MinusIcon, PlusIcon, XIcon } from "lucide-react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useLocale, useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { CurrentRequirementsAgreement } from "@/features/technical-requirements/current-agreement";
import {
  readRequirementsPage, requirementsPath, type RequirementsReader, type RequirementsScope,
} from "@/features/technical-requirements/page-image";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { meKey, useMe, type Me } from "@/lib/session";
import { cn } from "@/lib/utils";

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

export function Component() {
  const t = useTranslations("technicalRequirements");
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
  return <section className="mx-auto w-full max-w-5xl space-y-6 print:hidden">
    <PageTitle title={t("title")} />
    <header className="space-y-1.5">
      <h1 className="text-2xl font-semibold tracking-tight lg:text-3xl">{t("title")}</h1>
      <p className="max-w-2xl text-sm text-muted-foreground">{t("introduction")}</p>
    </header>
    {checking && <p className="flex items-center gap-2 text-sm" role="status"><Spinner />{t("loading")}</p>}
    {blocked && <Alert variant="destructive">
      <AlertTitle>{t("accountChanged")}</AlertTitle>
      <AlertDescription><Button variant="link" onClick={() => void recoverAccount(currentKey, true)}>{t("retry")}</Button></AlertDescription>
    </Alert>}
    {account && reader && !blocked && <Catalog key={currentKey} reader={reader} scope={{
      expectedAccountId: account.id, expectedOrganizationId: account.organizationId,
    }} onAccountChanged={accountChanged} />}
    {account && !reader && <Alert variant="destructive"><AlertTitle>{t("staffDenied")}</AlertTitle></Alert>}
  </section>;
}

function Catalog({ scope, reader, onAccountChanged }: {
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
  if (!groups.length) return <Alert data-cabinet-result={`technical-requirements-${reader}`}><BookOpenIcon /><AlertTitle>{t("emptyCatalog")}</AlertTitle></Alert>;

  return <div data-cabinet-result={`technical-requirements-${reader}`} className="space-y-4">
    {groups.map((group) => <Card key={group.id}>
      <CardHeader><CardTitle className="text-base">{group.label}</CardTitle></CardHeader>
      <CardContent>
        <ul className="divide-y">
          {group.products.map((product) => <li className="flex flex-wrap items-center justify-between gap-3 py-3" key={product.id}>
            <span className="font-medium [overflow-wrap:anywhere]">{product.label}</span>
            {product.files.length ? <div className="flex flex-wrap gap-2">
              {product.files.map((document) => <DocumentViewer key={document.id} product={product} document={document} scope={scope} reader={reader} onAuthorityLoss={authorityLost} />)}
            </div> : <Badge variant="secondary">{t("noDocuments")}</Badge>}
          </li>)}
        </ul>
      </CardContent>
    </Card>)}
    {catalog.hasNextPage && <Button variant="outline" disabled={catalog.isFetching} onClick={() => void catalog.fetchNextPage()}>
      {catalog.isFetchingNextPage ? t("loading") : t("loadMore")}
    </Button>}
  </div>;
}

function DocumentViewer({ product, document, scope, reader, onAuthorityLoss }: {
  product: Product; document: Document; scope: RequirementsScope; reader: RequirementsReader; onAuthorityLoss(error: unknown): void;
}) {
  const t = useTranslations("technicalRequirements");
  const [open, setOpen] = useState(false);
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger render={<Button variant="outline" aria-label={t("openDocument", { type: t(document.kind), product: product.label })} />}>
      <FileTextIcon />{t(document.kind)}
    </DialogTrigger>
    <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-1rem)] max-w-[calc(100%-1rem)] grid-rows-[auto_auto_minmax(0,1fr)] sm:max-w-5xl print:hidden">
      <DialogHeader className="pr-10">
        <DialogTitle className="[overflow-wrap:anywhere]">{t(document.kind)} · {product.label}</DialogTitle>
        <DialogDescription>{t("viewerDescription")}</DialogDescription>
      </DialogHeader>
      <DialogClose render={<Button variant="ghost" size="icon" className="absolute right-2 top-2" aria-label={t("close")} />}><XIcon /></DialogClose>
      {open && <PageReader scope={scope} reader={reader} product={product.id} document={document.id} kind={document.kind} onAuthorityLoss={onAuthorityLoss} />}
    </DialogContent>
  </Dialog>;
}

function PageReader({ scope, reader, product, document, kind, onAuthorityLoss }: {
  scope: RequirementsScope; reader: RequirementsReader; product: string; document: string; kind: TechnicalRequirementsKind; onAuthorityLoss(error: unknown): void;
}) {
  const t = useTranslations("technicalRequirements");
  const format = useFormat();
  const [page, setPage] = useState(1);
  const [scale, setScale] = useState(0);
  const zoom = zooms[scale]!;
  const image = useQuery({
    queryKey: ["technical-requirements", "image", reader, scope.expectedAccountId, scope.expectedOrganizationId, product, document, page, zoom],
    queryFn: ({ signal }) => readRequirementsPage(scope, product, document, page, zoom, signal, reader),
    ...freshAccess,
    gcTime: 0,
    retry: false,
  });
  const error = image.error;
  useLayoutEffect(() => { if (isAuthorityLoss(error)) onAuthorityLoss(error); }, [error, onAuthorityLoss]);
  const view = image.fetchStatus === "idle" && !image.isError ? image.data : undefined;
  const pages = view?.pages;
  return <>
    <div className="flex flex-wrap items-center justify-between gap-2 border-y py-2">
      <div className="flex items-center gap-2">
        <Button size="icon-sm" variant="outline" aria-label={t("previous")} disabled={page <= 1 || image.isFetching} onClick={() => setPage(page - 1)}><ChevronLeftIcon /></Button>
        <span className="min-w-20 text-center text-xs" aria-live="polite">{pages ? t("pageOf", { page: format.number(page), pages: format.number(pages) }) : t("pageIndex", { page: format.number(page) })}</span>
        <Button size="icon-sm" variant="outline" aria-label={t("next")} disabled={!pages || page >= pages} onClick={() => setPage(page + 1)}><ChevronRightIcon /></Button>
      </div>
      <div className="flex items-center gap-2">
        <Button size="icon-sm" variant="outline" aria-label={t("zoomOut")} disabled={scale === 0} onClick={() => setScale(scale - 1)}><MinusIcon /></Button>
        <span className="min-w-20 text-center text-xs" aria-live="polite">{t(zoom)}</span>
        <Button size="icon-sm" variant="outline" aria-label={t("zoomIn")} disabled={scale === zooms.length - 1} onClick={() => setScale(scale + 1)}><PlusIcon /></Button>
      </div>
    </div>
    <div key={`${page}:${zoom}`} tabIndex={0} role="region" aria-label={t("pageViewport")} className="max-h-[65dvh] min-h-32 overflow-auto rounded-lg bg-muted p-2 outline-offset-2">
      {image.isFetching && <p className="flex items-center gap-2 p-2" role="status"><Spinner />{t("loadingPage")}</p>}
      {image.isError && <Alert variant="destructive">
        <AlertDescription>
          {isAuthorityLoss(error) ? t("sessionChanged") : t("pageUnavailable")}
          {!isAuthorityLoss(error) && <Button variant="link" onClick={() => void image.refetch()}>{t("retry")}</Button>}
        </AlertDescription>
      </Alert>}
      {view && <img src={view.src} draggable={false} onContextMenu={(event) => event.preventDefault()} className={cn("mx-auto h-auto", zoom === "fit" ? "max-w-full" : "max-w-none")}
        alt={t("pageAlt", { kind: t(kind), page: format.number(page) })} />}
    </div>
  </>;
}
