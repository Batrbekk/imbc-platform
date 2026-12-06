import {LegacyNdaText,NdaEditions} from '@/features/admin-portal/nda-editions';
import { ErrorState } from '@/portal/ui/error-state';
import {AdminContentFrame} from '@/features/admin-portal/content-frame';
import {MobileCardList,MobileRowCard} from '@/portal/ui/mobile-cards';
import {SMALL_SCREEN_QUERY,useSmallScreen} from '@/portal/ui/use-small-screen';
import {
  can,
  ndaAdminScopeHeaders,
  ndaPublicationReceiptSchema,
  ndaVersionDetailSchema,
  ndaVersionPageSchema,
  publishNdaVersionInputSchema,
  type NdaAdminScope,
  type PublishNdaVersionInput,
} from "@imbc/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { PageTitle } from "@/components/app/page-title";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { useMe,type Me } from "@/lib/session";
import { Panel } from "@/portal/ui/panel";

const privateRead = { retry: false, gcTime: 0, staleTime: 0, refetchOnMount: "always" } as const;
const lostSession = (e: unknown) =>
  e instanceof ApiError && (e.status === 401 || e.status === 403 || e.code === "nda_admin_changed");

export function Component() {
  return <AdminContentFrame current="nda"><NdaPage role="administrator" /></AdminContentFrame>;
}

export function DirectorComponent() {
  return <NdaPage role="director" />;
}

function NdaPage({ role }: { role: "administrator" | "director" }) {
  const t = useTranslations("ndaAdmin");
  const me = useMe({ revalidateSensitiveView: true });
  const account = me.data?.user;
  const canPublish = role === "administrator";
  const allowed =
    account?.role === role &&
    account.organizationType === "imbc" &&
    !!can(account.role, canPublish ? "forecast.manage" : "forecast.read", "f_forecast");
  const checking = me.fetchStatus !== "idle";
  return (
    <section className={canPublish&&me.data?.ndaPortalEditor?"space-y-4 print:hidden":"mx-auto w-full max-w-5xl space-y-6 print:hidden"}>
      <PageTitle title={t("title")} />
      {!(canPublish&&me.data?.ndaPortalEditor)&&<header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight lg:text-3xl">{t("title")}</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">{t(canPublish ? "intro" : "directorIntro")}</p>
      </header>}
      {allowed && (!me.isError || !(me.error instanceof ApiError && me.error.status === 401)) ? (
        <Workspace
          key={`${role}:${account.id}:${account.organizationId}`}
          scope={{ accountId: account.id, organizationId: account.organizationId }}
          canPublish={canPublish}
          modern={canPublish&&!!me.data?.ndaPortalEditor}
          checking={checking || me.isError}
          verify={async () => {
            const fresh = await me.refetch();
            return (
              !fresh.isError &&
              fresh.data?.user.id === account.id &&
              fresh.data.user.organizationId === account.organizationId &&
              fresh.data.user.role === role &&
              fresh.data.user.organizationType === "imbc"
            );
          }}
        />
      ) : checking ? (
        <p role="status">{t("checking")}</p>
      ) : (
        <Alert variant="destructive">
          <AlertDescription>{t(canPublish ? "notAllowed" : "directorNotAllowed")}</AlertDescription>
        </Alert>
      )}
    </section>
  );
}

function Workspace({
  scope,
  canPublish,modern,
  checking,
  verify,
}: {
  scope: NdaAdminScope;
  canPublish: boolean;modern:boolean;
  checking: boolean;
  verify: () => Promise<boolean>;
}) {
  const t = useTranslations("ndaAdmin");
  const small=useSmallScreen(), editable=canPublish&&!small&&!modern;
  const format = useFormat();
  const queryClient = useQueryClient();
  const endpoint = canPublish ? "/v1/admin/nda/versions" : "/v1/imbc/nda/versions";
  const editorId = useId();
  const [draft, setDraft] = useState("");
  const [proposal, setProposal] = useState<PublishNdaVersionInput>();
  const [cursors, setCursors] = useState<number[]>([]);
  const [selected, select] = useState<number>();
  const [published, setPublished] = useState<number>();
  const [conflict, setConflict] = useState(false);
  const [rejected, setRejected] = useState<"publishRejected" | "versionLimit">();
  const [authorityDenied, setAuthorityDenied] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const before = cursors.at(-1);
  const headers = {
    [ndaAdminScopeHeaders.account]: scope.accountId,
    [ndaAdminScopeHeaders.organization]: scope.organizationId,
  };
  const key = ["nda-versions", endpoint, scope.accountId, scope.organizationId] as const;

  async function scopedRead<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      if (lostSession(error)) setAuthorityDenied(true);
      throw error;
    }
  }

  const head = useQuery({
    ...privateRead,
    enabled: !checking && !authorityDenied,
    queryKey: [...key, "head"],
    queryFn: ({ signal }) =>
      scopedRead(async () => ndaVersionPageSchema.parse(await api<unknown>(endpoint, { signal, headers }))),
  });
  const history = useQuery({
    ...privateRead,
    enabled: !checking && !authorityDenied && before !== undefined,
    queryKey: [...key, "history", before],
    queryFn: ({ signal }) =>
      scopedRead(async () =>
        ndaVersionPageSchema.parse(await api<unknown>(`${endpoint}?beforeVersion=${before}`, { signal, headers })),
      ),
  });
  const detail = useQuery({
    ...privateRead,
    enabled: !checking && !authorityDenied && selected !== undefined,
    queryKey: [...key, "version", selected],
    queryFn: ({ signal }) =>
      scopedRead(async () => {
        const result = ndaVersionDetailSchema.parse(await api<unknown>(`${endpoint}/${selected}`, { signal, headers }));
        if (result.versionNumber !== selected) throw new Error("Unexpected NDA version");
        return result;
      }),
  });
  const publish = useMutation({
    retry: false,
    mutationFn: async (intent: PublishNdaVersionInput) => {
      if (!canPublish || window.matchMedia(SMALL_SCREEN_QUERY).matches || !(await verify()) || window.matchMedia(SMALL_SCREEN_QUERY).matches)
        throw new ApiError(409, "nda_admin_changed", "NDA publisher session changed");
      const receipt = ndaPublicationReceiptSchema.parse(
        await api<unknown>(endpoint, { method: "POST", json: intent, headers }),
      );
      if (receipt.publishedBy !== scope.accountId || receipt.previousVersionNumber !== intent.previousVersionNumber)
        throw new Error("Unexpected NDA publication receipt");
      return receipt;
    },
    onSuccess: (receipt) => {
      setPublished(receipt.versionNumber);
      setDraft("");
      setProposal(undefined);
      setCursors([]);
      select(receipt.versionNumber);
      void head.refetch();
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === "nda_version_changed") {
        setConflict(true);
        setProposal(undefined);
        setCursors([]);
        void head.refetch();
      } else if (error instanceof ApiError && !lostSession(error) && [400, 409, 422].includes(error.status)) {
        setRejected(error.code === "nda_version_limit" ? "versionLimit" : "publishRejected");
        setProposal(undefined);
      }
      if (lostSession(error)) {
        setAuthorityDenied(true);
        void verify();
      }
    },
  });

  if (checking)
    return (
      <div className="flex items-center gap-2">
        <p role="status">{t("checking")}</p>
        <Button variant="outline" size="sm" onClick={() => void verify()}>
          {t("refresh")}
        </Button>
      </div>
    );
  async function recover() {
    if (recovering) return;
    setAuthorityDenied(true);
    setRecovering(true);
    try {
      if (!(await verify())) return;
      // A first fetch with no cached data may otherwise be shared with refetch().
      await queryClient.cancelQueries({ queryKey: key });
      const reads = [
        head.refetch(),
        ...(before !== undefined ? [history.refetch()] : []),
        ...(selected !== undefined ? [detail.refetch()] : []),
      ];
      if (!(await Promise.all(reads)).every((result) => result.isSuccess)) return;
      publish.reset();
      setAuthorityDenied(false);
    } finally {
      setRecovering(false);
    }
  }
  if (
    authorityDenied ||
    lostSession(head.error) ||
    lostSession(history.error) ||
    lostSession(detail.error) ||
    lostSession(publish.error)
  )
    return (
      <Alert variant="destructive">
        <AlertDescription>{t("sessionChanged")}</AlertDescription>
        <Button className="mt-2" size="sm" variant="outline" disabled={recovering} onClick={() => void recover()}>
          {t("refresh")}
        </Button>
      </Alert>
    );

  const page = before === undefined ? head : history;
  const current = head.data?.items.find((version) => version.isCurrent);
  const basisReady = head.isSuccess && !head.isFetching && (current !== undefined || head.data?.items.length === 0);
  const draftValid = draft.trim().length > 0 && draft.length <= 50_000 && !draft.includes("\0");
  function preview(event: FormEvent) {
    event.preventDefault();
    if (!basisReady || proposal || publish.isPending) return;
    const input = publishNdaVersionInputSchema.safeParse({
      operationKey: crypto.randomUUID(),
      previousVersionNumber: current?.versionNumber ?? null,
      body: draft,
    });
    if (!input.success) return;
    publish.reset();
    setConflict(false);
    setRejected(undefined);
    setPublished(undefined);
    setProposal(input.data);
  }

  // ADM-10: версии не прочитаны — одно состояние ошибки вместо двух карточек с ошибкой.
  if (!modern && head.isError && page === head) return <Failure retry={() => void head.refetch()} />;
  return (
    <div className="space-y-6">
      {modern&&<NdaEditions scope={scope} legacyCurrent={current?{version:current.versionNumber,date:current.publishedAt,open:()=>select(current.versionNumber)}:undefined} legacy={head.data?.items.map(v=>({version:v.versionNumber,publishedAt:v.publishedAt,current:v.isCurrent,author:v.publishedByName??null,publisher:v.publishedBy}))} openLegacy={select} verify={async()=>{
        const f=await api<Me>('/auth/me');
        return f.user.id===scope.accountId&&f.user.organizationId===scope.organizationId&&f.user.role==='administrator'&&f.user.organizationType==='imbc'&&f.gates.mfa&&f.gates.responsibility&&!f.gates.initialNdaRequired&&f.ndaPortalEditor===true;
      }}/>}
      {published !== undefined && (
        <p role="status" className="text-sm">
          {t("published", { version: format.number(published) })}
        </p>
      )}
      {conflict && (
        <Alert>
          <AlertDescription>{t("versionChanged")}</AlertDescription>
        </Alert>
      )}
      {rejected && (
        <Alert variant="destructive">
          <AlertDescription>{t(rejected)}</AlertDescription>
        </Alert>
      )}
      {editable && (
        <Card>
          <CardHeader>
            <CardTitle>{t("newVersion")}</CardTitle>
          </CardHeader>
          <CardContent>
            {head.isError ? (
              <Failure retry={() => void head.refetch()} />
            ) : head.isPending ? (
              <p role="status">{t("loading")}</p>
            ) : (
              <form onSubmit={preview} className="space-y-4">
                <p className="text-sm text-muted-foreground">
                  {current === undefined
                    ? t("noCurrent")
                    : t("currentBasis", { version: format.number(current.versionNumber) })}
                </p>
                <div className="space-y-2">
                  <Label htmlFor={editorId}>{t("body")}</Label>
                  <Textarea
                    id={editorId}
                    className="min-h-40"
                    value={draft}
                    maxLength={50_000}
                    disabled={!!proposal}
                    onChange={(event) => setDraft(event.target.value)}
                    aria-describedby={`${editorId}-hint`}
                  />
                  <p id={`${editorId}-hint`} className="text-sm text-muted-foreground">
                    {t("bodyHint")}
                  </p>
                </div>
                <Button
                  type="submit"
                  disabled={!basisReady || !draftValid || !!proposal || rejected === "versionLimit"}
                >
                  {t("review")}
                </Button>
              </form>
            )}
          </CardContent>
        </Card>
      )}
      {modern && selected !== undefined && (
        <Panel open kind="nda-legacy" icon="file-text" title={t("viewVersion", { version: format.number(selected) })} onClose={() => select(undefined)}>
          {detail.isPending ? (
            <p role="status">{t("loading")}</p>
          ) : detail.isError ? (
            <Failure retry={() => void detail.refetch()} />
          ) : (
            detail.data && <LegacyNdaText key={detail.data.versionNumber} body={detail.data.body} />
          )}
        </Panel>
      )}
      {/* В портальном редакторе (прототип) исторические версии — строки таблицы «Все версии NDA». */}
      {!modern && <Card>
        <CardHeader>
          <CardTitle>{t("history")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {page.isPending ? (
            <p role="status">{t("loading")}</p>
          ) : page.isError ? (
            <Failure retry={() => void page.refetch()} />
          ) : (
            <>
              {page.data?.items.length && small ? (
                <div data-cabinet-result="nda-versions">
                  <MobileCardList label={t("history")}>{page.data.items.map(v => (
                    <MobileRowCard key={v.id} title={t("viewVersion", { version: format.number(v.versionNumber) })}
                      open={{fa: "pub-history-view", fv: String(v.versionNumber), onClick: () => select(v.versionNumber)}}
                      badges={[<Badge key="status" variant={v.isCurrent ? "default" : "secondary"}>{t(v.isCurrent ? "current" : "previous")}</Badge>]}
                      fields={[{label: t("publishedAt"), value: format.dateTime(v.publishedAt)}]}/>
                  ))}</MobileCardList>
                </div>
              ) : page.data?.items.length ? (
                <Table data-cabinet-result="nda-versions">
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("version")}</TableHead>
                      <TableHead>{t("publishedAt")}</TableHead>
                      <TableHead>{t("status")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {page.data.items.map((v) => (
                      <TableRow key={v.id}>
                        <TableCell>
                          <Button
                            variant="link"
                            size="sm"
                            onClick={() => select(v.versionNumber)}
                            aria-pressed={selected === v.versionNumber}
                          >
                            {t("viewVersion", { version: format.number(v.versionNumber) })}
                          </Button>
                        </TableCell>
                        <TableCell>{format.dateTime(v.publishedAt)}</TableCell>
                        <TableCell>
                          <Badge variant={v.isCurrent ? "default" : "secondary"}>
                            {t(v.isCurrent ? "current" : "previous")}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <p data-cabinet-result={page.data ? "nda-versions" : undefined} className="text-sm text-muted-foreground">{t("empty")}</p>
              )}
              <div className="flex flex-wrap gap-2">
                {before !== undefined && (
                  <Button variant="outline" onClick={() => setCursors((prev) => prev.slice(0, -1))}>
                    {t("newer")}
                  </Button>
                )}
                {page.data?.nextBeforeVersion != null && (
                  <Button
                    variant="outline"
                    onClick={() => setCursors((prev) => [...prev, page.data!.nextBeforeVersion!])}
                  >
                    {t("older")}
                  </Button>
                )}
              </div>
            </>
          )}
          {selected !== undefined &&
            (detail.isPending ? (
              <p role="status">{t("loading")}</p>
            ) : detail.isError ? (
              <Failure retry={() => void detail.refetch()} />
            ) : (
              <div className="space-y-2 rounded-md border p-4">
                <h2 className="font-semibold">{t("viewVersion", { version: format.number(selected) })}</h2>
                <p className="max-h-80 overflow-y-auto whitespace-pre-wrap break-words text-sm" tabIndex={0}>
                  {detail.data?.body}
                </p>
              </div>
            ))}
        </CardContent>
      </Card>}
      {editable && (
        <AlertDialog
          open={!!proposal}
          onOpenChange={(open) => {
            if (!open && !publish.isPending && !publish.isError) setProposal(undefined);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("confirmTitle")}</AlertDialogTitle>
              <AlertDialogDescription>{t("confirmDescription")}</AlertDialogDescription>
            </AlertDialogHeader>
            <p
              className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border p-3 text-sm"
              tabIndex={0}
            >
              {proposal?.body}
            </p>
            {publish.isError && (
              <Alert variant="destructive">
                <AlertDescription>{t("confirmFailed")}</AlertDescription>
              </Alert>
            )}
            <AlertDialogFooter>
              {!publish.isError ? (
                <AlertDialogCancel disabled={publish.isPending}>{t("cancel")}</AlertDialogCancel>
              ) : null}
              <Button disabled={publish.isPending || !proposal} onClick={() => proposal && publish.mutate(proposal)}>
                {t(publish.isPending ? "publishing" : publish.isError ? "retrySame" : "publish")}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}

/** ADM-10: ошибка чтения — `ui.empty` прототипа (`ErrorState`), как у основного вида «Версии NDA». */
function Failure({ retry }: { retry: () => void }) {
  const t = useTranslations("ndaAdmin");
  return <ErrorState title={t("loadFailed")} onRetry={retry} />;
}
