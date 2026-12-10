import {useSmeNavCount} from "@/features/sme-tasks/nav-count";
import { useEffect } from "react";
import { Outlet, useLocation, useMatches, useNavigate } from "react-router";
import { useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { SessionStatus } from "@/components/auth/session-status";
import { ApiError } from "@/lib/api";
import { signInDestination } from "@/lib/auth-navigation";
import { useLogout, useMe } from "@/lib/session";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { portalNav } from "@/portal/shell/portal-nav";
import { useInquiryNavCount } from "@/features/portal-inquiries/nav-badge";
import { PortalShell } from "@/portal/shell/portal-shell";

/** `handle` рабочего маршрута: ключ заголовка вкладки, пока страница ещё не показана. */
export interface AppRouteHandle {
  title?: string;
  /** Only pages that hide private content and block all writes can retain their dirty state during a transient session probe failure. */
  preserveTransientSession?: boolean;
}

/**
 * Оболочка рабочих страниц. Пункты меню берутся из той же PolicyMatrix, что проверяет сервер:
 * интерфейс не показывает недоступное, но решает всегда сервер (GEN-08, GEN-10).
 */
export function AppShell() {
  const t = useTranslations();
  const { pathname, search, hash } = useLocation();
  const here = pathname + search + hash;
  const navigate = useNavigate();
  const me = useMe();
  const logout = useLogout();
  const mobile = useSmallScreen();

  const next = me.data ? signInDestination(me.data, here) : null;
  const params = new URLSearchParams(search);
  const onMailbox = params.get("archive") !== "1" && (pathname === "/operator/requests" || pathname === "/operator/requests/manufacturer" ||
    pathname === "/manufacturer/requests/inbox" || pathname === "/manufacturer/requests" && params.get("inbox") === "1");
  const smeCount=useSmeNavCount(me.data,!me.isError && next===here);
  const inquiryCount = useInquiryNavCount(me.data,onMailbox,!me.isError && next === here);
  useEffect(() => {
    if (me.error instanceof ApiError) {
      if (me.error.status === 401) {
        const back = encodeURIComponent(here);
        void navigate(`/login?error=session_expired&returnTo=${back}`, { replace: true });
      }
    } else if (!me.isError && next && next !== here) {
      void navigate(next, { replace: true });
    }
  }, [here, me.error, me.isError, navigate, next]);

  // Пока страница не показана (проверка сеанса, переход по шлюзу), во вкладке уже её заголовок
  // из handle маршрута. Когда страница на экране, заголовок ставит она: оболочка свой не рендерит.
  const handle = useMatches().at(-1)?.handle as AppRouteHandle | undefined;
  const gateTitle = <PageTitle title={handle?.title ? t(handle.title) : undefined} />;
  const transientSession = me.isError && (!(me.error instanceof ApiError) || me.error.status >= 500);
  const retainOutlet = transientSession && handle?.preserveTransientSession === true && !!me.data &&
    next === here;

  if (me.isError && !retainOutlet && !(me.error instanceof ApiError && me.error.status === 401)) {
    return (
      <div className="flex min-h-svh items-center justify-center">
        {gateTitle}
        <SessionStatus error retry={() => void me.refetch()} />
      </div>
    );
  }
  if (
    (me.isError && !retainOutlet) ||
    !me.data ||
    next !== here
  ) {
    return (
      <div className="flex min-h-svh items-center justify-center">
        {gateTitle}
        <SessionStatus />
      </div>
    );
  }

  const role = me.data.user.role;
  // Меню роли — по прототипу (js/rbac.js) и той же PolicyMatrix, что проверяет сервер (GEN-08, GEN-10).
  const items = portalNav(role, {
    profilePublished: !me.isError && (me.data.manufacturerExtendedAccess ?? me.data.manufacturerProfilePublished) === true,
    organizationType: me.data.user.organizationType,
    mobile,
  });

  return (
    <PortalShell me={me.data} logout={logout} items={items} counts={{requests:inquiryCount,tasks:smeCount}}>
      <Outlet />
    </PortalShell>
  );
}
