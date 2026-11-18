import type { AgarRequestReceipt } from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { productName } from "@/features/agar-cdp/data";
import { ApiError } from "@/lib/api";
import { agarScopeKey, currentAgarScope, useAgarAccess } from "./access";
import { freshAgar, makerAgarKey, readEligibility, requestAgar, verifiedProducts, type AgarScope, type RequestAttempt } from "./api";

export function ManufacturerAgarRequestCard({ profileId }: { profileId: string }) {
  const access = useAgarAccess("manufacturer");
  if (!access.scope) return null;
  return <RequestCard key={`${agarScopeKey(access.scope)}:${profileId}`}
    profileId={profileId} scope={access.scope} active={access.ready} stamp={access.stamp}
    sessionError={access.error} refreshSession={() => void access.refresh()} />;
}

function RequestCard({ profileId, scope, stamp, active, sessionError, refreshSession }:
  { profileId: string; scope: AgarScope; stamp: number; active: boolean; sessionError: unknown; refreshSession: () => void }) {
  const t = useTranslations("agarRequests");
  const record = useTranslations("agarCdp");
  const locale = useLocale();
  const client = useQueryClient();
  const [wanted, setWanted] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ token: string; stamp: number; revision: string; mainRevision: string; label: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState<RequestAttempt | null>(null);
  const [receipt, setReceipt] = useState<{ saved: AgarRequestReceipt; stamp: number } | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);

  const key = makerAgarKey(scope, profileId);
  const products = useQuery({
    ...freshAgar, queryKey: [...key, "products", stamp], enabled: active,
    queryFn: ({ signal }) => verifiedProducts(scope, profileId, signal),
  });
  const verified = active && products.isSuccess && products.fetchStatus === "idle" ? products.data : undefined;
  const revision = verified?.revisionId;
  const mainRevision = verified?.mainRevisionId;
  const labels = verified?.items.map((line) => {
    const site = [line.site?.city, line.site?.address].filter(Boolean).join(", ");
    return { value: line.productLineIdentityId, label: [
      productName(line, locale) ?? t("unnamedProduct"), line.tnVedCode ? t("tnVedDetail", { code: line.tnVedCode }) : null, site,
    ].filter(Boolean).join(" · ") };
  }) ?? [];
  const sameLabels = new Map<string, string[]>();
  for (const { label, value } of labels) {
    const peers = sameLabels.get(label);
    if (peers) peers.push(value);
    else sameLabels.set(label, [value]);
  }
  const choices = labels.map((line) => {
    const peers = sameLabels.get(line.label) ?? [];
    if (peers.length < 2) return line;
    let length = 8;
    while (length < line.value.length && peers.some((value) => value !== line.value &&
      value.slice(-length) === line.value.slice(-length))) length += 4;
    return { ...line, label: `${line.label} · ${t("ownLineReference", { reference: line.value.slice(-length) })}` };
  });
  const product = choices.find(({ value }) => value === wanted);
  const stable = product?.value;
  const eligibility = useQuery({
    ...freshAgar, queryKey: [...key, "eligibility", stable, revision, mainRevision, stamp], enabled: !!stable && !!revision && !!mainRevision && active,
    queryFn: ({ signal }) => readEligibility(scope, profileId, stable!, revision!, mainRevision!, signal),
  });
  const ready = !!stable && !!revision && !!mainRevision && eligibility.isSuccess && eligibility.fetchStatus === "idle" && active;
  const current = ready ? eligibility.data : undefined;
  const eligible = current?.status === "eligible" && current.eligibilityToken !== null;
  const revisionChanged = eligibility.error instanceof ApiError && eligibility.error.code === "agar_request_revision_changed";
  const shownConfirmation = confirm?.stamp === stamp && confirm.revision === revision && confirm.mainRevision === mainRevision &&
    confirm.label === product?.label && confirm.token === current?.eligibilityToken ? confirm : null;

  function select(value: string | null) {
    setWanted(value);
    setConfirm(null);
    setFailure(null);
    setReceipt(null);
  }

  async function send(input: RequestAttempt) {
    if (operation.current || !currentAgarScope(client, scope, "manufacturer")) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setAttempt(input);
    setConfirm(null);
    setFailure(null);
    try {
      const saved = await requestAgar(input, controller.signal);
      if (!controller.signal.aborted && currentAgarScope(client, scope, "manufacturer")) {
        setAttempt(null);
        setReceipt({ saved, stamp });
        void client.invalidateQueries({ queryKey: ["profile", "agar-cdp-statuses"] });
        void client.invalidateQueries({ queryKey: key });
      }
    } catch (error) {
      if (!controller.signal.aborted && currentAgarScope(client, scope, "manufacturer")) {
        setFailure(error);
        const confirmed = error instanceof ApiError && error.status < 500 && ![408, 429].includes(error.status);
        if (confirmed) {
          setAttempt(null);
          void client.invalidateQueries({ queryKey: key });
          if ([401, 403].includes(error.status) || error.code === "agar_request_account_changed") refreshSession();
        }
      }
    } finally {
      if (operation.current === controller) operation.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const errorCode = failure instanceof ApiError ? failure.code : null;
  const saved = active && receipt?.stamp === stamp ? receipt.saved : null;
  const contents = !active
    ? sessionError
      ? <Alert variant="destructive"><AlertDescription>{t("accessLost")}</AlertDescription>
          <Button size="sm" variant="outline" onClick={refreshSession}>{t("retry")}</Button></Alert>
      : <p role="status">{t("checking")}</p>
    : products.isError
      ? <Alert variant="destructive"><AlertDescription>{t("productsUnavailable")}</AlertDescription>
          <Button size="sm" variant="outline" onClick={() => void products.refetch()}>{t("retry")}</Button></Alert>
      : !verified
        ? <p role="status">{t("checking")}</p>
        : choices.length === 0
          ? <p className="text-sm text-muted-foreground">{t("noVerifiedProducts")}</p>
          : <>
            <Select items={[{ value: null, label: t("chooseVerifiedProduct") }, ...choices]}
              value={stable ?? null} onValueChange={select} disabled={attempt !== null || busy}>
              <SelectTrigger className="w-full sm:max-w-md" aria-label={t("chooseVerifiedProduct")}><SelectValue /></SelectTrigger>
              <SelectContent alignItemWithTrigger={false}>
                {choices.map((line) => <SelectItem key={line.value} value={line.value}>
                  {line.label}
                </SelectItem>)}
              </SelectContent>
            </Select>
            {stable && eligibility.fetchStatus !== "idle" && <p role="status">{t("checking")}</p>}
            {stable && eligibility.isError && <Alert variant="destructive">
              <AlertDescription>{t(revisionChanged ? "verifiedRevisionChanged" : "eligibilityUnavailable")}</AlertDescription>
              <Button size="sm" variant="outline" onClick={() => {
                if (revisionChanged) {
                  select(null);
                  void products.refetch();
                } else void eligibility.refetch();
              }}>{t(revisionChanged ? "reloadVerifiedProducts" : "retry")}</Button>
            </Alert>}
            {current && !saved && !attempt && current.status !== "eligible" &&
              <p role="status" className="text-sm text-muted-foreground">{t(`eligibility.${current.status}`)}</p>}
            {ready && failure !== null && !attempt && <Alert variant="destructive">
              <AlertDescription>{t(errorCode === "agar_request_evidence_changed" ? "choiceChanged"
                : errorCode === "agar_request_already_recorded" ? "alreadyRecorded" : "cannotSend")}</AlertDescription>
            </Alert>}
            {eligible && product && revision && mainRevision && !attempt && !saved && <AlertDialog
              open={shownConfirmation !== null}
              onOpenChange={(open) => setConfirm(open ?
                { token: current.eligibilityToken!, stamp, revision, mainRevision, label: product.label } : null)}>
              <AlertDialogTrigger render={<Button size="sm" />}>{t("request")}</AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>{t("confirmTitle")}</AlertDialogTitle>
                  <AlertDialogDescription>{t("confirmDesc", { product: product.label })}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
                  <AlertDialogAction onClick={() => {
                    if (!stable || !shownConfirmation) return;
                    void send({ scope, profileId, productLineIdentityId: stable,
                      eligibilityToken: shownConfirmation.token, key: crypto.randomUUID() });
                  }}>{t("confirm")}</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>}
          </>;

  return <Card>
    <CardHeader><CardTitle>{t("makerTitle")}</CardTitle><CardDescription>{t("makerIntro")}</CardDescription></CardHeader>
    <CardContent className="space-y-3">
      {contents}
      {active && saved && <div role="status" className="flex flex-wrap items-center gap-2">
        <p>{t("received")}</p><Badge variant="secondary">{record(`statuses.${saved.status}`)}</Badge>
      </div>}
      {active && busy && <p role="status">{t("sending")}</p>}
      {active && attempt && !busy && <Alert>
        <AlertDescription>{t("retryHint")}</AlertDescription>
        <Button size="sm" variant="outline" onClick={() => void send(attempt)}>{t("retryExact")}</Button>
        <Button size="sm" variant="ghost" onClick={() => { setAttempt(null); setFailure(null); if (stable) void eligibility.refetch(); }}>
          {t("reloadChoice")}
        </Button>
      </Alert>}
    </CardContent>
  </Card>;
}
