import { useLayoutEffect, useRef, useState } from "react";
import { CancelledError, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { useTranslations } from "use-intl";
import { can, requestReconciliationSchema, type RequestReconciliation } from "@imbc/contracts";
import { PageTitle } from "@/components/app/page-title";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { meKey, useMe, type Me } from "@/lib/session";
import { RequestsFailure } from "./feedback";
import {requestTerminal} from "./authority";
const same = (m: Me | undefined, a: Me["user"]) =>
  !!m &&
  m.gates.mfa &&
  m.gates.responsibility &&
  m.user.id === a.id &&
  m.user.organizationId === a.organizationId &&
  m.user.organizationType === a.organizationType &&
  m.user.role === a.role;
export function RequestReconciliationPage() {
  const m = useMe(),
    t = useTranslations("operatorRequests"),
    a = m.data?.user;
  if (m.isPending) return <p>{t("loading")}</p>;
  if (m.isError) return <RequestsFailure error={m.error} />;
  if (
    !a ||
    !same(m.data, a) ||
    a.organizationType !== "imbc" ||
    !["expert", "director"].includes(a.role) ||
    !can(a.role, "imbc_request.read", "c_imbc")
  )
    return <RequestsFailure error={new ApiError(403, "forbidden", "")} />;
  return <Reconciliation key={a.id + ":" + a.organizationId + ":" + a.organizationType + ":" + a.role} actor={a} />;
}
function Reconciliation({ actor }: { actor: Me["user"] }) {
  const t = useTranslations("operatorRequests"),
    format = useFormat(),
    client = useQueryClient(),
    [p, setP] = useSearchParams(),
    offset = /^\d{1,7}$/.test(p.get("offset") ?? "0") ? Number(p.get("offset") ?? 0) : 0,
    [mount] = useState(() => crypto.randomUUID()),
    [barrier, setBarrier] = useState<unknown>(null),
    refusal = useRef<unknown>(null),
    life = useRef({ alive: true, epoch: 0 }),
    pending = useRef(new Set<AbortController>()),
    prefix = ["request-reconciliation", mount, actor.id, actor.organizationId, actor.role],
    key = [...prefix, offset];
  const read = (signal: AbortSignal) =>
    api("/v1/imbc/request-reconciliation?offset=" + offset + "&limit=25", { signal }).then((v) =>
      requestReconciliationSchema.parse(v),
    );
  function refuse(e: unknown) {
    if (!life.current.alive) return;
    if (requestTerminal(refusal.current) && !requestTerminal(e)) return;
    refusal.current = e;
    life.current.epoch++;
    setBarrier(e);
    for (const c of pending.current) c.abort();
    void client.cancelQueries({ queryKey: prefix });
    client.removeQueries({ queryKey: prefix });
  }
  useLayoutEffect(() => {
    const l = life.current,
      cs = pending.current;
    l.alive = true;
    const sub = client.getQueryCache().subscribe((e) => {
      if (e.query.queryKey.length === meKey.length && meKey.every((v, i) => v === e.query.queryKey[i])) {
        if (!same(client.getQueryData<Me>(meKey), actor)) refuse(new ApiError(403, "forbidden", ""));
        else if (e.type === "updated" && e.action.type === "error") refuse(e.query.state.error);
      }
    });
    return () => {
      l.alive = false;
      l.epoch++;
      for (const c of cs) c.abort();
      sub();
      void client.cancelQueries({ queryKey: prefix });
      client.removeQueries({ queryKey: prefix });
    };
    // Immutable identity for this lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mount, client]);
  function capture() {
    const state = client.getQueryState(meKey),
      epoch = life.current.epoch,
      query = client.getQueryCache().find({ queryKey: meKey, exact: true });
    return () => {
      const s = client.getQueryState(meKey);
      if (!life.current.alive || life.current.epoch !== epoch)
        throw new CancelledError({ silent: true, revert: false });
      if (!same(client.getQueryData<Me>(meKey), actor) || client.getQueryCache().find({ queryKey: meKey, exact: true }) !== query)
        throw new ApiError(403, "forbidden", "");
      // A fresh proof for the same actor supersedes this request, without asserting a permission denial.
      if (s?.dataUpdateCount !== state?.dataUpdateCount || s?.errorUpdateCount !== state?.errorUpdateCount)
        throw new ApiError(503, "busy", "");
    };
  }
  const guards = useRef(new WeakMap<object, () => void>()),
    q = useQuery({
      queryKey: key,
      enabled: barrier === null,
      retry: false,
      gcTime: 0,
      staleTime: 0,
      queryFn: async ({ signal }) => {
        const assert = capture();
        try {
          assert();
          const next = await read(signal);
          assert();
          guards.current.set(next, assert);
          return next;
        } catch (e) {
          if (!signal.aborted && life.current.alive) refuse(e);
          throw e;
        }
      },
      structuralSharing: (_old, next) => {
        guards.current.get(next as object)?.();
        return next;
      },
    });
  async function recover() {
    const c = new AbortController(),
      assert = capture();
    pending.current.add(c);
    try {
      const m = await api<Me>("/auth/me", { signal: c.signal });
      assert();
      if (!same(m, actor)) throw new ApiError(403, "forbidden", "");
      const next = await read(c.signal);
      assert();
      client.setQueryData(key, next);
      refusal.current = null;
      setBarrier(null);
    } catch (e) {
      if (!c.signal.aborted && life.current.alive) refuse(e);
    } finally {
      pending.current.delete(c);
    }
  }
  const data: RequestReconciliation | undefined = q.data,
    field = (v: Record<string, unknown>, k: string) => (typeof v[k] === "string" ? (v[k] as string) : "");
  return (
    <div className="mx-auto flex max-w-4xl min-w-0 flex-col gap-4">
      <PageTitle title={t("reconciliation")} />
      <h1 className="text-2xl font-semibold">{t("reconciliation")}</h1>
      <Link to="/imbc/requests">{t("requests")}</Link>
      <p>{t("reconciliationHint")}</p>
      {barrier !== null ? (
        <RequestsFailure error={barrier} retry={() => void recover()} />
      ) : q.isPending ? (
        <p role="status">{t("loading")}</p>
      ) : (
        data && (
          <>
            <ul className="space-y-4">
              {data.items.map((item) => (
                <li
                  key={item.sourceTable + item.sourceId}
                  className="min-w-0 space-y-2 rounded-lg border p-4 wrap-anywhere"
                >
                  <h2 className="font-semibold">
                    {field(item.original, "subject") ||
                      t(item.sourceTable === "imbc_requests" ? "titleImbc" : "titleManufacturer")}
                  </h2>
                  <ul>
                    {item.issueCodes.map((code) => (
                      <li key={code}>{t("issues." + code)}</li>
                    ))}
                  </ul>
                  {field(item.original,"section")&&<p>{t("legacySection")}: {field(item.original,"section")}</p>}
                  <p className="whitespace-pre-wrap">
                    {field(item.original, "message") || field(item.original, "free_text")}
                  </p>
                  {field(item.original, "reply") && (
                    <p className="whitespace-pre-wrap">
                      {t("reply")}: {field(item.original, "reply")}
                    </p>
                  )}
                  <p>{format.dateTime(field(item.original, "created_at"))}</p>
                </li>
              ))}
            </ul>
            {data.items.length === 0 && <p>{t("empty")}</p>}
            <div data-cabinet-result="requests-reconciliation" className="flex flex-wrap gap-3">
              <Button
                variant="outline"
                disabled={offset === 0}
                onClick={() => {
                  const next = new URLSearchParams(p);
                  next.set("offset", String(Math.max(0, offset - 25)));
                  setP(next);
                }}
              >
                {t("previous")}
              </Button>
              <span>{t("total", { total: format.number(data.total) })}</span>
              <Button
                variant="outline"
                disabled={offset + 25 >= data.total}
                onClick={() => {
                  const next = new URLSearchParams(p);
                  next.set("offset", String(offset + 25));
                  setP(next);
                }}
              >
                {t("next")}
              </Button>
            </div>
          </>
        )
      )}
    </div>
  );
}
