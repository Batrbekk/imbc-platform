import { createContext, useCallback, useState } from "react";

/** Local request activity only. File metadata and draft bindings remain in their existing owners. */
export const ProfileUploadActivity = createContext<(id: string, active: boolean) => void>(() => {});

/**
 * MAN-40: an uploaded file joins the section only when the section is saved. Attachment lists report
 * whether they hold such not-yet-saved uploads, so leaving the section can say that files will be lost.
 */
export const ProfileUnsavedUploads = createContext<(id: string, unsaved: boolean) => void>(() => {});

/** A set of reporter ids that are currently "on", with a stable reporter callback. */
export function useReportedIds() {
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set());
  const report = useCallback(
    (id: string, on: boolean) =>
      setIds((previous) => {
        if (previous.has(id) === on) return previous;
        const next = new Set(previous);
        if (on) next.add(id);
        else next.delete(id);
        return next;
      }),
    [],
  );
  return [ids, report] as const;
}
