import { activityAuditViewer, activitySnapshotPageSchema, auditPageSchema, auditQuerySchema, can, PROFILE_STATUSES, UPDATE_STATUSES } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { almatyDateBoundary, useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { useMe, type Me } from "@/lib/session";

const pageSize = 25;
const maxOffset = 10_000_000;
const fields = ["userId", "organizationId", "objectType", "objectId", "action", "from", "to"] as const;
const hint = {
  userId: "UUID", organizationId: "UUID", objectType: "lps_entry", objectId: undefined,
  action: "lps.edit", from: undefined, to: undefined,
};
const empty = "—";
type View = "full" | "lps" | "snapshots";
type Period = "week" | "month";
type Filters = URLSearchParams;

export function AuditPage() { return <AuditScreen view="full" />; }
export function LpsAuditPage() { return <AuditScreen view="lps" />; }
export function ActivitySnapshotsPage() { return <AuditScreen view="snapshots" />; }

function AuditScreen({ view }: { view: View }) {
  const t = useTranslations("audit");
  const me = useMe();
  const user = me.isError ? undefined : me.data?.user;
  const allowed = user?.organizationType === "imbc" && (view === "lps"
    ? user.role !== "operator" && Boolean(can(user.role, "lps.read", "g_lps"))
    : (view !== "snapshots" || user.role === "director") && Boolean(can(user.role, "audit.read", "e_administration")));
  const title = t(view === "lps" ? "lpsTitle" : view === "snapshots" ? "snapshots" : "title");

  return (
    <section className="min-w-0 space-y-5">
      <PageTitle title={title} />
      <header className="space-y-1">
        <h1 className="font-heading text-2xl font-semibold">{title}</h1>
        {allowed && <p className="text-sm text-muted-foreground">{t(view === "snapshots" ? "snapshotIntro" : view === "lps" ? "lpsIntro" : user.role === "director" ? "fullIntro" : "adminIntro")}</p>}
      </header>
      {!allowed ? <Alert variant="destructive"><AlertDescription>{t("forbidden")}</AlertDescription></Alert> : (
        <AuditContent key={JSON.stringify([user.id, user.organizationId, user.role, view])} user={user} view={view} refetchSession={me.refetch} />
      )}
    </section>
  );
}

function AuditContent({ user, view, refetchSession }: { user: Me["user"]; view: View; refetchSession: () => Promise<unknown> }) {
  const t = useTranslations("audit");
  const profileStatus = useTranslations("profile.statusValue");
  const freshness = useTranslations("catalog.status");
  const format = useFormat();
  const [offset, setOffset] = useState(0);
  const [filters, setFilters] = useState<Filters>(new URLSearchParams());
  const [period, setPeriod] = useState<Period>("week");
  const [invalid, setInvalid] = useState(false);
  const queryParams = new URLSearchParams({ offset: String(offset), limit: String(pageSize), viewer: activityAuditViewer(user) });
  const snapshots = view === "snapshots";
  if (snapshots) queryParams.set("period", period);
  else filters.forEach((value, name) => queryParams.set(name, value));
  const query = queryParams.toString();
  const results = useQuery({
    queryKey: ["activity-audit", user.id, user.organizationId, user.role, view, query],
    queryFn: async ({ signal }) => {
      if (snapshots) return { snapshots: activitySnapshotPageSchema.parse(await api<unknown>(`/v1/audit/snapshots?${query}`, { signal })) } as const;
      const path = view === "lps" ? "/v1/lps/audit" : "/v1/audit";
      return { events: auditPageSchema.parse(await api<unknown>(`${path}?${query}`, { signal })) } as const;
    },
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
  });
  const denied = results.error instanceof ApiError && [401, 403].includes(results.error.status);
  useEffect(() => {
    if (denied) void refetchSession();
  }, [denied, refetchSession]);

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const selected = new URLSearchParams();
    for (const field of fields) {
      const value = String(form.get(field) ?? "").trim();
      if (value) {
        selected.set(field, field === "from" || field === "to" ? almatyDateBoundary(value, field === "to") : value);
      }
    }
    const valid = auditQuerySchema.safeParse(Object.fromEntries(selected)).success;
    setInvalid(!valid);
    if (valid) {
      setOffset(0);
      setFilters(selected);
    }
  }

  function snapshotValue(dimension: string, value: string) {
    if (dimension === "profile_status" && PROFILE_STATUSES.some(status => status === value)) return profileStatus(value);
    if (dimension === "update_status" && UPDATE_STATUSES.some(status => status === value)) return freshness(value);
    return value;
  }

  const total = results.data?.events?.total ?? results.data?.snapshots?.total ?? 0;
  return (
    <>
      {!denied && user.role === "director" && view !== "lps" && (
        <Link className={cn(buttonVariants({ variant: "outline" }))} to={snapshots ? "/admin/audit" : "/admin/audit/snapshots"}>
          {t(snapshots ? "title" : "snapshots")}
        </Link>
      )}
      {denied ? <Alert variant="destructive"><AlertDescription>{t("forbidden")}</AlertDescription></Alert> : (
      <>
        {snapshots ? (
          <div role="group" aria-label={t("period")} className="flex gap-2">
            {(["week", "month"] as const).map(value => (
              <Button key={value} variant={period === value ? "default" : "outline"} aria-pressed={period === value}
                onClick={() => { setPeriod(value); setOffset(0); }}>{t(value)}</Button>
            ))}
          </div>
        ) : (
          <form aria-label={t("filters")} className="space-y-3" onSubmit={apply}
            onReset={() => { setFilters(new URLSearchParams()); setOffset(0); setInvalid(false); }}>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {fields.map(field => (
                <div className="space-y-2" key={field}>
                  <Label htmlFor={`audit-${field}`}>{t(field)}</Label>
                  <Input id={`audit-${field}`} name={field} type={field === "from" || field === "to" ? "date" : "text"}
                    placeholder={hint[field]} autoComplete="off" maxLength={field === "objectId" ? 256 : 100} />
                </div>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="submit">{t("apply")}</Button>
              <Button type="reset" variant="outline">{t("reset")}</Button>
            </div>
            {invalid && <Alert variant="destructive"><AlertDescription>{t("invalid")}</AlertDescription></Alert>}
          </form>
        )}
        {results.isError ? (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center gap-2">
              {t("error")}
              <Button variant="outline" onClick={() => void results.refetch()}>{t("retry")}</Button>
            </AlertDescription>
          </Alert>
        ) : results.isFetching ? <p role="status">{t("loading")}</p> : !total || !results.data ||
          (results.data.events?.items.length ?? results.data.snapshots?.items.length ?? 0) === 0 ? <p role="status">{t("empty")}</p> : (
          <>
            {results.data.events && (
              <Table aria-label={t("title")}>
                <TableHeader>
                  <TableRow>
                    {(["time", "userId", "organizationId", "action", "object", "outcome", "changes"] as const).map(key => (
                      <TableHead key={key} scope="col">{t(key)}</TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {results.data.events.items.map(item => (
                    <TableRow key={item.id}>
                      <TableCell><time dateTime={item.at}>{format.dateTime(item.at)}</time></TableCell>
                      <TableCell>{item.userId ?? empty}</TableCell>
                      <TableCell>{item.organizationId ?? empty}</TableCell>
                      <TableCell>{item.action}</TableCell>
                      <TableCell className="max-w-80 whitespace-normal break-all"><span className="block">{item.objectType}</span>{item.objectId && <span className="block">{item.objectId}</span>}</TableCell>
                      <TableCell><Badge variant={item.outcome === "ok" ? "secondary" : "outline"}>{t(item.outcome)}</Badge></TableCell>
                      <TableCell>
                        {item.diff === null ? empty : (
                          <details>
                            <summary className="cursor-pointer">{t("changes")}</summary>
                            <pre className="max-h-64 w-48 overflow-auto whitespace-pre-wrap break-all text-xs sm:w-64">{JSON.stringify(item.diff, null, 2)}</pre>
                          </details>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            {results.data.snapshots && (
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,24rem),1fr))] gap-4">
                {results.data.snapshots.items.map(item => (
                  <Card key={item.id} className="min-w-0">
                    <CardHeader>
                      <CardTitle>{t(item.period)}: {format.date(item.periodStart)} – {format.date(item.periodEnd)}</CardTitle>
                      <CardDescription>{t("newRegistrations", { count: format.number(item.newRegistrations) })}</CardDescription>
                    </CardHeader>
                    <CardContent>
                      {item.counts.length === 0 ? <p>{t("emptyCounts")}</p> : (
                        <Table aria-label={t("counts")}>
                          <TableHeader><TableRow>
                            <TableHead scope="col">{t("dimension")}</TableHead>
                            <TableHead scope="col">{t("key")}</TableHead>
                            <TableHead scope="col" className="text-right">{t("counts")}</TableHead>
                          </TableRow></TableHeader>
                          <TableBody>
                            {item.counts.map(row => (
                              <TableRow key={JSON.stringify([row.dimension, row.dimensionKey])}>
                                <TableCell>{t(row.dimension)}</TableCell>
                                <TableCell className="whitespace-normal break-all">{snapshotValue(row.dimension, row.dimensionKey)}</TableCell>
                                <TableCell className="text-right">{format.number(row.manufacturerCount)}</TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      )}
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </>
        )}
        {!results.isFetching && !results.isError && total > pageSize && (
          <nav aria-label={t("pagination")} className="flex flex-wrap items-center gap-2">
            <Button variant="outline" disabled={offset === 0} onClick={() => setOffset(offset - pageSize)}>{t("previous")}</Button>
            <span aria-live="polite">{t("page", { page: format.number(offset / pageSize + 1), total: format.number(Math.ceil(total / pageSize)) })}</span>
            <Button variant="outline" disabled={offset + pageSize >= total || offset + pageSize > maxOffset}
              onClick={() => setOffset(offset + pageSize)}>{t("next")}</Button>
          </nav>
        )}
      </>
      )}
    </>
  );
}
