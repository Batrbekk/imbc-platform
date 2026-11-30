import { catalogDownloadContext } from "@imbc/contracts";
import type { ReactNode } from "react";
import { meKey, useMe, type Me } from "@/lib/session";
import { FileScopeContext, staffReader, type FileScope } from "./file-scope";

/** Специалист IMBC читает анкету производителя в проверке (REV-05). */
export function StaffFileScope({ children }: { children: ReactNode }) {
  const me = useMe();
  const allowed = staffReader(me.data);
  const identity = allowed && me.data ? catalogDownloadContext(me.data.user) : "";
  const value: FileScope = {
    allowed,
    identity,
    staff: true,
    current: (client) => {
      const fresh = client.getQueryData<Me>(meKey);
      return client.getQueryState(meKey)?.status === "success" && staffReader(fresh) && catalogDownloadContext(fresh!.user) === identity;
    },
  };
  return <FileScopeContext.Provider value={value}>{children}</FileScopeContext.Provider>;
}
