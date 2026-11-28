import { Outlet, useLocation } from "react-router";

import { AuthFrame, type AuthView } from "@/portal/auth/auth-frame";

/** Экран по адресу: на эти пути ведут редиректы BFF (ADR-04). */
const VIEWS: Record<string, AuthView> = {
  "/login": "login",
  "/register": "register",
  "/auth/verify": "verify",
  "/auth/responsibility": "responsibility",
  "/auth/nda": "nda",
};

/**
 * Общая рамка экранов входа по утверждённому дизайну: все они принадлежат IMBC, интерфейс IdP не показывается.
 * Правой панели реестра в дизайне нет; тексты `authLayout.*` остаются в словарях до уборки.
 */
export function AuthLayout() {
  const { pathname } = useLocation();
  return (
    <AuthFrame view={VIEWS[pathname] ?? "login"}>
      <Outlet />
    </AuthFrame>
  );
}
