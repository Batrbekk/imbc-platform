import { certificateEditorChoicesSchema, documentEditorChoicesSchema } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useOwnProfileScope } from "./scope";
import { api } from "@/lib/api";

export type RequirementsKind = "certificates" | "documents";
export function useCurrentRequirements(kind: RequirementsKind, enabled: boolean) {
  const scope = useOwnProfileScope("editor-requirements", kind);
  return useQuery({
    queryKey: scope.queryKey,
    enabled: enabled && scope.allowed,
    queryFn: async () => {
      const body = await api<unknown>(`/v1/profiles/own/sections/${kind}/choices${kind === "certificates" ? "?productChoices=1" : ""}`);
      return kind === "certificates"
        ? certificateEditorChoicesSchema.parse(body)
        : { ...documentEditorChoicesSchema.parse(body), productLinks: undefined, productChoices: undefined };
    },
  });
}
