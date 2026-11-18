import type { AgarApplicabilityDecision, AgarApplicabilityRead } from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { productName } from "@/features/agar-cdp/data";
import { ApiError } from "@/lib/api";
import { currentAgarScope } from "./access";
import { decideApplicability, freshAgar, lostAgarAuthority, readApplicability, setupAgarKey, type AgarScope } from "./api";

type Candidate = AgarApplicabilityRead["candidates"][number];
type Choice = Readonly<{ input: AgarApplicabilityDecision; stamp: number; label: string; group: string }>;

export function SmeAgarApplicability({ scope, profileId, stable, stamp, active, close }: {
  scope: AgarScope; profileId: string; stable: string; stamp: number; active: boolean; close: () => void;
}) {
  const t = useTranslations("agarRequests");
  const locale = useLocale();
  const client = useQueryClient();
  const [filter, setFilter] = useState("");
  const [search, setSearch] = useState("");
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [notice, setNotice] = useState<"approve" | "revoke" | null>(null);
  const [busy, setBusy] = useState(false);
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);
  const key = setupAgarKey(scope, profileId, stable);
  const after = cursors.at(-1) ?? null;
  const options = useQuery({
    ...freshAgar, queryKey: [...key, search, after, stamp], enabled: active,
    queryFn: ({ signal }) => readApplicability(scope, profileId, stable, search, after, signal),
  });
  const data = active && options.fetchStatus === "idle" && options.isSuccess ? options.data : undefined;
  const verified = data?.verifiedProduct;
  function groupLabel({ commodityGroupCode: code, commodityGroupNames: names }: Candidate) {
    const name = (locale === "en" || locale === "ru" || locale === "kk" ? names[locale] : null) ?? names.kk ?? names.ru ?? names.en;
    return name ? t("commodityGroupDetail", { name, code }) : code;
  }
  const currentChoice = active && verified && choice?.stamp === stamp &&
    choice.input.expectedProductLineId === verified.id && data.candidates.some((candidate) =>
      candidate.technicalProductId === choice.input.technicalProductId &&
      (candidate.approval?.id ?? null) === choice.input.expectedApprovalId &&
      candidate.productLabel === choice.label && groupLabel(candidate) === choice.group) ? choice : null;

  function choose(entry: Candidate, decision: "approve" | "revoke") {
    if (busy || !verified || !currentAgarScope(client, scope, "setup")) return;
    setNotice(null);
    setFailure(null);
    setChoice({ stamp, label: entry.productLabel, group: groupLabel(entry), input: {
      ...scope, decision, expectedProductLineId: verified.id, technicalProductId: entry.technicalProductId,
      expectedApprovalId: entry.approval?.id ?? null,
    } });
  }
  async function save() {
    if (operation.current || !currentChoice || !currentAgarScope(client, scope, "setup")) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setChoice(null);
    try {
      await decideApplicability(profileId, stable, currentChoice.input, controller.signal);
      if (!controller.signal.aborted && currentAgarScope(client, scope, "setup")) setNotice(currentChoice.input.decision);
    } catch (error) {
      if (!controller.signal.aborted && currentAgarScope(client, scope, "setup")) setFailure(error);
    } finally {
      if (operation.current === controller) operation.current = null;
      if (!controller.signal.aborted) {
        setBusy(false);
        void client.invalidateQueries({ queryKey: key });
      }
    }
  }

  return <Card>
    <CardHeader className="sm:grid-cols-[1fr_auto]">
      <div className="space-y-1"><CardTitle>{t("setupTitle")}</CardTitle><CardDescription>{t("setupIntro")}</CardDescription></div>
      <Button type="button" size="sm" disabled={busy} variant="ghost" onClick={close}>{t("close")}</Button>
    </CardHeader>
    <CardContent className="space-y-4">
      {!active ? <p role="status">{t("checking")}</p> : options.isError ? <Alert variant="destructive">
        <AlertDescription>{t(lostAgarAuthority(options.error) ? "setupForbidden" : "setupUnavailable")}</AlertDescription>
        <Button size="sm" variant="outline" onClick={() => void options.refetch()}>{t("retry")}</Button>
      </Alert> : !data ? <p role="status">{t("checking")}</p> : !verified ? <p>{t("notCurrent")}</p> : <>
        <p className="text-sm font-medium">{t("verifiedLine", { product: productName(verified, locale) ?? t("unnamedProduct") })}</p>
        <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
          event.preventDefault();
          setSearch(filter.trim());
          setCursors([null]);
          setChoice(null);
        }}>
          <Field className="flex-1 min-w-44 max-w-md"><FieldLabel htmlFor="agar-technical-search">{t("searchLabel")}</FieldLabel>
            <Input id="agar-technical-search" maxLength={240} value={filter} onChange={(event) => setFilter(event.target.value)} />
          </Field>
          <Button type="submit" size="sm" variant="outline" disabled={busy}>{t("search")}</Button>
        </form>
        {notice && <p role="status">{t(notice === "approve" ? "approvalSaved" : "revocationSaved")}</p>}
        {failure !== null && <Alert variant="destructive">
          <AlertDescription>{t(lostAgarAuthority(failure) ? "setupForbidden"
            : failure instanceof ApiError && failure.status === 409 ? "choiceChanged" : "setupUnconfirmed")}</AlertDescription>
        </Alert>}
        {!data.candidates.length && <p className="text-sm text-muted-foreground">{t("noCandidates")}</p>}
        <ul className="space-y-2">
          {data.candidates.map((candidate) => {
            const approved = candidate.approval !== null && candidate.approval.revokedAt === null;
            const exact = approved && candidate.approval?.approvedProductLineId === verified.id;
            return <li key={candidate.technicalProductId} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
              <div className="min-w-0 space-y-1">
                <p className="break-words font-medium">{candidate.productLabel}</p>
                <p className="break-words text-sm text-muted-foreground">{groupLabel(candidate)}</p>
                <div className="flex flex-wrap gap-2">
                  <Badge variant="outline">{t(candidate.hasLiveStr ? "strPresent" : "strAbsent")}</Badge>
                  {candidate.retired && <Badge variant="secondary">{t("retired")}</Badge>}
                  {exact && <Badge variant="secondary">{t("approved")}</Badge>}
                  {approved && !exact && <Badge variant="secondary">{t("priorRevision")}</Badge>}
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {approved && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => choose(candidate, "revoke")}>
                  {t("revoke")}
                </Button>}
                {!exact && !candidate.retired && <Button type="button" size="sm" disabled={busy} onClick={() => choose(candidate, "approve")}>
                  {t(approved ? "reaffirm" : "approve")}
                </Button>}
              </div>
            </li>;
          })}
        </ul>
        {(data.nextAfter || cursors.length > 1) && <div className="flex gap-2">
          <Button type="button" size="sm" variant="outline" disabled={busy || cursors.length === 1}
            onClick={() => setCursors((old) => old.slice(0, -1))}>{t("previous")}</Button>
          <Button type="button" size="sm" variant="outline" disabled={busy || !data.nextAfter}
            onClick={() => setCursors((old) => [...old, data.nextAfter])}>{t("next")}</Button>
        </div>}
        <AlertDialog open={currentChoice !== null} onOpenChange={(open) => { if (!open) setChoice(null); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t(currentChoice?.input.decision === "revoke" ? "confirmRevoke" : "confirmApprove")}</AlertDialogTitle>
              <AlertDialogDescription>{t("setupConfirmDesc", { product: currentChoice?.label ?? "", group: currentChoice?.group ?? "" })}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
              <AlertDialogAction onClick={() => void save()}>{t("confirm")}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </>}
    </CardContent>
  </Card>;
}
