import { createContext } from "react";

/** Local request activity only. File metadata and draft bindings remain in their existing owners. */
export const ProfileUploadActivity = createContext<(id: string, active: boolean) => void>(() => {});
