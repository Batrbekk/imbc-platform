import { Outlet, useMatches } from "react-router";

import { AuthFrame, type AuthView } from "@/portal/auth/auth-frame";

/** `handle` маршрута входа: экран рамки (`body[data-auth]`, `data-auth-view`). Без него рамка рисует «login». */
export type AuthRouteHandle = { authView?: AuthView };

/**
 * Общая рамка экранов входа по утверждённому дизайну: все они принадлежат IMBC, интерфейс IdP не показывается.
 * Экран берётся из `handle.authView` совпавшего маршрута, а не из адреса: новый путь без `handle` не становится
 * чужим экраном молча. Правой панели реестра в дизайне нет; тексты `authLayout.*` остаются в словарях до уборки.
 */
export function AuthLayout() {
  const view = useMatches()
    .map((match) => (match.handle as AuthRouteHandle | undefined)?.authView)
    .findLast(Boolean);
  return (
    <AuthFrame view={view ?? "login"}>
      <Outlet />
    </AuthFrame>
  );
}
