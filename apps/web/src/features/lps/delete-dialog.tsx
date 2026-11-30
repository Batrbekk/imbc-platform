import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useTranslations } from "use-intl";
import { Panel } from "@/portal/ui/panel";
import { Button } from "@/portal/ui/button";
import { lpsApi } from "./api";
import { useLpsAuthority } from "./authority";
import { LpsError } from "./feedback";
/** `sme-project-delete` прототипа: тревожная панель с названием компании над заголовком. */
export function LpsDeleteDialog({ retry, kind, id, name, onClose, onDeleted, onPendingChange }: { retry: () => void; kind: "company" | "entry"; id: string; name: string; onClose: () => void; onDeleted: () => void; onPendingChange: (value: boolean) => void }) {
  const t = useTranslations("lps"), f = useTranslations("lpsProjects.form"), client = useQueryClient(), authority = useLpsAuthority();
  const remove = useMutation({ mutationFn: () => authority.write(() => kind === "company" ? lpsApi.deleteCompany(id) : lpsApi.deleteEntry(id)), onSuccess: () => { void client.invalidateQueries({ queryKey: ["lps"] }); onDeleted(); } });
  useEffect(() => { onPendingChange(remove.isPending); }, [remove.isPending, onPendingChange]);
  return <Panel open alert icon="trash" kind="project-delete" eyebrow={authority.visible ? name : undefined} title={f(kind === "company" ? "deleteCompanyTitle" : "deleteTitle")} onClose={onClose}
    dirty={authority.visible && remove.isPending}
    footer={<><Button label={f("cancel")} data-fa="close-panel" disabled={remove.isPending} />
      {authority.visible ? <Button danger label={t(remove.isPending ? "deleting" : "delete")} disabled={remove.isPending} onClick={() => remove.mutate()} /> : null}</>}>
    {!authority.visible ? <LpsError error={authority.error} retry={retry} /> : <>
      <p>{kind === "company" ? t("deleteCompanyDescription") : f("deleteWarning")}</p>
      {remove.isError && <LpsError error={remove.error} />}
    </>}
  </Panel>;
}
