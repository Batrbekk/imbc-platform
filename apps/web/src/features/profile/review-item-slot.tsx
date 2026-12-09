import type { ProfileFile } from "@imbc/contracts";
import { createContext, useCallback, useContext } from "react";

type Register = (keys: string[], node: HTMLDivElement) => () => void;
// Only a review provides destinations; ordinary profile views keep their original markup.
// eslint-disable-next-line react-refresh/only-export-components -- shared by the section editor and its file rows
export const ReviewItemSlots = createContext<Register | null>(null);

export function ReviewItemSlot({ documentId, certificateId, file }: {
  documentId?: string; certificateId?: string; file?: ProfileFile | null;
}) {
  const register = useContext(ReviewItemSlots);
  const fileKey = file?.versionId ? `file:${file.fileId}:${file.versionId}` : undefined;
  const ref = useCallback((node: HTMLDivElement | null) => {
    if (!node || !register) return;
    const keys = [documentId && "document:" + documentId, certificateId && "certificate:" + certificateId, fileKey];
    return register(keys.filter((key): key is string => !!key), node);
  }, [register, documentId, certificateId, fileKey]);
  return register && (documentId || certificateId || fileKey)
    ? <div ref={ref} className="min-w-0 basis-full empty:hidden" data-review-item-slot="" /> : null;
}
