import {
  can, currentNdaStateSchema, isStaffForecastReader, LOCALES, manufacturerForecastOptionsQuerySchema, manufacturerForecastOptionsSchema,
  manufacturerForecastPageSchema, manufacturerForecastQuerySchema, type CurrentNdaState,
  type ManufacturerForecastOptions, type ManufacturerForecastPage,
} from "@imbc/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { useEffect, useId, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { useLocale, useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { useMe, type Me } from "@/lib/session";

const forecastPaths = { manufacturer: "/v1/forecast", staff: "/v1/imbc/forecast" } as const;
type ForecastReader = keyof typeof forecastPaths;
type ForecastPath = (typeof forecastPaths)[ForecastReader];
const ndaPath = "/v1/nda/current";
const pageSize = 50;
const code = (error: unknown) => error instanceof ApiError ? error.code : undefined;
const authorityError = (error: unknown) => error instanceof ApiError && (
  error.status === 401 || (error.status === 403 && !["profile_verification_required", "nda_acceptance_required"].includes(error.code ?? ""))
  || error.code === "forecast_account_changed" || error.code === "nda_account_changed"
);
const privateRead = {
  gcTime: 0, retry: false, refetchOnMount: "always", refetchOnWindowFocus: "always", refetchOnReconnect: "always",
} as const;
type Expectation = { expectedAccountId: string; expectedOrganizationId: string };
type TextFilters = { q: string; tnVedPrefix: string; kpvedPrefix: string };
const emptyFilters: TextFilters = { q: "", tnVedPrefix: "", kpvedPrefix: "" };
const dimensions = ["commodity", "subcommodity", "unit", "group", "type"] as const;
type Dimension = typeof dimensions[number];
type Choice = ManufacturerForecastOptions["items"][number];
type Choices = Partial<Record<Dimension, Choice>>;
type BoundChoices = { editionId: string; items: Choices };
const emptyChoices: Choices = {};

export function ManufacturerForecastPage() {
  return <ForecastPage reader="manufacturer" />;
}

export function StaffForecastPage() {
  return <ForecastPage reader="staff" />;
}

function ForecastPage({ reader }: { reader: ForecastReader }) {
  const t = useTranslations("manufacturerForecast");
  const staff = reader === "staff";
  const me = useMe({ revalidateSensitiveView: staff });
  const user = me.isError ? undefined : me.data?.user;
  const checking = staff && me.fetchStatus !== "idle";
  const authorized = user && (staff ? isStaffForecastReader(user.role) && user.organizationType === "imbc"
    : user.role === "manufacturer" && user.organizationType === "manufacturer")
    && can(user.role, "forecast.read", "f_forecast");

  return (
    <section className="min-w-0 space-y-5 print:hidden">
      <PageTitle title={t("title")} />
      <header className="space-y-1">
        <h1 className="font-heading text-2xl font-semibold">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t(staff ? "staffDescription" : "description")}</p>
      </header>
      {authorized ? (
        <ForecastContent key={JSON.stringify([reader, user.id, user.organizationId, user.role])} reader={reader} role={user.role} checking={checking}
          expected={{ expectedAccountId: user.id, expectedOrganizationId: user.organizationId }} refreshIdentity={me.refetch} />
      ) : (me.isPending || checking) ? <p role="status">{t("loading")}</p>
        : <Status message={t("forbidden")} />}
    </section>
  );
}

function ForecastContent({ reader, role, checking, expected, refreshIdentity }: {
  reader: ForecastReader; role: Me["user"]["role"]; checking: boolean; expected: Expectation; refreshIdentity: () => Promise<unknown>;
}) {
  const t = useTranslations("manufacturerForecast");
  const forecastPath = forecastPaths[reader];
  const manufacturer = reader === "manufacturer";
  const formatter = useFormat();
  const rawLocale = useLocale();
  const locale = LOCALES.find(item => item === rawLocale) ?? "kk";
  const [filters, setFilters] = useState<TextFilters>(emptyFilters);
  const [textDraft, setTextDraft] = useState<TextFilters>(emptyFilters);
  const [classification, setClassification] = useState<BoundChoices | null>(null);
  const [choiceDraft, setChoiceDraft] = useState<BoundChoices | null>(null);
  const [activeFacet, setActiveFacet] = useState<Dimension | null>(null);
  const [facetBlocked, setFacetBlocked] = useState(false);
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [invalid, setInvalid] = useState(false);
  const [changed, setChanged] = useState(false);
  const [staffAccess, setStaffAccess] = useState<{ denied: "list" | "options" | null; attempt: number }>({
    denied: null, attempt: 0,
  });
  const page = cursors.length;
  const request = new URLSearchParams({ ...expected, locale, size: String(pageSize) });
  for (const name of Object.keys(filters) as (keyof TextFilters)[]) if (filters[name]) request.set(name, filters[name]);
  for (const dimension of dimensions) {
    const item = classification?.items[dimension];
    if (item) request.set(`${dimension}Id`, item.id);
  }
  const cursor = cursors.at(-1);
  if (cursor) request.set("cursor", cursor);
  const query = request.toString();
  const forecast = useQuery<ManufacturerForecastPage>({
    ...privateRead,
    // Disable this key as soon as staff access is rejected, even before React renders.
    enabled: current => !checking && !staffAccess.denied && (manufacturer || !authorityError(current.state.error)),
    queryKey: ["published-forecast", forecastPath, role, expected.expectedAccountId, expected.expectedOrganizationId, query, staffAccess.attempt],
    queryFn: async ({ signal }) => manufacturerForecastPageSchema.parse(await api<unknown>(`${forecastPath}?${query}`, { signal })),
  });
  const failure = code(forecast.error);
  const invalidScope = authorityError(forecast.error);
  // Keep the refusal for this staff session and attempt even if the query key changes.
  if (!manufacturer && invalidScope && staffAccess.denied === null) {
    setStaffAccess({ ...staffAccess, denied: "list" });
  }
  const result = forecast.data;
  const editionId = result?.edition?.id;
  const obsoleteChoices = forecast.isSuccess && (
    (classification !== null && classification.editionId !== editionId)
    || (choiceDraft !== null && choiceDraft.editionId !== editionId)
  );
  useEffect(() => {
    if (invalidScope && staffAccess.denied !== "options") void refreshIdentity();
  }, [invalidScope, staffAccess.denied, refreshIdentity]);
  function resetClassification() {
    setActiveFacet(null);
    setClassification(null);
    setChoiceDraft(null);
    setCursors([null]);
  }

  function rejectChoices(error: unknown) {
    if (activeFacet === null) return;
    resetClassification();
    setFacetBlocked(true);
    setChanged(code(error) === "forecast_page_changed" || code(error) === "forecast_filter_parent_invalid");
    if (authorityError(error)) {
      if (!manufacturer) {
        setStaffAccess(access => ({ ...access, denied: "options" }));
        void refreshIdentity();
        return;
      }
      void refreshIdentity();
    }
    void forecast.refetch();
  }
  const draftChoices = choiceDraft?.editionId === editionId ? choiceDraft?.items ?? emptyChoices : emptyChoices;

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = {
      q: textDraft.q.trim(),
      tnVedPrefix: textDraft.tnVedPrefix.trim(),
      kpvedPrefix: textDraft.kpvedPrefix.trim(),
    };
    const parsed = manufacturerForecastQuerySchema.safeParse(
      Object.fromEntries(Object.entries(values).filter(([, value]) => value)),
    );
    setInvalid(!parsed.success);
    if (parsed.success) {
      setFilters(values);
      setTextDraft(values);
      setClassification(choiceDraft);
      setActiveFacet(null);
      setCursors([null]);
      setChanged(false);
    }
  }

  if (checking || forecast.isFetching) return <p role="status">{t("loading")}</p>;
  if (manufacturer && failure === "profile_verification_required") return (
    <Status message={t("verification")}>
      <Link className={cn(buttonVariants({ variant: "outline" }))} to="/profile">{t("profile")}</Link>
    </Status>
  );
  if (manufacturer && failure === "nda_acceptance_required") return (
    <ForecastNda expected={expected} onComplete={forecast.refetch} refreshIdentity={refreshIdentity} />
  );
  if (invalidScope || staffAccess.denied) return <Status message={t("forbidden")}
    retry={manufacturer ? undefined : () => setStaffAccess(access => ({ denied: null, attempt: access.attempt + 1 }))} />;
  if (manufacturer && failure === "nda_unavailable") return <Status message={t("ndaUnavailable")} retry={() => void forecast.refetch()} />;
  const lostPage = forecast.isError && page > 1 && (
    failure === "forecast_page_changed" || failure === "forecast_cursor_invalid" || forecast.error instanceof ApiError && forecast.error.status === 409
  );
  if (lostPage || obsoleteChoices) return (
    <Status message={t("changed")}>
      <Button onClick={() => { resetClassification(); setChanged(false); }}>{t("firstPage")}</Button>
    </Status>
  );
  if (forecast.isError) return <Status message={t("error")} retry={() => void forecast.refetch()} />;

  if (!result?.edition) return <p data-cabinet-result={result ? `forecast-${reader}` : undefined} role="status">{t("unpublished")}</p>;
  return (
    <>
      <p data-cabinet-result={`forecast-${reader}`} className="text-sm" aria-live="polite">{t("horizon", { year: String(result.edition.horizonEndYear) })}</p>
      {changed && <p role="status">{t("changed")}</p>}
      <form aria-label={t("filters")} className="space-y-3" onSubmit={apply}
        onReset={(event) => {
          event.preventDefault();
          setTextDraft(emptyFilters);
          setFilters(emptyFilters);
          resetClassification();
          setFacetBlocked(false);
          setInvalid(false);
          setChanged(false);
        }}>
        <div className="grid gap-3 sm:grid-cols-3">
          <TextFilter name="q" label={t("search")} value={textDraft.q}
            onChange={q => setTextDraft(values => ({ ...values, q }))} maxLength={160} />
          <TextFilter name="tnVedPrefix" label={t("tnVedPrefix")} value={textDraft.tnVedPrefix}
            onChange={tnVedPrefix => setTextDraft(values => ({ ...values, tnVedPrefix }))} maxLength={10} digits />
          <TextFilter name="kpvedPrefix" label={t("kpvedPrefix")} value={textDraft.kpvedPrefix}
            onChange={kpvedPrefix => setTextDraft(values => ({ ...values, kpvedPrefix }))} maxLength={64} />
        </div>
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium">{t("classification")}</legend>
          <div className="flex flex-wrap gap-2">
            {dimensions.map(dimension => (
              <Button key={dimension} type="button" variant={activeFacet === dimension ? "secondary" : "outline"}
                className="h-auto min-h-8 max-w-full whitespace-normal text-left"
                aria-expanded={activeFacet === dimension}
                onClick={() => { setFacetBlocked(false); setActiveFacet(value => value === dimension ? null : dimension); }}>
                {t(dimension)}{draftChoices[dimension] ? `: ${draftChoices[dimension].name}` : ""}
              </Button>
            ))}
          </div>
          {facetBlocked && <p role="status" className="text-sm text-muted-foreground">{t("optionsUnavailable")}</p>}
          {activeFacet && (
            <ForecastFacet key={JSON.stringify([result.edition.id, locale, activeFacet])}
              dimension={activeFacet} editionId={result.edition.id} locale={locale} expected={expected} forecastPath={forecastPath} role={role}
              choices={draftChoices} reject={rejectChoices}
              select={item => {
                const next = { ...draftChoices, [activeFacet]: item ?? undefined };
                if (activeFacet === "commodity" && item?.id !== draftChoices.commodity?.id) delete next.subcommodity;
                if (activeFacet === "group" && item?.id !== draftChoices.group?.id) delete next.type;
                setChoiceDraft({ editionId: result.edition!.id, items: next });
              }} />
          )}
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <Button type="submit">{t("apply")}</Button>
          <Button variant="outline" type="reset">{t("reset")}</Button>
        </div>
        {invalid && <Status message={t("invalidFilters")} />}
      </form>
      {result.items.length > 0 ? <ForecastTable rows={result.items} /> : <p role="status">{t("empty")}</p>}
      {(result.nextCursor || page > 1) && (
        <nav aria-label={t("pagination")} className="flex flex-wrap items-center gap-2">
          <Button variant="outline" disabled={page === 1} onClick={() => setCursors(values => values.slice(0, -1))}>{t("previous")}</Button>
          <span aria-live="polite">{t("page", { page: formatter.number(page) })}</span>
          <Button variant="outline" disabled={!result.nextCursor} onClick={() => setCursors(values => [...values, result.nextCursor])}>{t("next")}</Button>
        </nav>
      )}
    </>
  );
}

function TextFilter({ name, label, value, onChange, maxLength, digits }: {
  name: string; label: string; value: string; onChange: (value: string) => void; maxLength: number; digits?: boolean;
}) {
  const id = useId();
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} name={name} value={value} onChange={event => onChange(event.target.value)} maxLength={maxLength} autoComplete="off"
        inputMode={digits ? "numeric" : undefined} pattern={digits ? "[0-9]{1,10}" : undefined} />
    </div>
  );
}

function ForecastFacet({ dimension, editionId, locale, expected, forecastPath, role, choices, reject, select }: {
  dimension: Dimension; editionId: string; locale: typeof LOCALES[number]; expected: Expectation;
  forecastPath: ForecastPath; role: Me["user"]["role"];
  choices: Choices; reject: (error: unknown) => void; select: (item: Choice | null) => void;
}) {
  const t = useTranslations("manufacturerForecast");
  const labelId = useId();
  const [search, setSearch] = useState("");
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const request = new URLSearchParams({ ...expected, editionId, locale, dimension });
  const cursor = cursors.at(-1);
  if (cursor) request.set("cursor", cursor);
  if (search.trim()) request.set("q", search.trim());
  if (dimension === "subcommodity" && choices.commodity) request.set("commodityId", choices.commodity.id);
  if (dimension === "type" && choices.group) request.set("groupId", choices.group.id);
  const query = request.toString();
  const valid = manufacturerForecastOptionsQuerySchema.safeParse(Object.fromEntries(request)).success;
  const options = useQuery({
    ...privateRead,
    enabled: valid,
    queryKey: ["forecast-filter-options", forecastPath, role, expected.expectedAccountId, expected.expectedOrganizationId, query],
    queryFn: async ({ signal }) => manufacturerForecastOptionsSchema.parse(await api<unknown>(`${forecastPath}/options?${query}`, { signal })),
  });
  const failure = code(options.error);
  const invalidScope = options.error instanceof ApiError && (
    options.error.status === 401 || options.error.status === 403
    || failure === "forecast_account_changed" || failure === "forecast_page_changed" || failure === "forecast_filter_parent_invalid"
  );
  useEffect(() => {
    if (invalidScope) reject(options.error);
  }, [invalidScope, options.error, reject]);

  const chosen = choices[dimension];
  const available = !options.isFetching && !options.isError ? options.data?.items ?? [] : [];
  const visible = chosen && !available.some(item => item.id === chosen.id) ? [chosen, ...available] : available;

  return (
    <div className="grid gap-2 rounded-lg border p-3 sm:grid-cols-2">
      <TextFilter name="optionSearch" label={t("findOption")} value={search}
        onChange={value => { setSearch(value); setCursors([null]); }} maxLength={160} />
      <div className="space-y-2">
        <Label id={labelId}>{t(dimension)}</Label>
        <Select items={[{ value: null, label: t("any") }, ...visible.map(item => ({ value: item.id, label: item.name }))]}
          value={chosen?.id ?? null}
          onValueChange={value => {
            if (value === null) select(null);
            else {
              const item = visible.find(option => option.id === value);
              if (item) select(item);
            }
          }}>
          <SelectTrigger disabled={!valid || options.isFetching || options.isError} className="w-full" aria-labelledby={labelId}>
            <SelectValue placeholder={t("any")} />
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false}>
            <SelectItem value={null}>{t("any")}</SelectItem>
            {visible.map(item => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      {!valid ? <p role="status" className="text-sm">{t("invalidFilters")}</p> : options.isFetching ? (
        <p role="status" className="text-sm">{t("loading")}</p>
      ) : options.isError ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="text-sm">{t("optionsUnavailable")}</p>
          {!invalidScope && <Button type="button" size="sm" variant="outline" onClick={() => void options.refetch()}>{t("retry")}</Button>}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
          {available.length === 0 && <p role="status" className="text-sm">{t("noChoices")}</p>}
          {cursors.length > 1 && (
            <Button type="button" size="sm" variant="outline" onClick={() => setCursors(values => values.slice(0, -1))}>{t("previousChoices")}</Button>
          )}
          {options.data?.nextCursor && (
            <Button type="button" size="sm" variant="outline" onClick={() => {
              const next = options.data.nextCursor;
              if (next) setCursors(values => [...values, next]);
            }}>{t("nextChoices")}</Button>
          )}
        </div>
      )}
    </div>
  );
}

function ForecastTable({ rows }: { rows: ManufacturerForecastPage["items"] }) {
  const t = useTranslations("manufacturerForecast");
  const formatter = useFormat();
  const columns = ["itemDescription", "commodity", "subcommodity", "tnVed", "kpved", "unit", "quantity"] as const;
  return (
    <Table aria-label={t("title")}>
      <TableHeader><TableRow>
        {columns.map(key => <TableHead key={key} scope="col" className={key === "quantity" ? "text-right" : undefined}>{t(key)}</TableHead>)}
      </TableRow></TableHeader>
      <TableBody>
        {rows.map(row => (
          <TableRow key={row.id}>
            <TableCell className="min-w-48 max-w-96 whitespace-normal break-words">{row.description}</TableCell>
            <TableCell>{row.commodity.name}</TableCell>
            <TableCell>{row.subcommodity.name}</TableCell>
            <TableCell>{row.tnVedCode}</TableCell>
            <TableCell className="max-w-64 whitespace-normal">
              {row.kpvedCode ?? "—"}{row.kpvedName && <span className="block text-muted-foreground">{row.kpvedName}</span>}
            </TableCell>
            <TableCell>{row.unit.name}</TableCell>
            <TableCell className="text-right tabular-nums">{formatter.decimal(row.totalQuantity)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function ForecastNda({ expected, onComplete, refreshIdentity }: {
  expected: Expectation; onComplete: () => Promise<unknown>; refreshIdentity: () => Promise<unknown>;
}) {
  const t = useTranslations("manufacturerForecast");
  const format = useFormat();
  const checkboxId = useId();
  const [tick, setTick] = useState<CurrentNdaState["nda"] | null>(null);
  const [changed, setChanged] = useState(false);
  const query = new URLSearchParams(expected);
  const agreement = useQuery({
    ...privateRead,
    queryKey: ["forecast-current-nda", expected.expectedAccountId, expected.expectedOrganizationId],
    queryFn: async ({ signal }) => currentNdaStateSchema.parse(await api<unknown>(`${ndaPath}?${query}`, { signal })),
  });
  const accept = useMutation({
    mutationFn: async (versionNumber: number) => {
      const saved = currentNdaStateSchema.parse(await api<unknown>(ndaPath, { method: "POST", json: { ...expected, versionNumber, accepted: true } }));
      if (!saved.accepted || !saved.profileLinked || saved.nda.version !== versionNumber) throw new Error("nda_not_linked");
    },
    onSuccess: async () => { await onComplete(); },
    onError: async error => {
      if (code(error) === "nda_version_changed") {
        setTick(null);
        setChanged(true);
        await agreement.refetch();
      }
    },
  });
  const invalidScope = authorityError(agreement.error) || authorityError(accept.error);
  useEffect(() => {
    if (invalidScope) void refreshIdentity();
  }, [invalidScope, refreshIdentity]);

  if (invalidScope) return <Status message={t("forbidden")} />;
  if (agreement.isFetching) return <p role="status">{t("loading")}</p>;
  if (agreement.isError || !agreement.data) return <Status message={t("ndaUnavailable")} retry={() => void agreement.refetch()} />;

  const current = agreement.data;
  const checked = tick?.version === current.nda.version && tick.body === current.nda.body;
  return (
    <Card>
      <CardHeader><CardTitle>{t("ndaTitle", { version: format.number(current.nda.version) })}</CardTitle></CardHeader>
      <CardContent>
        <form className="space-y-4" onSubmit={(event) => {
          event.preventDefault();
          if (!accept.isPending && (current.accepted || checked)) accept.mutate(current.nda.version);
        }}>
          {changed && <p role="status">{t("ndaChanged")}</p>}
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{current.nda.body}</p>
          {!current.accepted && (
            <div className="flex items-start gap-2">
              <Checkbox id={checkboxId} checked={checked} disabled={accept.isPending}
                onCheckedChange={value => setTick(value ? current.nda : null)} />
              <Label className="leading-normal" htmlFor={checkboxId}>{t("ndaCheck")}</Label>
            </div>
          )}
          <Button type="submit" disabled={accept.isPending || (!current.accepted && !checked)}>
            {t(current.accepted ? "openForecast" : "accept")}
          </Button>
          {accept.isError && code(accept.error) !== "nda_version_changed" && <Status message={t("ndaError")} />}
        </form>
      </CardContent>
    </Card>
  );
}

function Status({ message, retry, children }: { message: string; retry?: () => void; children?: React.ReactNode }) {
  const t = useTranslations("manufacturerForecast");
  return <Alert><AlertDescription className="space-y-2">
    <p>{message}</p>
    {retry && <Button variant="outline" onClick={retry}>{t("retry")}</Button>}
    {children}
  </AlertDescription></Alert>;
}
