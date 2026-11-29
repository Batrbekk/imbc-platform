import { createContext, useContext } from "react";
import type { WorkKind, WorkList, WorkRow } from "@imbc/contracts";
import type { WorkClient } from "./private-work-client";
export type WorkSelection = { kind: WorkKind; row?: WorkRow; remove?: boolean };
export const WorkContext = createContext<{
  data?: WorkList;
  error: boolean;
  refresh: () => void;
  editable: boolean;
  open: (s: WorkSelection) => void;
  client: WorkClient;
} | null>(null);
export const usePrivateWork = () => useContext(WorkContext);
