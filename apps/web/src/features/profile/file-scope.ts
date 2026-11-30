// Просмотр файлов раздела анкеты без привязки к «своему» профилю производителя. По умолчанию — сеанс производителя
// (`useOwnProfileScope`); сотрудник IMBC, читающий анкету в проверке (REV-05), задаёт свой сеанс провайдером
// `StaffFileScope`. Права на файл решает сервер (`/api/v1/files/…`, GEN-08): интерфейс только прячет и сверяет сеанс,
// чтобы ответ, пришедший после выхода или смены учётной записи, не попал на экран.
import type { QueryClient } from "@tanstack/react-query";
import { createContext, useContext } from "react";
import type { Me } from "@/lib/session";
import { isOwnProfileScopeCurrent, useOwnProfileScope } from "./scope";

export type FileScope = {
  allowed: boolean;
  identity: string;
  current: (client: QueryClient) => boolean;
  /** Читает сотрудник IMBC, а не владелец профиля: учётные данные входа производителя и действия правки не показываются. */
  staff: boolean;
};

export const FileScopeContext = createContext<FileScope | null>(null);

export const staffReader = (me: Me | undefined) =>
  !!me && me.user.role === "expert" && me.user.organizationType === "imbc" && me.gates.mfa && me.gates.responsibility;

/** Сеанс просмотра файлов: заданный провайдером (проверка анкеты) или сеанс владельца профиля. */
export function useFileScope(): FileScope {
  const provided = useContext(FileScopeContext);
  const own = useOwnProfileScope();
  return (
    provided ?? {
      allowed: own.allowed,
      identity: own.identity,
      current: (client) => isOwnProfileScopeCurrent(client, own.identity),
      staff: false,
    }
  );
}
