import { createContext, useCallback, useState } from "react";
import type { DictionaryCode, ProductReference, ProfileFile } from "@imbc/contracts";
export const ProfileEntryActivity = createContext<(id: string, open: boolean) => void>(() => {});
export const ProfileEntryFiles = createContext<{
  files: Record<string, ProfileFile>;
  added: (file: ProfileFile) => void;
} | null>(null);

export type DraftReference = ProductReference & { groupCode?: string | null };
export const ProfileEntryReferences = createContext<ReturnType<typeof useDraftReferences> | null>(null);
export function useDraftReferences() {
  const [items, setItems] = useState<Partial<Record<DictionaryCode, Record<string, DraftReference>>>>({});
  const remember = useCallback(
    (kind: DictionaryCode, reference: DraftReference) =>
      setItems((previous) => ({ ...previous, [kind]: { ...previous[kind], [reference.id]: reference } })),
    [],
  );
  return { items, remember };
}
