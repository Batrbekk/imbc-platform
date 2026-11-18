import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { lpsApi } from "./api";
import { useLpsAuthority } from "./authority";
import { LpsDialog, LpsError } from "./feedback";
export function LpsDeleteDialog({ retry, kind, id, name, onClose, onDeleted, onPendingChange }: { retry: () => void; kind: "company" | "entry"; id: string; name: string; onClose: () => void; onDeleted: () => void; onPendingChange: (value: boolean) => void }) {
  const t = useTranslations("lps"), client = useQueryClient(), authority = useLpsAuthority();
  const remove = useMutation({ mutationFn: () => authority.write(() => kind === "company" ? lpsApi.deleteCompany(id) : lpsApi.deleteEntry(id)), onSuccess: () => { void client.invalidateQueries({ queryKey: ["lps"] }); onDeleted(); } });
  useEffect(() => { onPendingChange(remove.isPending); }, [remove.isPending, onPendingChange]);
  return <LpsDialog title={t(kind === "company" ? "deleteCompany" : "deleteEntry")} description={t(kind === "company" ? "deleteCompanyDescription" : "deleteEntryDescription")} dirty={false} pending={authority.visible && remove.isPending} onClose={onClose}>
    {!authority.visible ? <LpsError error={authority.error} retry={retry} /> : <><p className="font-medium wrap-anywhere">{name}</p>{remove.isError && <LpsError error={remove.error} />}<Button type="button" variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>{t(remove.isPending ? "deleting" : "delete")}</Button></>}
  </LpsDialog>;
}
