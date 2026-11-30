import { catalogDownloadContext, staffWorkPageSchema, staffWorkPageSize } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/i18n/format";
import { api } from "@/lib/api";
import type { Me } from "@/lib/session";

export function StaffOperatorActivity({ profileId, actor, kind }: {
  profileId: string; actor: Me["user"]; kind: "note" | "visit";
}) {
  const t = useTranslations("privateWork.staff");
  const format = useFormat(), id = useId();
  const [open, setOpen] = useState(false), [offset, setOffset] = useState(0);
  const identity = catalogDownloadContext(actor);
  const path = "/v1/profiles/" + encodeURIComponent(profileId) + "/operator-activity";
  const page = useQuery({
    queryKey: ["staff-operator-activity", identity, profileId, kind, offset],
    enabled: open,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => staffWorkPageSchema.parse(await api(path + "?" + new URLSearchParams({
      kind, offset: String(offset),
    }), { signal, headers: { "x-imbc-work-context": identity } })),
  });
  return <section className="rounded-lg border p-4">
    <Button variant="outline" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
      {t(kind)}
    </Button>
    <div id={id} hidden={!open} className="mt-3 space-y-3">
      {open && (page.isError ? <p role="alert">{t("unavailable")}{" "}
        <Button variant="outline" size="sm" onClick={() => void page.refetch()}>{t("retry")}</Button>
      </p> : page.isPending ? <p role="status">{t("loading")}</p> : <>
        {page.data.items.length ? <ul className="space-y-3">
          {page.data.items.map((record) => <li key={record.id} className="rounded border p-3">
            <p className="text-sm text-muted-foreground">
              <span translate="no">{record.authorName ?? "—"} · {record.organizationName}</span> · {format.date(record.date)}
            </p>
            {record.text && <p className="whitespace-pre-wrap wrap-anywhere" translate="no">{record.text}</p>}
            {record.attachments.length > 0 && <ul className="space-y-1">
              {record.attachments.map((f) => <li key={f.id}>
                <a className="underline" translate="no" href={`/api${path}/${record.id}/attachments/${f.id}`}>{f.name}</a>
              </li>)}
            </ul>}
          </li>)}
        </ul> : <p>{t("empty")}</p>}
        {(offset > 0 || page.data.hasMore) && <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={offset === 0}
            onClick={() => setOffset(Math.max(0, offset - staffWorkPageSize))}>{t("previous")}</Button>
          <Button variant="outline" size="sm" disabled={!page.data.hasMore}
            onClick={() => setOffset(offset + staffWorkPageSize)}>{t("next")}</Button>
        </div>}
      </>)}
    </div>
  </section>;
}
