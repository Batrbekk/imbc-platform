import { catalogFilterSchema, createExportSubscriptionSchema, type ExportSubscription, type ExportSubscriptionIdentity } from "@imbc/contracts";
import { useMutation } from "@tanstack/react-query";
import { FilePlusIcon } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { useTranslations } from "use-intl";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ApiError } from "@/lib/api";

import { createExport, scopeDenied, subscriptionsPath } from "./api";

const formats = ["xlsx", "csv"] as const;
const periods = ["daily", "weekly", "monthly"] as const;

export function CreateSubscriptionAction({ scope, currentSearch, refresh, authorityCurrent }: {
  scope: ExportSubscriptionIdentity; currentSearch: string; refresh: () => Promise<unknown>; authorityCurrent: boolean;
}) {
  const t = useTranslations("exportSubscriptions");
  const common = useTranslations("common");
  const navigate = useNavigate();
  const nameId = useId();
  const draft = catalogFilterSchema.safeParse(Object.fromEntries(new URLSearchParams(currentSearch)));
  const [snapshot, setSnapshot] = useState<{ url: string; operationId: string } | null>(null);
  const [name, setName] = useState("");
  const [format, setFormat] = useState<ExportSubscription["format"]>("xlsx");
  const [period, setPeriod] = useState<ExportSubscription["period"]>("weekly");
  const [invalid, setInvalid] = useState(false);
  const frozen = snapshot ? catalogFilterSchema.safeParse(Object.fromEntries(new URLSearchParams(snapshot.url))) : null;
  const mutation = useMutation({
    mutationFn: (body: Parameters<typeof createExport>[1]) => createExport(scope, body),
    onSuccess: () => { setSnapshot(null); void navigate(subscriptionsPath); },
    onError: error => { if (scopeDenied(error)) void refresh(); },
  });
  const denied = scopeDenied(mutation.error);
  const conflict = mutation.error instanceof ApiError && mutation.error.code === "subscription_operation_conflict";
  const locked = mutation.isPending || mutation.isError && !denied && !conflict &&
    (!(mutation.error instanceof ApiError) || mutation.error.status >= 500);

  if (!authorityCurrent) return null;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!snapshot || !frozen?.success || mutation.isPending || denied || conflict) return;
    const values = { name, format, period, filters: frozen.data, operationId: snapshot.operationId };
    if (!createExportSubscriptionSchema.safeParse({ ...scope, ...values }).success) { setInvalid(true); return; }
    setInvalid(false);
    mutation.mutate(values);
  }

  return <Dialog open={snapshot !== null} onOpenChange={open => {
    if (mutation.isPending) return;
    if (open) {
      if (!draft.success) return;
      setName(""); setFormat("xlsx"); setPeriod("weekly"); setInvalid(false); mutation.reset();
      setSnapshot({ url: currentSearch, operationId: crypto.randomUUID() });
    } else setSnapshot(null);
  }}>
    <DialogTrigger render={<Button variant="outline" disabled={!draft.success} />}>
      <FilePlusIcon />{t("subscribe")}
    </DialogTrigger>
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
          <Button type="button" variant="outline" disabled={mutation.isPending} onClick={() => setSnapshot(null)}>{common("cancel")}</Button>
          <Button type="submit" disabled={mutation.isPending || denied || conflict || !name.trim()}>
            {t(mutation.isPending ? "saving" : "create")}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
