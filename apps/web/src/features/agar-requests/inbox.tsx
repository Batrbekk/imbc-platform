import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useLocation } from "react-router";
import { useLocale, useTranslations } from "use-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { productName } from "@/features/agar-cdp/data";
import { useFormat } from "@/i18n/format";
import { useLiveRefresh, WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
import { cn } from "@/lib/utils";
import { agarScopeKey, useAgarAccess } from "./access";
import { freshAgar, inboxAgarKey, lostAgarAuthority, readInbox, type AgarScope } from "./api";

export function SmeAgarInbox() {
  const access = useAgarAccess("inbox");
  if (!access.scope) return null;
  return <Inbox key={agarScopeKey(access.scope)} scope={access.scope} stamp={access.stamp}
    active={access.ready} sessionError={access.error} refreshSession={() => void access.refresh()} />;
}

function Inbox({ scope, stamp, active, sessionError, refreshSession }:
  { scope: AgarScope; stamp: number; active: boolean; sessionError: unknown; refreshSession: () => void }) {
  const t = useTranslations("agarRequests");
  const statuses = useTranslations("agarCdp.statuses");
  const locale = useLocale();
  const format = useFormat();
  const location = useLocation();
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const after = cursors.at(-1) ?? null;
  const inbox = useQuery({
    ...freshAgar, queryKey: [...inboxAgarKey(scope), after, stamp], enabled: active,
    refetchOnWindowFocus: false, refetchOnReconnect: false,
    queryFn: ({ signal }) => readInbox(scope, after, signal),
  });
  useLiveRefresh(active && !lostAgarAuthority(inbox.error), WORKFLOW_REFRESH_MS, () => {
    if (!inbox.isFetching) return inbox.refetch({ cancelRefetch: false, throwOnError: true });
  });
  const data = active && inbox.isSuccess ? inbox.data : undefined;
  return <Card>
    <CardHeader><CardTitle>{t("inboxTitle")}</CardTitle><CardDescription>{t("inboxIntro")}</CardDescription></CardHeader>
    <CardContent className="space-y-3">
      {(!active && sessionError) || (active && inbox.isError) ? <Alert variant="destructive">
        <AlertDescription>{t("inboxUnavailable")}</AlertDescription>
        <Button size="sm" variant="outline" onClick={!active ? refreshSession : () => void inbox.refetch()}>{t("retry")}</Button>
      </Alert> : !data ? <p role="status">{t("checking")}</p>
        : data.items.length === 0 ? <p className="text-sm text-muted-foreground">{t("inboxEmpty")}</p> :
          <Table aria-label={t("inboxTitle")}>
            <TableHeader><TableRow>
              <TableHead>{t("company")}</TableHead>
              <TableHead>{t("product")}</TableHead>
              <TableHead>{t("status")}</TableHead>
              <TableHead>{t("requestedAt")}</TableHead>
              <TableHead className="sr-only">{t("openWorkflow")}</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {data.items.map((item) => <TableRow key={item.id}>
                <TableCell className="whitespace-normal font-medium">{item.organizationName}</TableCell>
                <TableCell className="whitespace-normal">{productName({ nameEn: item.productNameEn, nameRu: item.productNameRu }, locale) ?? t("unnamedProduct")}</TableCell>
                <TableCell><Badge variant="secondary">{statuses(item.status)}</Badge></TableCell>
                <TableCell>{format.dateTime(item.requestedAt)}</TableCell>
                <TableCell>
                  <Link className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
                    to={`/imbc/profiles/${item.profileId}/agar-cdp?product=${item.productLineIdentityId}`}
                    state={{ from: location.pathname + location.search }}>{t("openWorkflow")}</Link>
                </TableCell>
              </TableRow>)}
            </TableBody>
          </Table>}
      {data && (data.nextAfter || cursors.length > 1) && <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={cursors.length === 1} onClick={() => setCursors((old) => old.slice(0, -1))}>
          {t("previous")}
        </Button>
        <Button size="sm" variant="outline" disabled={!data.nextAfter} onClick={() => setCursors((old) => [...old, data.nextAfter])}>
          {t("next")}
        </Button>
      </div>}
    </CardContent>
  </Card>;
}
