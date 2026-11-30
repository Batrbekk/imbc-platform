import { createContext } from "react";

/** A page may submit only saved section versions. Pending uploads also participate in the barrier. */
export const ProfileChangesContext = createContext<(pending: boolean) => void>(() => {});

export const ProfileReturnedContext = createContext(false);

export const ProfileReviewLockContext = createContext(false);

/**
 * Режим правки опубликованного профиля (MAN-45) — общий для всех разделов, как в прототипе
 * (`js/roles/manufacturer.js`, `beginEdit`): «Редактировать профиль» в боковой панели включает правку,
 * и она остаётся включённой при переходе между разделами и после «Сохранить черновик».
 * `null` — раздел показан вне рабочей области профиля: решение о правке остаётся у раздела.
 */
export type ProfileEditMode = {
  editing: boolean;
  setEditing: (editing: boolean) => void;
  /** «Редактировать профиль» доступно сейчас (опубликован, не на проверке, компьютер). */
  canBegin?: boolean;
};
export const ProfileEditModeContext = createContext<ProfileEditMode | null>(null);
