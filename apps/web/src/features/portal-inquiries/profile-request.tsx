// OP-02 / OP-03: «Запросить данные» и «Уточнить данные» открывают шторку `newRequest` поверх каталога или профиля, как
// `profile-request` прототипа (`js/roles/operator.js:1148`), а не уводят на страницу запросов. Раздел предвыбран
// (OPR-26…28: `sectionKind` запроса). После отправки шторка закрывается, тост «Запрос отправлен» ведёт в переписку.
// Права решает сервер (GEN-08): интерфейс только прячет действие у тех, кому `operator_request.send` не дан.
import { catalogDownloadContext, SECTION_KINDS, type SectionKind } from "@imbc/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useLayoutEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { useTranslations } from "use-intl";

import type { Me } from "@/lib/session";
import { toast } from "@/portal/ui/toast-store";

import { InquiryLifetime, transport } from "./client";
import { Compose } from "./compose";
import { canSendProfileRequest, type OpenProfileRequest, ProfileRequestContext } from "./profile-request-context";

export function ProfileRequestProvider({ me, children }: { me: Me | undefined; children: ReactNode }) {
  const [target, setTarget] = useState<{ profileId: string; section: SectionKind | null; key: number } | null>(null);
  const enabled = canSendProfileRequest(me);
  const open = useCallback<OpenProfileRequest>(
    (profileId, section = null) =>
      setTarget((current) => ({
        profileId,
        section: SECTION_KINDS.find((value) => value === section) ?? null,
        key: (current?.key ?? 0) + 1,
      })),
    [],
  );
  return (
    <ProfileRequestContext.Provider value={enabled ? open : null}>
      {children}
      {enabled && me && target ? (
        <ProfileRequestPanel key={target.key} me={me} profileId={target.profileId} section={target.section}
          onClose={() => setTarget(null)} />
      ) : null}
    </ProfileRequestContext.Provider>
  );
}

function ProfileRequestPanel({
  me,
  profileId,
  section,
  onClose,
}: {
  me: Me;
  profileId: string;
  section: SectionKind | null;
  onClose: () => void;
}) {
  const t = useTranslations("portalInquiries");
  const cache = useQueryClient();
  const navigate = useNavigate();
  const identity = catalogDownloadContext(me.user);
  const [lifetime] = useState(() => new InquiryLifetime());
  useLayoutEffect(() => lifetime.enter(), [lifetime]);
  const client = useMemo(
    () => transport(cache, identity, lifetime.signal, lifetime.active),
    [cache, identity, lifetime],
  );
  return (
    <Compose
      kind="manufacturer"
      initialProfile={profileId}
      initialSection={section}
      identity={identity}
      client={client}
      onClose={onClose}
      onSaved={(detail) => {
        onClose();
        void cache.invalidateQueries({ queryKey: ["portal-inboxes"] });
        toast(t("sent"), {
          open: () => void navigate(`/operator/requests?direction=outgoing&inquiry=${detail.thread.id}`),
          openLabel: t("openAction"),
        });
      }}
      onRefused={() => {
        onClose();
        toast(t("unavailable"), { type: "error" });
      }}
    />
  );
}
