import { createContext } from "react";

/** A page may submit only saved section versions. Pending uploads also participate in the barrier. */
export const ProfileChangesContext = createContext<(pending: boolean) => void>(() => {});

export const ProfileReturnedContext = createContext(false);

export const ProfileReviewLockContext = createContext(false);
