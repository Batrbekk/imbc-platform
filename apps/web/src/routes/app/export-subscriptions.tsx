import type { ExportSubscription, ExportSubscriptionIdentity } from "@imbc/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { ArrowLeftIcon, DownloadIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { PageTitle } from "@/components/app/page-title";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  changeExport, checkFile, downloadLink, exportHistory, filePage, inaccessibleFile, listExports,
  ownerKey, ownerScope, privateQuery, scopeDenied, subscriptionsPath,
} from "@/features/export-subscriptions/api";
import { useFormat } from "@/i18n/format";
import { ApiError } from "@/lib/api";
import { useLiveRefresh, WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
import { useMe } from "@/lib/session";

type Scope = ExportSubscriptionIdentity;
type Refresh = () => Promise<unknown>;
type HistoryCursors = (string | null)[];
const FIRST_PAGE: HistoryCursors = [null];
const blockKey = (scope: Scope) => ["personal-export-subscriptions", ...ownerKey(scope)] as const;

function Status({ message, retry, loaded }: { message: string; retry?: () => void; loaded?: boolean }) {
  const common = useTranslations("common");
  return <Alert data-cabinet-result={loaded ? "catalog-subscriptions" : undefined}><AlertDescription className="flex flex-wrap items-center gap-2">
    <span>{message}</span>
    {retry && <Button variant="outline" size="sm" onClick={retry}>{common("retry")}</Button>}
  </AlertDescription></Alert>;
}

function Pages({ previous, next }: { previous?: () => void; next?: () => void }) {
  const t = useTranslations("catalog");
  if (!previous && !next) return null;
  return <div className="flex justify-end gap-2">
    <Button size="sm" variant="outline" disabled={!previous} onClick={previous}>{t("prev")}</Button>
    <Button size="sm" variant="outline" disabled={!next} onClick={next}>{t("next")}</Button>
  </div>;
}

export function ExportSubscriptionsPage() {
  const t = useTranslations("exportSubscriptions");
  const me = useMe({ revalidateSensitiveView: true });
  const checkingIdentity = me.fetchStatus !== "idle" || me.isPending;
  const scope = ownerScope(me.data);
  return <section className="mx-auto max-w-6xl space-y-5 print:hidden">
    <PageTitle title={t("title")} />
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="space-y-1"><h1 className="font-heading text-2xl font-semibold">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("description")}</p></div>
      <Link className={cn(buttonVariants({ variant: "outline" }))} to="/catalog">{t("backCatalog")}</Link>
    </header>
    {scope ? <Subscriptions key={JSON.stringify(ownerKey(scope))} scope={scope} refresh={me.refetch}
      identity={checkingIdentity ? "checking" : me.isSuccess ? "confirmed" : "denied"} />
      : checkingIdentity ? <p role="status">{t("loading")}</p> : <Status message={t("forbidden")} />}
  </section>;
}

function Subscriptions({ scope, refresh, identity }: {
  scope: Scope; refresh: Refresh; identity: "checking" | "confirmed" | "denied";
}) {
  const t = useTranslations("exportSubscriptions");
  const format = useFormat();
  const client = useQueryClient();
  const [archive, setArchive] = useState(false);
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [selected, setSelected] = useState<string | null>(null);
  const [historyCursors, setHistoryCursors] = useState(FIRST_PAGE);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const [confirmedDenied, setConfirmedDenied] = useState(false);
  const [refreshingSchedule, setRefreshingSchedule] = useState(false);
  const listKey = [...blockKey(scope), "list", archive, cursors.at(-1)];
  const read = useQuery({
    ...privateQuery, enabled: !confirmedDenied && identity === "confirmed",
    queryKey: listKey,
    queryFn: ({ signal }) => listExports(scope, archive, cursors.at(-1) ?? null, signal),
  });
  const mutation = useMutation({
    mutationFn: ({ id, state }: Pick<ExportSubscription, "id" | "state">) => changeExport(scope, id, state),
    onSuccess: async (_, request) => {
      if (request.state === "deleted") { setSelected(null); setCursors([null]); }
      await client.invalidateQueries({ queryKey: blockKey(scope) });
    },
    onError: error => {
      if (scopeDenied(error)) { setConfirmedDenied(true); setSelected(null); void refresh(); }
    },
  });
  const readDenied = scopeDenied(read.error);
  const denied = confirmedDenied || readDenied;
  if (identity === "checking") return <p role="status">{t("loading")}</p>;
  if (identity === "denied") return <Status message={t("forbidden")} />;
  if (denied) return <Status message={t("scopeChanged")} retry={() => {
    if (confirmedDenied) setConfirmedDenied(false);
    mutation.reset();
    void refresh();
    void read.refetch();
  }} />;

  // This subtree is already hidden while the session is unconfirmed. A same-owner
  // background refresh keeps the current page, open card, and delete confirmation intact.
  const checkingList = read.isPending || read.fetchStatus === "paused" || read.isFetching && !refreshingSchedule;
  const refreshSchedule = async () => {
    setRefreshingSchedule(true);
    try {
      await client.fetchQuery({
        queryKey: listKey, queryFn: ({ signal }) => listExports(scope, archive, cursors.at(-1) ?? null, signal, true),
        staleTime: 0, retry: false, gcTime: 0,
      });
    } finally { setRefreshingSchedule(false); }
  };
  const items = checkingList || read.isError ? [] : read.data?.items ?? [];
  return <>
    <Tabs value={archive ? "archive" : "current"} onValueChange={tab => {
      if (mutation.isPending || tab !== "current" && tab !== "archive") return;
      setArchive(tab === "archive"); setCursors([null]); setSelected(null); mutation.reset();
    }}>
      <TabsList><TabsTrigger value="current">{t("current")}</TabsTrigger><TabsTrigger value="archive">{t("archive")}</TabsTrigger></TabsList>
    </Tabs>
    {archive && <p className="text-sm text-muted-foreground">{t("archiveDescription")}</p>}
    {mutation.isError && <Status message={t("changeFailed")} />}
    {checkingList ? <p role="status">{t("loading")}</p> :
      read.isError ? <Status message={t("error")} retry={() => void read.refetch()} /> :
      items.length === 0 ? <Status loaded={!!read.data} message={t(archive ? "archiveEmpty" : "currentEmpty")} /> :
      <div data-cabinet-result="catalog-subscriptions" className="space-y-3">{items.map(item => {
        const opened = selected === item.id;
        const disabled = mutation.isPending;
        return <Card key={item.id}>
          <CardHeader className="gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="min-w-0 [overflow-wrap:anywhere]">{item.name}</CardTitle>
              <Badge variant={item.state === "active" ? "default" : "secondary"}>{t(`states.${item.state}`)}</Badge>
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
              <span>{t(`formats.${item.format}`)} · {t(`periods.${item.period}`)}</span>
              {item.nextRunAt && <span>{t("nextRun", { at: format.dateTime(item.nextRunAt) })}</span>}
              {item.pauseReason === "inactive_account" && <span>{t("inactivePause")}</span>}
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" aria-expanded={opened}
                onClick={() => { setSelected(opened ? null : item.id); setHistoryCursors(FIRST_PAGE); }}>{t(opened ? "hideHistory" : "showHistory")}</Button>
              {!archive && <>
                <Button size="sm" variant="outline" disabled={disabled} onClick={() =>
                  mutation.mutate({ id: item.id, state: item.state === "active" ? "paused" : "active" })}>
                  {t(item.state === "active" ? "pause" : "resume")}
                </Button>
                <AlertDialog open={confirmation === item.id} onOpenChange={open => setConfirmation(open ? item.id : null)}>
                  <AlertDialogTrigger render={<Button size="sm" variant="ghost" disabled={disabled} />}>{t("remove")}</AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader><AlertDialogTitle>{t("confirmRemove")}</AlertDialogTitle>
                      <AlertDialogDescription>{t("removeDescription", { name: item.name })}</AlertDialogDescription></AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
                      <AlertDialogAction variant="destructive" disabled={disabled} onClick={() => {
                        setConfirmation(null);
                        mutation.mutate({ id: item.id, state: "deleted" });
                      }}>{t("remove")}</AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </>}
            </div>
            {opened && <RunHistory scope={scope} item={item} cursors={historyCursors} setCursors={setHistoryCursors}
              refreshSchedule={refreshSchedule} onDenied={() => {
                setConfirmedDenied(true); setSelected(null);
              }} />}
          </CardContent>
        </Card>;
      })}</div>}
    {!checkingList && !read.isError && <Pages
      previous={cursors.length > 1 ? () => { setCursors(old => old.slice(0, -1)); setSelected(null); } : undefined}
      next={read.data?.next ? () => { setCursors(old => [...old, read.data!.next]); setSelected(null); } : undefined} />}
  </>;
}

/** Arm one timer for the next scheduled slot; passive polling starts only when it is due. */
function useDueSlot(at: number | undefined) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (at === undefined || at <= now) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(2_147_483_647, Math.max(0, at - Date.now())));
    return () => clearTimeout(timer);
  }, [at, now]);
  return at !== undefined && at <= now;
}

function RunHistory({ scope, item, cursors, setCursors, refreshSchedule, onDenied }: {
  scope: Scope; item: ExportSubscription; cursors: HistoryCursors;
  setCursors: (change: (old: HistoryCursors) => HistoryCursors) => void;
  refreshSchedule: Refresh; onDenied: () => void;
}) {
  const t = useTranslations("exportSubscriptions");
  const format = useFormat();
  const client = useQueryClient();
  const [refreshingHistory, setRefreshingHistory] = useState(false);
  const after = cursors.at(-1) ?? null;
  const queryKey = [...blockKey(scope), "runs", item.id, after];
  const runs = useQuery({
    ...privateQuery,
    queryKey,
    queryFn: ({ signal }) => exportHistory(scope, item.id, after, signal),
  });
  const denied = scopeDenied(runs.error);
  const unavailable = runs.error instanceof ApiError && (runs.error.status === 404 || runs.error.status === 410);
  const at = item.state === "active" && !after && item.nextRunAt ? Date.parse(item.nextRunAt) : undefined;
  const due = useDueSlot(at);
  const completed = (data: typeof runs.data) => data?.items.some(run => Date.parse(run.scheduledFor) === at) ?? false;
  const waiting = due && !completed(runs.data) && !denied && !unavailable;
  useLiveRefresh(waiting && !runs.isPending, WORKFLOW_REFRESH_MS, async () => {
    setRefreshingHistory(true);
    try {
      const refreshed = await client.fetchQuery({
        queryKey, queryFn: ({ signal }) => exportHistory(scope, item.id, after, signal, true),
        staleTime: 0, retry: false, gcTime: 0,
      });
      if (completed(refreshed)) await refreshSchedule();
    } finally { setRefreshingHistory(false); }
  });
  useEffect(() => { if (denied) onDenied(); }, [denied, onDenied]);
  if (denied) return <Status message={t("scopeChanged")} />;
  if (runs.isPending || runs.fetchStatus === "paused" || runs.isFetching && !refreshingHistory) return <p role="status">{t("loading")}</p>;
  if (runs.isError) return <Status message={t("historyError")} retry={() => void runs.refetch()} />;
  const pending = waiting ? <p role="status" className="text-sm text-muted-foreground">{t("runAwaitingResult")}</p> : null;
  if (!runs.data?.items.length) return pending ?? <Status message={t("historyEmpty")} />;

  return <div className="space-y-3">
    {pending}
    <Table>
      <TableHeader><TableRow><TableHead>{t("runTime")}</TableHead><TableHead>{t("result")}</TableHead>
        <TableHead>{t("rows")}</TableHead><TableHead>{t("file")}</TableHead></TableRow></TableHeader>
      <TableBody>{runs.data.items.map(run => <TableRow key={run.id}>
        <TableCell>{format.dateTime(run.ranAt)}</TableCell>
        <TableCell><Badge variant={run.outcome === "success" ? "secondary" : "destructive"}>{t(`outcomes.${run.outcome}`)}</Badge>
          {run.error && <p className="mt-1 text-xs text-muted-foreground">{t(`failures.${run.error}`)}</p>}</TableCell>
        <TableCell>{run.rowCount === null ? "—" : format.number(run.rowCount)}</TableCell>
        <TableCell>{run.file ? <div className="flex flex-col gap-1">
          <Link className={cn(buttonVariants({ variant: "outline", size: "sm" }), "w-fit")} to={filePage(run.file.id)}>
            <DownloadIcon />{t("openFile")}
          </Link><span className="text-xs text-muted-foreground">{t("availableUntil", { at: format.dateTime(run.file.expiresAt) })}</span>
        </div> : <span className="text-muted-foreground">{t("notDownloadable")}</span>}</TableCell>
      </TableRow>)}</TableBody>
    </Table>
    <Pages previous={cursors.length > 1 ? () => setCursors(old => old.slice(0, -1)) : undefined}
      next={runs.data.next ? () => setCursors(old => [...old, runs.data!.next]) : undefined} />
  </div>;
}

export function ExportSubscriptionFilePage() {
  const t = useTranslations("exportSubscriptions");
  const me = useMe({ revalidateSensitiveView: true });
  const checkingIdentity = me.fetchStatus !== "idle" || me.isPending;
  const scope = ownerScope(me.isSuccess && !checkingIdentity ? me.data : undefined);
  const parsed = z.uuid().safeParse(useParams().fileId);
  return <section className="mx-auto max-w-xl space-y-4 print:hidden">
    <PageTitle title={t("fileTitle")} />
    <Link className={cn(buttonVariants({ variant: "outline" }))} to={subscriptionsPath}><ArrowLeftIcon />{t("title")}</Link>
    <Card><CardHeader><CardTitle><h1>{t("fileTitle")}</h1></CardTitle></CardHeader>
      <CardContent>
        {!parsed.success ? <Status message={t("unavailable")} />
          : scope ? <OwnedFile key={JSON.stringify([...ownerKey(scope), parsed.data])} scope={scope} id={parsed.data} refresh={me.refetch} />
          : checkingIdentity ? <p role="status">{t("loading")}</p> : <Status message={t("forbidden")} />}
      </CardContent>
    </Card>
  </section>;
}

function OwnedFile({ scope, id, refresh }: { scope: Scope; id: string; refresh: Refresh }) {
  const t = useTranslations("exportSubscriptions");
  const file = useQuery({ ...privateQuery, queryKey: [...blockKey(scope), "file", id],
    queryFn: ({ signal }) => checkFile(scope, id, signal) });
  const denied = scopeDenied(file.error);
  const checkIdentity = denied || file.error instanceof ApiError && file.error.status === 409;
  useEffect(() => { if (checkIdentity) void refresh(); }, [checkIdentity, refresh]);
  if (file.fetchStatus !== "idle" || file.isPending) return <p role="status">{t("loading")}</p>;
  if (denied || inaccessibleFile(file.error)) return <Status message={t("unavailable")} />;
  if (file.isError || !file.data) return <Status message={t("fileError")} retry={() => void file.refetch()} />;
  return <div className="space-y-4">
    <p className="text-sm text-muted-foreground">{t("fileDescription", { type: t(`formats.${file.data}`) })}</p>
    <a className={cn(buttonVariants())} href={downloadLink(scope, id)}><DownloadIcon />{t("download")}</a>
  </div>;
}
