import {
  can,
  technicalRequirementsIdSchema,
  type TechnicalRequirementsAdminDetail,
  type TechnicalRequirementsAdminList,
} from "@imbc/contracts";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRightIcon, FileTextIcon, PlusIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { useLocale, useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import {
  activeDocument,
  adminAuthorityLost,
  adminProduct,
  adminProducts,
  adminRequirementsRoute,
  commodityGroups,
  currentAdminView,
  maintainRequirements,
  requirementsAdminIssue,
  type Maintenance,
  type Product,
  type Reviewer,
} from "@/features/technical-requirements/admin-data";
import { MaintenanceDialog, type Editor } from "@/features/technical-requirements/admin-dialogs";
import { useFormat } from "@/i18n/format";
import { meKey, useMe } from "@/lib/session";
import { cn } from "@/lib/utils";

const rootKey = (reviewer: Reviewer) =>
  ["admin-technical-requirements", reviewer.expectedAccountId, reviewer.expectedOrganizationId] as const;
const kinds = ["str", "ktre"] as const;
const historyBasis = (product: Product) => JSON.stringify([product.retiredAt, ...kinds.map(kind => activeDocument(product, kind)?.id ?? null)]);

export function Component() {
  const t = useTranslations("technicalRequirementsAdmin");
  const me = useMe({ revalidateSensitiveView: true });
  const account = me.data?.user;
  const allowed =
    !!account &&
    account.role === "expert" &&
    account.organizationType === "imbc" &&
    !!can(account.role, "forecast.publish", "f_forecast");
  return (
    <section className="mx-auto w-full max-w-6xl space-y-6 print:hidden">
      <PageTitle title={t("title")} />
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight lg:text-3xl">{t("title")}</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">{t("intro")}</p>
      </header>
      {me.fetchStatus !== "idle" ? (
        <Loading />
      ) : me.isError || !allowed ? (
        <Alert variant="destructive">
          <AlertDescription>{t("notAllowed")}</AlertDescription>
        </Alert>
      ) : (
        <Workspace
          key={`${account.id}:${account.organizationId}`}
          reviewer={{ expectedAccountId: account.id, expectedOrganizationId: account.organizationId }}
        />
      )}
    </section>
  );
}

/** Название группы продукта; пока справочник групп не загружен — нейтральная заготовка, не «недоступна» (C-46, W-11). */
function GroupName({ id, groupById }: { id: string; groupById: Map<string, string> | undefined }) {
  const t = useTranslations("technicalRequirementsAdmin");
  if (!groupById)
    return (
      <span data-group-loading="">
        <span aria-hidden="true" data-slot="skeleton" className="inline-block h-3 w-24 animate-pulse rounded-md bg-muted align-middle" />
        <span className="sr-only">{t("groupLoading")}</span>
      </span>
    );
  return <>{groupById.get(id) ?? t("unknownGroup")}</>;
}

function Loading() {
  const t = useTranslations("technicalRequirementsAdmin");
  return (
    <p className="flex items-center gap-2 text-sm" role="status">
      <Spinner />
      {t("loading")}
    </p>
  );
}

function Failure({ error, refresh }: { error: unknown; refresh(): void }) {
  const t = useTranslations("technicalRequirementsAdmin");
  return (
    <Alert variant="destructive">
      <AlertDescription>
        <p>{t(requirementsAdminIssue(error))}</p>
        <Button type="button" variant="link" className="h-auto p-0" onClick={refresh}>
          {t("refresh")}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function Workspace({ reviewer }: { reviewer: Reviewer }) {
  const t = useTranslations("technicalRequirementsAdmin");
  const locale = useLocale();
  const navigate = useNavigate();
  const client = useQueryClient();
  const { productId } = useParams<{ productId?: string }>();
  const selected = technicalRequirementsIdSchema.safeParse(productId);
  const key = rootKey(reviewer);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [saved, setSaved] = useState(false);
  const [detailAuthorityLoss, setDetailAuthorityLoss] = useState<unknown>();
  const products = useInfiniteQuery({
    queryKey: [...key, "products"],
    initialPageParam: null as string | null,
    getNextPageParam: (value: TechnicalRequirementsAdminList) => value.nextAfter,
    queryFn: ({ pageParam, signal }) => adminProducts(reviewer, pageParam, signal),
    ...currentAdminView,
  });
  const groups = useQuery({
    queryKey: [...key, "groups", locale],
    queryFn: ({ signal }) => commodityGroups(locale, signal),
    enabled: products.isSuccess,
    ...currentAdminView,
  });
  const change = useMutation({
    mutationFn: (operation: Maintenance) => maintainRequirements(reviewer, operation),
    retry: false,
    onSuccess: () => client.resetQueries({ queryKey: key }),
  });
  function refresh() {
    setEditor(null);
    setSaved(false);
    setDetailAuthorityLoss(undefined);
    change.reset();
    void client.resetQueries({ queryKey: key });
    void client.invalidateQueries({ queryKey: meKey, exact: true });
  }
  function submit(operation: Maintenance) {
    if (change.isPending) return;
    change.mutate(operation, {
      onSuccess: (id) => {
        setEditor(null);
        setSaved(true);
        if (productId !== id) void navigate(`${adminRequirementsRoute}/${id}`);
      },
    });
  }
  function edit(next: Editor) {
    change.reset();
    setSaved(false);
    setEditor(next);
  }

  if (detailAuthorityLoss || adminAuthorityLost(change.error) || adminAuthorityLost(products.error)) {
    return <Failure error={detailAuthorityLoss || change.error || products.error} refresh={refresh} />;
  }
  if (products.isError && !products.isFetchNextPageError) return <Failure error={products.error} refresh={refresh} />;
  if (!products.data || (products.fetchStatus !== "idle" && !products.isFetchingNextPage)) return <Loading />;
  // До ответа справочника групп карта не задана: подпись — загрузка; «недоступна» — по готовому списку или отказу (C-46).
  const groupById = groups.isSuccess
    ? new Map(groups.data.map((group) => [group.id, group.name]))
    : groups.isError
      ? new Map<string, string>()
      : undefined;
  const rows = [
    ...new Map(products.data.pages.flatMap((page) => page.items).map((product) => [product.id, product])).values(),
  ];

  return (
    <div data-cabinet-result={groups.isSuccess && !products.isError ? "admin-technical-requirements" : undefined} className="space-y-4">
      {saved && (
        <Alert role="status">
          <AlertDescription>{t("saved")}</AlertDescription>
        </Alert>
      )}
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(17rem,2fr)_minmax(0,3fr)]">
        <Card className={selected.success ? "max-lg:hidden" : undefined}>
          <CardHeader>
            <CardTitle>{t("products")}</CardTitle>
            <CardDescription>{t("productsDescription")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Button
              type="button"
              size="sm"
              disabled={groups.fetchStatus !== "idle" || !groups.data?.length}
              onClick={() => edit({ type: "create" })}
            >
              <PlusIcon />
              {t("create")}
            </Button>
            {groups.isError && <Failure error={groups.error} refresh={() => void groups.refetch()} />}
            {!groups.isError && groups.data?.length === 0 && (
              <p className="text-sm text-muted-foreground">{t("noGroups")}</p>
            )}
            {!rows.length && <p className="text-sm text-muted-foreground">{t("noProducts")}</p>}
            <ul className="divide-y">
              {rows.map((product) => (
                <li key={product.id}>
                  <Link
                    to={`${adminRequirementsRoute}/${product.id}`}
                    aria-current={selected.success && selected.data === product.id ? "page" : undefined}
                    className="flex min-h-11 items-center justify-between gap-2 rounded-md px-1 py-2 text-sm hover:bg-muted aria-[current=page]:bg-muted"
                  >
                    <span className="min-w-0 space-y-1">
                      <span className="block font-medium [overflow-wrap:anywhere]">{product.productLabel}</span>
                      <span className="block text-xs text-muted-foreground">
                        <GroupName id={product.commodityGroupId} groupById={groupById} />
                      </span>
                      <span className="flex flex-wrap gap-1">
                        {kinds.map((kind) =>
                          activeDocument(product, kind) ? (
                            <Badge key={kind} variant="outline">
                              {t(kind)}
                            </Badge>
                          ) : null,
                        )}
                      </span>
                    </span>
                    {product.retiredAt ? (
                      <Badge variant="secondary">{t("retired")}</Badge>
                    ) : (
                      <ChevronRightIcon className="size-4 shrink-0" aria-hidden="true" />
                    )}
                  </Link>
                </li>
              ))}
            </ul>
            {products.isFetchNextPageError && (
              <Failure error={products.error} refresh={() => void products.fetchNextPage()} />
            )}
            {products.hasNextPage && (
              <Button
                type="button"
                variant="outline"
                disabled={products.fetchStatus !== "idle"}
                onClick={() => void products.fetchNextPage()}
              >
                {t("moreProducts")}
              </Button>
            )}
          </CardContent>
        </Card>
        {selected.success ? (
          <Detail
            key={selected.data}
            reviewer={reviewer}
            id={selected.data}
            groupById={groupById}
            edit={edit}
            loseAuthority={setDetailAuthorityLoss}
          />
        ) : (
          <Card className="max-lg:hidden">
            <CardContent className="text-sm text-muted-foreground">
              {t(productId ? "missing" : "pickProduct")}
            </CardContent>
          </Card>
        )}
      </div>
      {editor && (editor.type === "create" || (selected.success && editor.product.id === selected.data)) && (
        <MaintenanceDialog
          editor={editor}
          groups={groups.data ?? []}
          pending={change.isPending}
          error={change.error}
          close={() => setEditor(null)}
          refresh={refresh}
          submit={submit}
        />
      )}
    </div>
  );
}

function Detail({
  reviewer,
  id,
  edit,
  groupById,
  loseAuthority,
}: {
  reviewer: Reviewer;
  id: string;
  edit(editor: Editor): void;
  groupById: Map<string, string> | undefined;
  loseAuthority(error: unknown): void;
}) {
  const t = useTranslations("technicalRequirementsAdmin");
  const format = useFormat();
  const queryClient = useQueryClient();
  const detail = useInfiniteQuery({
    queryKey: [...rootKey(reviewer), "product", id],
    initialPageParam: null as string | null,
    getNextPageParam: (value: TechnicalRequirementsAdminDetail) => value.nextAfter,
    queryFn: ({ pageParam, signal }) => adminProduct(reviewer, id, pageParam, signal),
    ...currentAdminView,
  });
  const error = detail.error;
  const pages = detail.data?.pages;
  const first = pages?.[0]?.product;
  const [params, setParams] = useSearchParams();
  const replaceKind = params.get("replace");
  useEffect(() => {
    if (!first || first.retiredAt || detail.fetchStatus !== "idle" || (replaceKind !== "str" && replaceKind !== "ktre")) return;
    const clear = new URLSearchParams(params);
    clear.delete("replace");
    setParams(clear, {replace:true});
    edit({ type:"upload", product:first, kind:replaceKind });
  }, [detail.fetchStatus, first, replaceKind, params, setParams, edit]);
  const historyChanged = Boolean(first && pages?.some(page => historyBasis(page.product) !== historyBasis(first)));
  useEffect(() => {
    if (adminAuthorityLost(error)) loseAuthority(error);
  }, [error, loseAuthority]);
  useEffect(() => {
    if (historyChanged) void queryClient.resetQueries({ queryKey: [...rootKey(reviewer), "product", id], exact: true });
  }, [historyChanged, queryClient, reviewer, id]);
  if (adminAuthorityLost(error) || (detail.isError && !detail.isFetchNextPageError))
    return <Failure error={detail.error} refresh={() => void detail.refetch()} />;
  if (!detail.data || historyChanged || detail.fetchStatus === "paused" || (detail.fetchStatus !== "idle" && !detail.isFetchingNextPage)) return <Loading />;
  const product = detail.data.pages.at(-1)!.product;
  const history = [
    ...new Map(detail.data.pages.flatMap((page) => page.history).map((file) => [file.id, file])).values(),
  ];
  return (
    <Card className="min-w-0">
      <CardHeader>
        <Link
          className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "-ml-2 w-fit")}
          to={adminRequirementsRoute}
        >
          {t("closeProduct")}
        </Link>
        <CardDescription>
          <GroupName id={product.commodityGroupId} groupById={groupById} />
        </CardDescription>
        <CardTitle className="text-lg [overflow-wrap:anywhere]">{product.productLabel}</CardTitle>
        {product.retiredAt ? (
          <Badge variant="secondary">{t("retiredOn", { date: format.dateTime(product.retiredAt) })}</Badge>
        ) : (
          <div className="flex flex-wrap gap-2 pt-1">
            <Button type="button" variant="outline" size="sm" onClick={() => edit({ type: "rename", product })}>
              {t("rename")}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => edit({ type: "retire", product })}>
              {t("retire")}
            </Button>
          </div>
        )}
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="space-y-2">
          <h2 className="font-medium">{t("files")}</h2>
          <ul className="divide-y rounded-lg border px-3">
            {kinds.map((kind) => {
              const file = activeDocument(product, kind);
              return (
                <li className="flex flex-wrap items-center justify-between gap-2 py-3" key={kind}>
                  <span className="space-y-0.5 text-sm">
                    <span className="flex items-center gap-2 font-medium">
                      <FileTextIcon className="size-4" aria-hidden="true" />
                      {t(kind)}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {file ? t("publishedOn", { date: format.dateTime(file.uploadedAt) }) : t("notPublished")}
                    </span>
                  </span>
                  {!product.retiredAt && (
                    <span className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => edit({ type: "upload", product, kind })}
                      >
                        {t(file ? "replaceTitle" : "uploadTitle", { kind: t(kind) })}
                      </Button>
                      {file && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => edit({ type: "remove", product, kind })}
                        >
                          {t("removeTitle", { kind: t(kind) })}
                        </Button>
                      )}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
        <div className="space-y-2">
          <h2 className="font-medium">{t("history")}</h2>
          {!history.length && <p className="text-sm text-muted-foreground">{t("noHistory")}</p>}
          <ul className="divide-y">
            {history.map((item) => (
              <li key={item.id} className="flex flex-wrap items-start justify-between gap-2 py-2 text-sm">
                <span className="font-medium">{t(item.kind)}</span>
                <span>{t("publishedOn", { date: format.dateTime(item.uploadedAt) })}</span>
                {item.removedAt ? (
                  <span className="text-muted-foreground">
                    {t("removedOn", { date: format.dateTime(item.removedAt) })}
                  </span>
                ) : (
                  <Badge variant="secondary">{t("published")}</Badge>
                )}
              </li>
            ))}
          </ul>
          {detail.isFetchNextPageError && <Failure error={detail.error} refresh={() => void detail.fetchNextPage()} />}
          {detail.hasNextPage && (
            <Button
              type="button"
              variant="outline"
              disabled={detail.fetchStatus !== "idle"}
              onClick={() => void detail.fetchNextPage()}
            >
              {t("moreHistory")}
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
