import {PortalKeyRegister} from './portal-key-register';
import {useSmallScreen} from '@/portal/ui/use-small-screen';
import {Button as PortalButton} from '@/portal/ui/button';
import {Field as PortalField,inputClass} from '@/portal/ui/field';
import {fieldInvalidProps} from '@/portal/ui/field-a11y';
import {Panel} from '@/portal/ui/panel';
import {Property} from '@/portal/ui/property';
import {
  PULL_ADMIN_DETAILS_HEADER, PULL_ADMIN_SESSION_HEADER, pullAdminDetailsSchema, pullAdminIssuedSchema, pullAdminListSchema, pullAdminRevokedSchema,
  pullAdminSessionScopeSchema, type AdminOrganization, type PullAdminCredential,
} from "@imbc/contracts";
import { onlineManager, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { meKey, type Me, useMe } from "@/lib/session";

type Scope = { userId: string; organizationId: string; sessionScope: string };
type Action = { kind: "issue" } | { kind: "revoke"; row: PullAdminCredential };
type Operation = { target: string; action: Action; controller: AbortController; dispatched: boolean };
type Metadata = { target: string; rows: (PullAdminCredential & {purpose?:string|null})[] };
type IssuedCredential = { target: string; generation: number } & Pick<PullAdminCredential, "id" | "keyPrefix" | "issuedAt" | "expiresAt">;
type Disclosure = IssuedCredential & { key: string };

function scopeOf(me: Me | undefined): Scope | null {
  if (me?.user.role !== "administrator" || me.user.organizationType !== "imbc" ||
    !me.gates.mfa || !me.gates.responsibility || me.gates.initialNdaRequired ||
    !pullAdminSessionScopeSchema.safeParse(me.adminSessionScope).success) return null;
  return { userId: me.user.id, organizationId: me.user.organizationId, sessionScope: me.adminSessionScope! };
}
const sameScope = (a: Scope | null, b: Scope) =>
  a?.userId === b.userId && a.organizationId === b.organizationId && a.sessionScope === b.sessionScope;
const currentKey = (row: PullAdminCredential) =>
  row.revokedAt === null && (row.expiresAt === null || Date.parse(row.expiresAt) > Date.now());
function exactActiveCredential(rows: readonly PullAdminCredential[], issued: IssuedCredential) {
  const active=rows.filter(currentKey);
  if(active.length>2||new Set(active.map(r=>r.id)).size!==active.length||new Set(active.map(r=>r.keyPrefix)).size!==active.length)return null;
  const credential=active.find(r=>r.id===issued.id);
  return credential && credential.id === issued.id && credential.keyPrefix === issued.keyPrefix &&
    credential.issuedAt === issued.issuedAt && credential.expiresAt === issued.expiresAt ? credential : null;
}
const scopedRefusal = (error: unknown): error is ApiError =>
  error instanceof ApiError && [401, 403, 404].includes(error.status);
const path = (id: string) => `/v1/admin/pull-api/${encodeURIComponent(id)}`;

type Operator=Pick<AdminOrganization,'id'|'name'|'type'>;
export function AdminPullAccess({organizations,portal=false,initialOrg}:{organizations:readonly Operator[];portal?:boolean;initialOrg?:string|null}) {
  const small=useSmallScreen();
  const me = useMe({revalidateSensitiveView:!portal});
  const scope = me.isError ? null : scopeOf(me.data);
  if (!scope) return null;
  return <Workbench key={`${scope.userId}:${scope.organizationId}:${scope.sessionScope}:${portal?small:false}`} scope={scope} portal={portal} small={portal&&small} initialOrg={initialOrg}
    operators={organizations.filter(org => org.type === "operator")} />;
}

function Workbench({scope,operators,portal,small,initialOrg}:{scope:Scope;operators:readonly Operator[];portal:boolean;small:boolean;initialOrg?:string|null}) {
  const t = useTranslations("adminPull"),
    sys = useTranslations("adminSystem"),
    accounts = useTranslations("adminAccounts"),
    format = useFormat(),
    client = useQueryClient(),
    selectId = useId();
  const [target, setTarget] = useState<string | null>(()=>portal?(operators.find(x=>x.id===initialOrg)?.id??operators[0]?.id??null):null);
  const [purpose,setPurpose]=useState("");
  const [purposeError,setPurposeError]=useState(false);
  const [metadata, setMetadata] = useState<Metadata | null>(null);
  const [reload, setReload] = useState(0);
  const [readError, setReadError] = useState(false);
  const [retired, setRetired] = useState<"sessionChanged" | "accessChanged" | null>(null);
  const [checking, setChecking] = useState(false);
  const [confirmation, setConfirmation] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<"revoked" | "revokeFailed" | "actionCancelled" | "twoKeyLimit" | null>(null);
  const beforeIssuance=useRef(new Map<string,Set<string>>());
  const unresolved=(_org:string,rows:readonly PullAdminCredential[])=>rows.some(currentKey);
  const [ambiguous, setAmbiguous] = useState<ReadonlySet<string>>(() => new Set());
  const [secret, setSecret] = useState<Disclosure | null>(null);
  const [copyStatus, setCopyStatus] = useState<"copied" | "copyFailed" | null>(null);
  const committedTarget = useRef<string | null>(null);
  const lifetime = useRef({ mounted: false, retired: false });
  const previousOperation = useRef<Operation | null>(null);
  const read = useRef<AbortController | null>(null);
  const copyRequest = useRef<AbortController | null>(null);
  // Metadata only: this fence survives hiding the secret for Copy's /me checks without retaining another plaintext copy.
  const heldCredential = useRef<IssuedCredential | null>(null);
  const credentialGeneration = useRef(0);
  const validationPending = useRef(false);
  const operator = operators.find(org => org.id === target);
  const orgId = operator?.id ?? null;
  const { userId, organizationId, sessionScope } = scope;

  const sameIdentity = useCallback(() => sameScope(scopeOf(client.getQueryData<Me>(meKey)), {
      userId, organizationId, sessionScope,
    }), [client, userId, organizationId, sessionScope]);
  const live = useCallback(() => lifetime.current.mounted && !lifetime.current.retired &&
    !validationPending.current && onlineManager.isOnline() && document.visibilityState !== "hidden" &&
    client.getQueryState(meKey)?.fetchStatus === "idle" && !client.getQueryState(meKey)?.error &&
    sameIdentity(), [client, sameIdentity]);
  const forTarget = useCallback((id: string) => live() && committedTarget.current === id, [live]);
  const headers = useMemo(() => ({ [PULL_ADMIN_SESSION_HEADER]: sessionScope }), [sessionScope]);
  function clearSecret() {
    heldCredential.current = null;
    copyRequest.current?.abort();
    copyRequest.current = null;
    setSecret(null);
    setCopyStatus(null);
  }
  const retire = useCallback((reason: "sessionChanged" | "accessChanged" = "sessionChanged") => {
    if (!lifetime.current.mounted || lifetime.current.retired) return;
    lifetime.current.retired = true;
    heldCredential.current = null;
    previousOperation.current?.controller.abort();
    copyRequest.current?.abort();
    copyRequest.current = null;
    read.current?.abort();
    setRetired(reason);
    setSecret(null);
    setCopyStatus(null);
    setConfirmation(null);
    setMetadata(null);
  }, []);
  const suspend = useCallback(() => {
    if (!lifetime.current.mounted || lifetime.current.retired) return;
    // Fence async continuations synchronously, before React can clear the disclosure from the DOM.
    validationPending.current = true;
    heldCredential.current = null;
    const op = previousOperation.current;
    if (op?.dispatched && op.action.kind === "issue")
      setAmbiguous(old => new Set(old).add(op.target));
    op?.controller.abort();
    previousOperation.current = null;
    copyRequest.current?.abort();
    copyRequest.current = null;
    read.current?.abort();
    setSecret(null);
    setCopyStatus(null);
    setConfirmation(null);
    setBusy(false);
    setMetadata(null);
    setChecking(true);
  }, []);
  useLayoutEffect(() => {
    const work = lifetime.current;
    work.mounted = true;
    // Observe even A -> B -> A before a React render. This old workbench may never publish again.
    const unsubscribe = client.getQueryCache().subscribe(event => {
      if (event.query.queryKey.length !== 2 || event.query.queryKey[0] !== meKey[0] || event.query.queryKey[1] !== meKey[1]) return;
      if (event.type === "removed" || event.query.state.error || !sameIdentity()) retire();
      else if (event.query.state.fetchStatus !== "idle" || event.query.state.isInvalidated) suspend();
      else if (event.type === "updated" && event.action.type === "success" &&
        onlineManager.isOnline() && document.visibilityState !== "hidden") {
        validationPending.current = false;
        setChecking(false);
      }
    });
    const revalidate = () => {
      suspend();
      if (onlineManager.isOnline() && document.visibilityState !== "hidden")
        void client.invalidateQueries({ queryKey: meKey, exact: true });
    };
    const unsubscribeNetwork = onlineManager.subscribe(online => { if (online) revalidate(); else suspend(); });
    window.addEventListener("focus", revalidate);
    window.addEventListener("offline", suspend);
    window.addEventListener("online", revalidate);
    document.addEventListener("visibilitychange", revalidate);
    return () => {
      work.mounted = false;
      heldCredential.current = null;
      read.current?.abort();
      copyRequest.current?.abort();
      previousOperation.current?.controller.abort();
      unsubscribe();
      unsubscribeNetwork();
      window.removeEventListener("focus", revalidate);
      window.removeEventListener("offline", suspend);
      window.removeEventListener("online", revalidate);
      document.removeEventListener("visibilitychange", revalidate);
    };
  }, [client, sameIdentity, retire, suspend]);

  useLayoutEffect(() => { committedTarget.current = orgId; }, [orgId]);
  useEffect(() => {
    if (!orgId || !live()) return;
    const controller = new AbortController();
    const generation = credentialGeneration.current;
    read.current = controller;
    const current = () => !controller.signal.aborted && read.current === controller &&
      generation === credentialGeneration.current && forTarget(orgId);
    void (async () => {
      try {
        const result=(portal?pullAdminDetailsSchema:pullAdminListSchema).safeParse(await api<unknown>(path(orgId),{headers:portal?{...headers,[PULL_ADMIN_DETAILS_HEADER]:"2"}:headers,signal:controller.signal}));
        if (!current()) return;
        if (!result.success || result.data.organizationId !== orgId || result.data.sessionScope !== sessionScope) {
          retire("accessChanged");
          return;
        }
        const issued = heldCredential.current;
        if (issued && issued.target === orgId && issued.generation === generation &&
          !exactActiveCredential(result.data.credentials, issued)) {
          // A newer accepted list can invalidate an older successful Copy proof while its final /me is held.
          retire("accessChanged");
          return;
        }
        setMetadata({ target: orgId, rows: result.data.credentials });
      } catch (error) {
        if (current()) {
          if (scopedRefusal(error)) retire(error.status === 401 ? "sessionChanged" : "accessChanged");
          else setReadError(true);
        }
      }
    })();
    return () => controller.abort();
  }, [orgId, reload, checking, forTarget, headers, live, retire, sessionScope, portal]);

  function markAmbiguous(id: string) {
    setAmbiguous(old => new Set(old).add(id));
  }
  function select(value: string | null) {
    const id = operators.some(org => org.id === value) ? value : null;
    if (!live() || id === committedTarget.current) return;
    const operation = previousOperation.current;
    if (operation?.action.kind === "issue" && operation.dispatched) markAmbiguous(operation.target);
    operation?.controller.abort();
    read.current?.abort();
    previousOperation.current = null;
    credentialGeneration.current++;
    committedTarget.current = id;
    setTarget(id);
    setMetadata(null);
    setReadError(false);
    setBusy(false);
    setConfirmation(null);
    setNotice(null);
    clearSecret();
  }
  function refresh() {
    read.current?.abort();
    setMetadata(null);
    setReadError(false);
    setReload(value => value + 1);
  }
  async function checkSession(id: string, signal: AbortSignal) {
    // Even an explicit copy recheck clears the rendered secret; only its fenced local continuation may copy it.
    setSecret(null);
    setCopyStatus(null);
    let me: Me;
    try {
      me = await api<Me>("/auth/me", { signal });
    } catch (error) {
      if (!signal.aborted && forTarget(id) && error instanceof ApiError && [401, 403].includes(error.status)) {
        retire();
        return false;
      }
      throw error;
    }
    if (signal.aborted || !forTarget(id)) return false;
    if (!sameScope(scopeOf(me), scope)) {
      retire();
      return false;
    }
    return true;
  }
  function submitIssue(action: Action) {
    if (!purpose.trim()) { setPurposeError(true); document.getElementById("admin-key-purpose")?.focus(); return; }
    void perform(action);
  }
  async function perform(action: Action) {
    if (small || !orgId || !forTarget(orgId) || previousOperation.current || metadata?.target !== orgId) return;
    if(portal&&action.kind==="issue"&&!purpose.trim())return;
    const rows = metadata.rows;
    if(action.kind==="issue"&&(rows.filter(currentKey).length>=2||(ambiguous.has(orgId)&&unresolved(orgId,rows))))return;
    if(action.kind==="issue")beforeIssuance.current.set(orgId,new Set(rows.filter(currentKey).map(row=>row.id)));
    if (action.kind === "revoke" && !rows.some(row => row.id === action.row.id && !row.revokedAt)) return;
    const op: Operation = { target: orgId, action, controller: new AbortController(), dispatched: false };
    const { signal } = op.controller;
    const current = () => !signal.aborted && previousOperation.current === op && forTarget(op.target);
    previousOperation.current = op;
    credentialGeneration.current++;
    read.current?.abort();
    setConfirmation(null);
    setBusy(true);
    setNotice(null);
    clearSecret();
    try {
      if (!await checkSession(op.target, signal) || !current()) return;
      op.dispatched = true;
      if (action.kind === "issue") {
        // Call directly. The one-time secret is never a query or mutation result in React Query.
        const result = pullAdminIssuedSchema.safeParse(await api<unknown>(path(op.target), { method: "POST", json: portal?{purpose:purpose.trim()}:{}, headers, signal }));
        if (!current()) return;
        if (!result.success || result.data.organizationId !== op.target || result.data.sessionScope !== scope.sessionScope)
          throw new Error("pull scope mismatch");
        if (!await checkSession(op.target, signal) || !current()) return;
        const { id, keyPrefix, issuedAt, expiresAt, key } = result.data;
        const issued = { target: op.target, generation: credentialGeneration.current, id, keyPrefix, issuedAt, expiresAt };
        heldCredential.current = issued;
        setSecret({ ...issued, key });
        setAmbiguous(old => {
          const remaining = new Set(old);
          remaining.delete(op.target);
          return remaining;
        });
      } else {
        const result = pullAdminRevokedSchema.safeParse(await api<unknown>(`${path(op.target)}/${encodeURIComponent(action.row.id)}`, {
          method: "DELETE", headers, signal,
        }));
        if (!current()) return;
        if (!result.success || result.data.organizationId !== op.target || result.data.sessionScope !== scope.sessionScope ||
          result.data.id !== action.row.id) throw new Error("pull scope mismatch");
        if (!await checkSession(op.target, signal) || !current()) return;
        if(ambiguous.has(op.target)&&!beforeIssuance.current.get(op.target)?.has(action.row.id)&&!rows.some(r=>r.id!==action.row.id&&currentKey(r)&&!beforeIssuance.current.get(op.target)?.has(r.id))){
          setAmbiguous(old=>{const next=new Set(old);next.delete(op.target);return next;});
        }
        setNotice("revoked");
      }
    } catch (error) {
      if (!current()) return;
      if (scopedRefusal(error)) {
        retire(error.status === 401 ? "sessionChanged" : "accessChanged");
        return;
      }
      if (!op.dispatched) setNotice("actionCancelled");
      else if (error instanceof ApiError && error.code==="pull_api_two_key_limit") setNotice("twoKeyLimit");
      else if (action.kind === "issue") markAmbiguous(op.target);
      else setNotice("revokeFailed");
    } finally {
      if (current()) {
        previousOperation.current = null;
        setBusy(false);
        if (op.dispatched) refresh();
      }
    }
  }
  async function copy(disclosure: Disclosure) {
    const issued = heldCredential.current;
    if (!forTarget(disclosure.target) || copyRequest.current || !issued || issued.generation !== disclosure.generation) return;
    const controller = new AbortController();
    copyRequest.current = controller;
    const { signal } = controller;
    const current = () => !signal.aborted && copyRequest.current === controller && heldCredential.current === issued &&
      credentialGeneration.current === issued.generation && forTarget(disclosure.target);
    try {
      if (!await checkSession(disclosure.target, signal) || !current()) return;
      // /me establishes identity, not pull_api.manage. Re-read current persisted policy and the
      // selected operator under the scoped HTTP guard, then require this exact issued generation.
      const proof = pullAdminListSchema.safeParse(await api<unknown>(path(disclosure.target), { headers, signal }));
      if (!current()) return;
      if (!proof.success || proof.data.organizationId !== disclosure.target || proof.data.sessionScope !== sessionScope) {
        retire("accessChanged");
        return;
      }
      const credential = exactActiveCredential(proof.data.credentials, issued);
      if (!credential) {
        retire("accessChanged");
        return;
      }
      if (!await checkSession(disclosure.target, signal) || !current()) return;
      if (!currentKey(credential)) { retire("accessChanged"); return; }
      await navigator.clipboard.writeText(disclosure.key);
      if (current()) setCopyStatus("copied");
    } catch (error) {
      if (!current()) return;
      if (scopedRefusal(error)) retire(error.status === 401 ? "sessionChanged" : "accessChanged");
      else setCopyStatus("copyFailed");
    } finally {
      if (copyRequest.current === controller) copyRequest.current = null;
      if (heldCredential.current === issued) heldCredential.current = null;
    }
  }

  const rows = !checking && metadata?.target === orgId ? metadata.rows : null;
  const uncertain = orgId !== null && ambiguous.has(orgId);
  const disclosed = secret?.target === orgId && !retired && !checking && operator ? secret : null;
  return (
    <>
    {portal?<PortalKeyRegister operators={operators} orgId={orgId} rows={rows} choose={v=>{setPurpose("");select(v);}} mobile={small} busy={busy||checking}
      error={!!retired||!!readError} retry={refresh} ambiguous={uncertain} notice={notice?t(notice):undefined}
      blocked={!!rows&&(rows.filter(currentKey).length>=2||!!(uncertain&&orgId&&unresolved(orgId,rows)))}
      onIssue={()=>{setPurpose("");setPurposeError(false);setConfirmation({kind:"issue"});}} onRevoke={r=>setConfirmation({kind:"revoke",row:r})}/>:
    <Card className="min-w-0" size="sm">
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-3">
        {retired ? <Alert variant="destructive"><AlertDescription>{t(retired)}</AlertDescription></Alert>
          : operators.length === 0 ? <p className="text-muted-foreground">{t("noOperators")}</p> : <>
            <Label htmlFor={selectId}>{t("operator")}</Label>
            <Select value={orgId} onValueChange={select}
              items={[{ value: null, label: t("chooseOperator") }, ...operators.map(org => ({ value: org.id, label: org.name }))]}>
              <SelectTrigger id={selectId} className="w-full min-w-0 sm:max-w-sm"><SelectValue placeholder={t("chooseOperator")} /></SelectTrigger>
              <SelectContent>{operators.map(org => <SelectItem value={org.id} key={org.id}>{org.name}</SelectItem>)}</SelectContent>
            </Select>
            {uncertain && <Alert variant="destructive"><AlertDescription>{t("ambiguous")}</AlertDescription></Alert>}
            {notice && <p role="status">{t(notice)}</p>}
            {copyStatus && !disclosed && <p role="status">{t(copyStatus)}</p>}
            {orgId && readError ? <Alert variant="destructive">
              <AlertDescription>{t("loadFailed")}</AlertDescription>
              <Button variant="outline" size="sm" className="w-fit" onClick={refresh}>{t("refresh")}</Button>
            </Alert> : orgId && rows === null ? <p role="status">{t("loading")}</p> : null}
            {rows !== null && <>
              <div className="flex flex-wrap gap-2">
                <Button disabled={busy || rows.filter(currentKey).length>=2 || (uncertain && !!orgId && unresolved(orgId,rows))}
                  onClick={() => setConfirmation({ kind: "issue" })}>{t("issue")}</Button>
                <Button variant="outline" disabled={busy} onClick={refresh}>{t("refresh")}</Button>
              </div>
              {rows.length === 0 ? <p>{t("empty")}</p> :
                <Table>
                  <TableHeader><TableRow>
                    <TableHead>{t("prefix")}</TableHead><TableHead>{t("status")}</TableHead>
                    <TableHead>{t("issuedAt")}</TableHead><TableHead>{t("expiresAt")}</TableHead>
                    <TableHead>{t("revokedAt")}</TableHead><TableHead>{t("lastUsedAt")}</TableHead>
                    <TableHead><span className="sr-only">{t("actions")}</span></TableHead>
                  </TableRow></TableHeader>
                  <TableBody>{rows.map(row => <TableRow key={row.id}>
                    <TableCell className="font-mono">{row.keyPrefix}</TableCell>
                    <TableCell><Badge variant="outline">{t(row.revokedAt ? "revokedState" : currentKey(row) ? "active" : "expired")}</Badge></TableCell>
                    <TableCell>{format.dateTime(row.issuedAt)}</TableCell>
                    <TableCell>{row.expiresAt === null ? t("noExpiry") : format.dateTime(row.expiresAt)}</TableCell>
                    <TableCell>{format.dateTime(row.revokedAt)}</TableCell>
                    <TableCell>{format.dateTime(row.lastUsedAt)}</TableCell>
                    <TableCell>{row.revokedAt === null && <Button variant="outline" size="sm" disabled={busy}
                      aria-label={t("revokeNamed", { prefix: row.keyPrefix })}
                      onClick={() => setConfirmation({ kind: "revoke", row })}>{t("revoke")}</Button>}</TableCell>
                  </TableRow>)}</TableBody>
                </Table>}
            </>}
          </>}
      </CardContent></Card>}
      {/* Портал (прототип `admin-key-issue`, `api-secret`, `alert`): те же шаги в шторках `Panel`. */}
      {portal&&!small&&confirmation && operator && !retired && (confirmation.kind === "issue" ?
        <Panel open kind="admin-key-issue" icon="key" title={sys("issue")} onClose={() => setConfirmation(null)} footer={<>
          <PortalButton label={t("cancel")} onClick={() => setConfirmation(null)}/>
          <PortalButton primary label={sys("issue")} onClick={() => submitIssue(confirmation)}/></>}>
          {/* ADM-05, прототип `admin-key-issue`: «Выдать ключ» доступна сразу; пустое назначение — ошибка под полем. */}
          <form className="admin-form" noValidate onSubmit={e => { e.preventDefault(); submitIssue(confirmation); }}>
            <Property label={accounts("organization")}>{operator.name}</Property>
            <PortalField id="admin-key-purpose" label={sys("keyPurpose")} required error={purposeError ? sys("enterPurpose") : undefined}><input id="admin-key-purpose" className={inputClass} maxLength={160} {...fieldInvalidProps("admin-key-purpose", purposeError ? sys("enterPurpose") : undefined, true)} value={purpose} onChange={e=>{setPurpose(e.target.value);setPurposeError(false);}}/></PortalField>
          </form>
        </Panel> :
        <Panel open alert icon="key" title={sys("revokeTitle", { id: confirmation.row.keyPrefix })} onClose={() => setConfirmation(null)} footer={<>
          <PortalButton label={t("cancel")} onClick={() => setConfirmation(null)}/>
          <PortalButton danger label={sys("revokeKey")} onClick={() => void perform(confirmation)}/></>}>
          <p>{sys("revokeBody")}</p>
        </Panel>)}
      {portal&&!small&&disclosed && <Panel open kind="api-secret" icon="key" title={sys("keyCreated")} onClose={clearSecret} footer={<>
        <PortalButton label={t("dismissSecret")} onClick={clearSecret}/>
        <PortalButton primary icon="copy" label={sys("copySecret")} onClick={() => void copy(disclosed)}/></>}>
        <div className="admin-form">
          {operator && <Property label={accounts("organization")}>{operator.name}</Property>}
          <code className="api-secret" translate="no">{disclosed.key}</code>
          <p className="section-subtitle">{sys("secretWarning")}</p>
          {copyStatus && <p role="status">{t(copyStatus)}</p>}
        </div>
      </Panel>}
      {!portal&&!small&&confirmation && operator && !retired && <AlertDialog open onOpenChange={open => { if (!open) setConfirmation(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(confirmation.kind === "issue" ? "issueConfirm" : "revokeConfirm")}</AlertDialogTitle>
            <AlertDialogDescription>{confirmation.kind === "issue"
              ? t("issueConfirmHint", { organization: operator.name })
              : t("revokeConfirmHint", { organization: operator.name, prefix: confirmation.row.keyPrefix })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {portal&&confirmation.kind==="issue"&&<label className="form-field">{t("purpose")}<input className="form-input" maxLength={160} value={purpose} onChange={e=>setPurpose(e.target.value)}/></label>}
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <Button variant={confirmation.kind === "revoke" ? "destructive" : "default"}
              disabled={portal&&confirmation.kind==="issue"&&!purpose.trim()} onClick={() => void perform(confirmation)}>{t(confirmation.kind === "issue" ? "issue" : "revoke")}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>}
      {!portal&&!small&&disclosed && <Dialog open onOpenChange={open => { if (!open) clearSecret(); }}>
        <DialogContent showCloseButton={false}>
          <DialogHeader><DialogTitle>{t("secretTitle")}</DialogTitle><DialogDescription>{t("secretHint")}</DialogDescription></DialogHeader>
          <code className="rounded-md border bg-muted p-2 wrap-anywhere">{disclosed.key}</code>
          {copyStatus && <p role="status">{t(copyStatus)}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={clearSecret}>{t("dismissSecret")}</Button>
            <Button onClick={() => void copy(disclosed)}>{t("copy")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>}
    </>
  );
}
