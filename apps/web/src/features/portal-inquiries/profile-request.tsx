// OP-02 / OP-03: «Запросить данные» и «Уточнить данные» открывают шторку `newRequest` поверх каталога или профиля, как
// `profile-request` прототипа (`js/roles/operator.js:1148`), а не уводят на страницу запросов. Раздел предвыбран
// (OPR-26…28: `sectionKind` запроса). После отправки шторка закрывается, тост «Запрос отправлен» ведёт в переписку.
// Права решает сервер (GEN-08): интерфейс только прячет действие у тех, кому `operator_request.send` не дан.
import { catalogDownloadContext } from "@imbc/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useLayoutEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { useTranslations } from "use-intl";

import { ApiError } from "@/lib/api";
import { meKey, type Me } from "@/lib/session";
import { toast } from "@/portal/ui/toast-store";

import { InquiryLifetime, transport } from "./client";
import type { RequestSection } from "./request-sections";
import { Compose } from "./compose";
import { canSendProfileRequest, type OpenProfileRequest, ProfileRequestContext } from "./profile-request-context";

export function ProfileRequestProvider({ me, confirmed, children }: { me: Me | undefined; confirmed: boolean; children: ReactNode }) {
  const cache = useQueryClient();
  const owner = me && canSendProfileRequest(me) ? catalogDownloadContext(me.user) : null;
  const [target, setTarget] = useState<{ owner: string; profileId: string; section: RequestSection | null; key: string } | null>(null);
  // A changed/revoked actor owns no draft here, even when React reuses the page at the same URL.
  if (target && target.owner !== owner) setTarget(null);
  // Observe every definitive Me change, even if a revoked grant and a later login are batched into one React render.
  useLayoutEffect(() => cache.getQueryCache().subscribe(event => {
    if (event.type !== "updated" && event.type !== "removed") return;
    const query = event.query;
    if (query.queryKey.length !== meKey.length || !meKey.every((part, i) => query.queryKey[i] === part)) return;
    const liveQuery = cache.getQueryCache().find({ queryKey: meKey, exact: true });
    if (liveQuery && liveQuery !== query) return;
    const state = query.state, allowedMe = state.data as Me | undefined;
    if (event.type === "removed" || (state.error instanceof ApiError && [401, 403].includes(state.error.status))) {
      setTarget(null);
    } else if (state.status === "success" && state.fetchStatus === "idle") {
      const confirmedOwner = canSendProfileRequest(allowedMe) ? catalogDownloadContext(allowedMe!.user) : null;
      setTarget(previous => previous && previous.owner !== confirmedOwner ? null : previous);
    }
  }), [cache]);
  const current = useCallback(() => {
    const state = cache.getQueryState<Me>(meKey);
    return confirmed && owner !== null && state?.status === "success" && state.fetchStatus === "idle" &&
      !state.isInvalidated && canSendProfileRequest(state.data) && catalogDownloadContext(state.data!.user) === owner;
  }, [cache, confirmed, owner]);
  const open = useCallback<OpenProfileRequest>((profileId, section = null) => {
    if (owner && current()) setTarget({ owner, profileId, section, key: crypto.randomUUID() });
  }, [owner, current]);
  return (
    <ProfileRequestContext.Provider value={owner && confirmed ? open : null}>
      {children}
      {owner && target?.owner === owner ? (
        <ProfileRequestPanel key={target.key} identity={owner} confirmed={confirmed} current={current}
          profileId={target.profileId} section={target.section}
          onClose={() => setTarget(latest => latest?.key === target.key ? null : latest)} />
      ) : null}
    </ProfileRequestContext.Provider>
  );
}

function ProfileRequestPanel({
  identity,
  confirmed,
  current,
  profileId,
  section,
  onClose,
}: {
  identity: string;
  confirmed: boolean;
  current: () => boolean;
  profileId: string;
  section: RequestSection | null;
  onClose: () => void;
}) {
  const t = useTranslations("portalInquiries");
  const cache = useQueryClient();
  const navigate = useNavigate();
  const [lifetime] = useState(() => new InquiryLifetime());
  useLayoutEffect(() => lifetime.enter(), [lifetime]);
  const client = useMemo(
    () => transport(cache, identity, lifetime.signal, lifetime.active),
    [cache, identity, lifetime],
  );
  return (
    <Compose
      kind="manufacturer"
      visible={confirmed}
      initialProfile={profileId}
      initialSection={section}
      identity={identity}
      client={client}
      onClose={onClose}
      onSaved={(detail) => {
        if (!lifetime.active() || !current()) return;
        onClose();
        void cache.invalidateQueries({ queryKey: ["portal-inboxes"] });
        toast(t("sent"), {
          open: () => void navigate(`/operator/requests?direction=outgoing&inquiry=${detail.thread.id}`),
          openLabel: t("openAction"),
        });
      }}
      onRefused={() => {
        if (!lifetime.active() || !current()) return;
        onClose();
        toast(t("unavailable"), { type: "error" });
      }}
    />
  );
}
