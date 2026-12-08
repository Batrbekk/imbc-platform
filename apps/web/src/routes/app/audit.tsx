import { DatePicker } from "@/portal/ui/date-picker";
import { activityAuditViewer, auditPageSchema, auditQuerySchema, can } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { Navigate, useSearchParams } from "react-router";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { PageTitle } from "@/components/app/page-title";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAuditLabels } from "@/features/director-audit/labels";
import { almatyDateBoundary, almatyIsoDate, useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { useMe, type Me } from "@/lib/session";

const pageSize = 25;
const maxOffset = 10_000_000;
const fields = ["userId", "organizationId", "objectType", "objectId", "action", "from", "to"] as const;
const hint = {
  userId: "UUID",
  organizationId: "UUID",
  objectType: "lps_entry",
  objectId: undefined,
  action: "lps.edit",
  from: undefined,
  to: undefined,
};
const empty = "—";
type View = "full" | "lps";

export function AuditPage() {
  return <AuditScreen view="full" />;
}
export function LpsAuditPage() {
  return <AuditScreen view="lps" />;
}
export function ActivitySnapshotsPage() {
  return <Navigate replace to="/admin/audit" />;
}

function AuditScreen({ view }: { view: View }) {
  const t = useTranslations("audit");
  const me = useMe();
  const user = me.isError ? undefined : me.data?.user;
  const allowed =
    user?.organizationType === "imbc" &&
    (view === "lps"
      ? user.role !== "operator" && Boolean(can(user.role, "lps.read", "g_lps"))
      : Boolean(can(user.role, "audit.read", "e_administration")));
  const title = t(view === "lps" ? "lpsTitle" : "title");

  return (
    <section className="min-w-0 space-y-5">
      <PageTitle title={title} />
      <header className="space-y-1">
        <h1 className="font-heading text-2xl font-semibold">{title}</h1>
        {allowed && (
          <p className="text-sm text-muted-foreground">
            {t(view === "lps" ? "lpsIntro" : user.role === "director" ? "fullIntro" : "adminIntro")}
          </p>
        )}
      </header>
      {!allowed ? (
        <Alert variant="destructive">
          <AlertDescription>{t("forbidden")}</AlertDescription>
        </Alert>
      ) : (
        <AuditContent
          key={JSON.stringify([user.id, user.organizationId, user.role, view])}
          user={user}
          view={view}
          refetchSession={me.refetch}
        />
      )}
    </section>
  );
}

const diffSide = z.record(z.string(), z.string().nullable()).nullable().optional();
const lpsDiff = z.object({ before: diffSide, after: diffSide });

function LpsAuditChanges({ value }: { value: unknown }) {
  const t = useTranslations("directorAudit.detail"), label = useAuditLabels();
  const stage = useTranslations("lpsProjects.stages");
  const diff = lpsDiff.safeParse(value);
  if (!diff.success) return empty;
  const before = diff.data.before ?? {}, after = diff.data.after ?? {};
  const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((field) => before[field] !== after[field]);
  if (!fields.length) return empty;
  const render = (field: string, value: string | null | undefined) =>
    field === "status" && value && stage.has(value) ? stage(value) : label.value(value ?? null);
  return <dl className="space-y-2">
    {fields.map((field) => <div key={field}>
      <dt className="font-medium">{label.field(field)}</dt>
      <dd>{t("before")}: {render(field, before[field])}</dd>
      <dd>{t("after")}: {render(field, after[field])}</dd>
    </div>)}
  </dl>;
}

function AuditContent({
  user,
  view,
  refetchSession,
}: {
  user: Me["user"];
  view: View;
  refetchSession: () => Promise<unknown>;
}) {
  const t = useTranslations("audit");
  const format = useFormat();
  const [offset, setOffset] = useState(0);
  const [location,setLocation]=useSearchParams();
  const filters=new URLSearchParams();
  for(const key of [...fields,'event','outcome'])if(location.has(key))filters.set(key,location.get(key)!);
  const invalidLocation=!auditQuerySchema.safeParse(Object.fromEntries(filters)).success;
  const setFilters=(values:URLSearchParams)=>setLocation(values,{replace:true});
  const [invalid, setInvalid] = useState(false);
  const queryParams = new URLSearchParams({
    offset: String(offset),
    limit: String(pageSize),
    viewer: activityAuditViewer(user),
  });
  filters.forEach((value, name) => queryParams.set(name, value));
  const query = queryParams.toString();
  const results = useQuery({
    enabled: !invalidLocation,
    queryKey: ["activity-audit", user.id, user.organizationId, user.role, view, query],
    queryFn: async ({ signal }) => {
      const path = view === "lps" ? "/v1/lps/audit" : "/v1/audit";
      return auditPageSchema.parse(await api<unknown>(`${path}?${query}`, { signal }));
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

  function filterValue(field: (typeof fields)[number]): string {
    const value = filters.get(field) ?? "";
    return value && !invalidLocation && (field === "from" || field === "to")
      ? almatyIsoDate(Date.parse(value))
      : value;
  }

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

  const total = results.data?.total ?? 0;
  return (
    <>
      {denied ? (
        <Alert variant="destructive">
          <AlertDescription>{t("forbidden")}</AlertDescription>
        </Alert>
      ) : (
        <>
          <form
            aria-label={t("filters")}
            className="space-y-3"
            onSubmit={apply}
            onReset={() => {
              setFilters(new URLSearchParams());
              setOffset(0);
              setInvalid(false);
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {fields.map((field) => (
                <div className="space-y-2" key={field}>
                  <Label htmlFor={`audit-${field}`}>{t(field)}</Label>
                  {field === "from" || field === "to" ? (
                    <DatePicker id={`audit-${field}`} name={field} defaultValue={filterValue(field)} />
                  ) : <Input
                    id={`audit-${field}`}
                    name={field}
                    defaultValue={filterValue(field)}
                    placeholder={hint[field]}
                    autoComplete="off"
                    maxLength={field === "objectId" ? 256 : 100}
                  />}
                </div>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="submit">{t("apply")}</Button>
              <Button type="reset" variant="outline">
                {t("reset")}
              </Button>
            </div>
            {(invalid || invalidLocation) && (
              <Alert variant="destructive">
                <AlertDescription>{t("invalid")}</AlertDescription>
              </Alert>
            )}
          </form>
          {results.isError ? (
            <Alert variant="destructive">
              <AlertDescription className="flex flex-wrap items-center gap-2">
                {t("error")}
                <Button variant="outline" onClick={() => void results.refetch()}>
                  {t("retry")}
                </Button>
              </AlertDescription>
            </Alert>
          ) : results.isFetching ? (
            <p role="status">{t("loading")}</p>
          ) : !total || !results.data || results.data.items.length === 0 ? (
            <p data-cabinet-result={results.data ? "audit" : undefined} role="status">{t("empty")}</p>
          ) : (
            <Table data-cabinet-result="audit" aria-label={t("title")}>
              <TableHeader>
                <TableRow>
                  {(["time", "userId", "organizationId", "action", "object", "outcome", "changes"] as const).map(
                    (key) => (
                      <TableHead key={key} scope="col">
                        {t(key)}
                      </TableHead>
                    ),
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {results.data.items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell>
                      <time dateTime={item.at}>{format.dateTime(item.at)}</time>
                    </TableCell>
                    <TableCell>{item.userName ?? (view === "lps" ? empty : item.userId ?? empty)}</TableCell>
                    <TableCell>{item.organizationName ?? (view === "lps" ? empty : item.organizationId ?? empty)}</TableCell>
                    <TableCell>{item.action}</TableCell>
                    <TableCell className="max-w-80 whitespace-normal break-all">
                      <span className="block">{item.objectType}</span>
                      {item.objectId && <span className="block">{item.objectId}</span>}
                    </TableCell>
                    <TableCell>
                      <Badge variant={item.outcome === "ok" ? "secondary" : "outline"}>{t(item.outcome)}</Badge>
                    </TableCell>
                    <TableCell>
                      {view === "lps" ? <LpsAuditChanges value={item.diff} /> : item.diff === null ? (
                        empty
                      ) : (
                        <details>
                          <summary className="cursor-pointer">{t("changes")}</summary>
                          <pre className="max-h-64 w-48 overflow-auto whitespace-pre-wrap break-all text-xs sm:w-64">
                            {JSON.stringify(item.diff, null, 2)}
                          </pre>
                        </details>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {!results.isFetching && !results.isError && total > pageSize && (
            <nav aria-label={t("pagination")} className="flex flex-wrap items-center gap-2">
              <Button variant="outline" disabled={offset === 0} onClick={() => setOffset(offset - pageSize)}>
                {t("previous")}
              </Button>
              <span aria-live="polite">
                {t("page", {
                  page: format.number(offset / pageSize + 1),
                  total: format.number(Math.ceil(total / pageSize)),
                })}
              </span>
              <Button
                variant="outline"
                disabled={offset + pageSize >= total || offset + pageSize > maxOffset}
                onClick={() => setOffset(offset + pageSize)}
              >
                {t("next")}
              </Button>
            </nav>
          )}
        </>
      )}
    </>
  );
}
