import { catalogFilterSchema, createExportSubscriptionSchema, type ExportSubscription, type ExportSubscriptionIdentity } from "@imbc/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FilePlusIcon } from "lucide-react";
import { useContext, useId, useState, type FormEvent } from "react";
import { UNSAFE_DataRouterContext, useNavigate } from "react-router";
import { useTranslations } from "use-intl";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ApiError } from "@/lib/api";
import { meKey, type Me } from "@/lib/session";
import { buttonClass } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";

import { createExport, ownerScope, scopeDenied, subscriptionsPath } from "./api";

const formats = ["xlsx", "csv"] as const;
const periods = ["daily", "weekly", "monthly"] as const;

/** `trigger="portal"` — кнопка шапки каталога по прототипу (`F.btn('Создать подписку', 'catalogue-subscribe')`); диалог тот же. */
export function CreateSubscriptionAction({ scope, currentSearch, refresh, authorityCurrent, trigger = "default" }: {
  scope: ExportSubscriptionIdentity; currentSearch: string; refresh: () => Promise<unknown>; authorityCurrent: boolean;
  trigger?: "default" | "portal";
}) {
  const t = useTranslations("exportSubscriptions");
  const portal = useTranslations("portal.catalogue");
  const client = useQueryClient();
  const router = useContext(UNSAFE_DataRouterContext)?.router;
  const navigate = useNavigate();
  const nameId = useId();
  const draft = catalogFilterSchema.safeParse(Object.fromEntries(new URLSearchParams(currentSearch)));
  const unsupported = draft.success && (draft.data.productTier3 !== undefined || draft.data.agarYear !== undefined || draft.data.agarStatus !== undefined);
  const [snapshot, setSnapshot] = useState<{ url: string; operationId: string } | null>(null);
  const [name, setName] = useState("");
  const [format, setFormat] = useState<ExportSubscription["format"]>("xlsx");
  const [period, setPeriod] = useState<ExportSubscription["period"]>("weekly");
  const [invalid, setInvalid] = useState(false);
  const frozen = snapshot ? catalogFilterSchema.safeParse(Object.fromEntries(new URLSearchParams(snapshot.url))) : null;
  const mutation = useMutation({
    mutationFn: (body: Parameters<typeof createExport>[1]) => createExport(scope, body),
  });
  const denied = scopeDenied(mutation.error);
  const conflict = mutation.error instanceof ApiError && mutation.error.code === "subscription_operation_conflict";
  const locked = mutation.isPending || mutation.isError && !denied && !conflict &&
    (!(mutation.error instanceof ApiError) || mutation.error.status >= 500);

  if (!authorityCurrent) return null;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!snapshot || !frozen?.success || mutation.isPending || denied || conflict) return;
    // A subscription belongs only to an operator and already always uses the published register.
    const filters = { ...frozen.data };
    delete filters.register;
    const values = { name, format, period, filters, operationId: snapshot.operationId };
    if (!createExportSubscriptionSchema.safeParse({ ...scope, ...values }).success) { setInvalid(true); return; }
    const cache = client.getQueryCache();
    const authority = cache.find<Me>({ queryKey: meKey, exact: true });
    const catalogLocation = router?.state.location.key;
    // Read live state at completion: a new actor or lazy navigation can publish before React renders it.
    const current = () => {
      if (router && (router.state.navigation.state !== "idle" || router.state.location.key !== catalogLocation)) return false;
      if (!authority || cache.find({ queryKey: meKey, exact: true }) !== authority ||
        authority.state.status !== "success" || authority.state.fetchStatus !== "idle" || authority.state.isInvalidated ||
        authority.state.data?.gates.initialNdaRequired) return false;
      const actor = ownerScope(authority.state.data);
      return actor?.expectedAccountId === scope.expectedAccountId && actor.expectedOrganizationId === scope.expectedOrganizationId;
    };
    if (!current()) return;
    setInvalid(false);
    mutation.mutate(values, {
      // Per-submit callbacks are tied to the live observer. A completed write cannot affect a replacement dialog.
      onSuccess: () => {
        setSnapshot(draft => draft?.operationId === values.operationId ? null : draft);
        if (current()) void navigate(subscriptionsPath);
      },
      onError: error => { if (scopeDenied(error) && current()) void refresh(); },
    });
  }

  return <Dialog open={snapshot !== null} onOpenChange={open => {
    if (mutation.isPending) return;
    if (open) {
      if (!draft.success || unsupported) return;
      setName(""); setFormat("xlsx"); setPeriod("weekly"); setInvalid(false); mutation.reset();
      setSnapshot({ url: currentSearch, operationId: crypto.randomUUID() });
    } else setSnapshot(null);
  }}>
    {trigger === "portal" ? (
      // Телефон: прототип прячет подписку (`[data-mobile-desktop-only]`, NFR-14).
      <>
        <DialogTrigger render={<button type="button" className={buttonClass({})} data-fa="catalogue-subscribe"
          data-mobile-desktop-only="" disabled={!draft.success || unsupported}
          aria-describedby={unsupported ? `${nameId}-unavailable` : undefined} />}>
          <Icon name="calendar-blank" /><span>{portal("subscribe")}</span>
        </DialogTrigger>
        {unsupported && <small id={`${nameId}-unavailable`} className="basis-full text-slate-600" data-mobile-desktop-only="">
          {portal("subscriptionFilterUnavailable")}
        </small>}
      </>
    ) : (
      <DialogTrigger render={<Button variant="outline" disabled={!draft.success || unsupported} />}>
        <FilePlusIcon />{t("subscribe")}
      </DialogTrigger>
    )}
    <DialogContent>
      <DialogHeader><DialogTitle>{t("subscribe")}</DialogTitle><DialogDescription>{t("createDescription")}</DialogDescription></DialogHeader>
      <form className="flex flex-col gap-4" onSubmit={submit}>
        {invalid && <Alert variant="destructive"><AlertDescription>{t("invalid")}</AlertDescription></Alert>}
        {mutation.isError && <Alert variant="destructive"><AlertDescription>
          {t(denied ? "scopeChanged" : conflict ? "operationConflict" : locked ? "retrySame" : "error")}
        </AlertDescription></Alert>}
        {!denied && <div className="flex flex-col gap-3">
          <Field>
            <FieldLabel htmlFor={nameId}>{t("name")}</FieldLabel>
            <Input id={nameId} value={name} onChange={event => setName(event.target.value)} disabled={locked} maxLength={120} required />
            <FieldDescription>{t("nameHint")}</FieldDescription>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel>{t("format")}</FieldLabel>
              <Select items={formats.map(value => ({ value, label: t(`formats.${value}`) }))} value={format}
                onValueChange={next => { if (next) setFormat(next); }} disabled={locked}>
                <SelectTrigger aria-label={t("format")} className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>{formats.map(value => <SelectItem key={value} value={value}>{t(`formats.${value}`)}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel>{t("period")}</FieldLabel>
              <Select items={periods.map(value => ({ value, label: t(`periods.${value}`) }))} value={period}
                onValueChange={next => { if (next) setPeriod(next); }} disabled={locked}>
                <SelectTrigger aria-label={t("period")} className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>{periods.map(value => <SelectItem key={value} value={value}>{t(`periods.${value}`)}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
          </div>
        </div>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={mutation.isPending} onClick={() => setSnapshot(null)}>{t("cancel")}</Button>
          <Button type="submit" disabled={mutation.isPending || denied || conflict || !name.trim()}>
            {t(mutation.isPending ? "saving" : "create")}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
