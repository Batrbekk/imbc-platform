import { can, isStaffForecastReader, isTechnicalRequirementsStaffRole } from "@imbc/contracts";
import {
  BookOpenIcon,
  BuildingIcon,
  ClipboardListIcon,
  FileSpreadsheetIcon,
  HistoryIcon,
  LayoutDashboardIcon,
  LogOutIcon,
  MailIcon,
  SearchIcon,
  TrendingUpIcon,
  UserRoundIcon,
  UsersIcon,
} from "lucide-react";
import { useEffect } from "react";
import { Link, Outlet, useLocation, useMatches, useNavigate } from "react-router";
import { useTranslations } from "use-intl";

import { LocaleSwitcher } from "@/components/app/locale-switcher";
import { Logo } from "@/components/app/logo";
import { PageTitle } from "@/components/app/page-title";
import { SessionStatus } from "@/components/auth/session-status";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Separator } from "@/components/ui/separator";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { ApiError } from "@/lib/api";
import { signInDestination } from "@/lib/auth-navigation";
import { useLogout, useMe } from "@/lib/session";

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

  const next = me.data ? signInDestination(me.data, here) : null;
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
  // Дашборд — первым: это стартовая страница оператора, наблюдателя и директора (OPR-31).
  // Очередь проверки — перед каталогом: у SME она первая, это его стартовая страница.
  // Аккаунты — перед «Моим аккаунтом»: у администратора это первый пункт и стартовая страница; справочники —
  // сразу после них (у директора — после каталога).
  // Адрес не `/accounts`: `/account` подсвечивался бы и на нём (startsWith).
  // `active` — начала адресов, на которых пункт подсвечен; по умолчанию — его href.
  const items: { href: string; label: string; icon: typeof SearchIcon; show: boolean; active?: string[] }[] = [
    { href: "/dashboard", label: t("nav.dashboard"), icon: LayoutDashboardIcon, show: !!can(role, "dashboard.read") },
    { href: "/reviews", label: t("nav.reviews"), icon: ClipboardListIcon, show: !!can(role, "review.take") },
    { href: "/imbc/site-survey-requests", label: t("nav.siteSurveyRequests"), icon: ClipboardListIcon, show: role === "expert" && !!can(role, "imbc_records.read") },
    {
      href: "/catalog",
      label: t("nav.catalog"),
      icon: SearchIcon,
      show: !!can(role, "catalog.search"),
      // Страница компании открывается из каталога.
      active: ["/catalog", "/companies"],
    },
    { href: "/catalog/subscriptions", label: t("exportSubscriptions.title"), icon: FileSpreadsheetIcon,
      show: role === "operator" && me.data.user.organizationType === "operator" && !!can(role, "subscriptions.manage", "d_operator") },
    { href: "/profile", label: t("nav.profile"), icon: BuildingIcon, show: !!can(role, "profile.edit") },
    { href: role === "operator" ? "/lps/operator" : "/lps", label: t("nav.lps"), icon: BuildingIcon, show: role !== "administrator" && !!can(role, "lps.read") },
    {
      href: "/admin/accounts",
      label: t("nav.adminAccounts"),
      icon: UsersIcon,
      show: !!can(role, "accounts.manage"),
    },
    { href: "/admin/migration-invitations", label: t("migrationInvitations.title"), icon: MailIcon,
      show: me.data.user.organizationType === "imbc" && !!can(role, "migration.invite", "e_administration") },
    { href: "/admin/reviews", label: t("nav.reviewAssignments"), icon: ClipboardListIcon, show: !!can(role, "review.assign") },
    { href: "/admin/forecast", label: t("forecastAdmin.title"), icon: TrendingUpIcon, show: role === "administrator" && me.data.user.organizationType === "imbc" && !!can(role, "forecast.manage", "f_forecast") },
    { href: "/admin/nda", label: t("ndaAdmin.title"), icon: ClipboardListIcon, show: role === "administrator" && me.data.user.organizationType === "imbc" && !!can(role, "forecast.manage", "f_forecast") },
    { href: "/imbc/nda", label: t("ndaAdmin.title"), icon: ClipboardListIcon, show: role === "director" && me.data.user.organizationType === "imbc" && !!can(role, "forecast.read", "f_forecast") },
    { href: "/admin/technical-requirements", label: t("technicalRequirementsAdmin.title"), icon: BookOpenIcon, show: role === "administrator" && me.data.user.organizationType === "imbc" && !!can(role, "forecast.manage", "f_forecast") },
    { href: "/lps", label: t("nav.lps"), icon: BuildingIcon, show: role === "administrator" && !!can(role, "lps.read") },
    { href: "/admin/audit", label: t("audit.title"), icon: HistoryIcon, show: me.data.user.organizationType === "imbc" && !!can(role, "audit.read", "e_administration") },
    { href: "/lps/audit", label: t("audit.lpsTitle"), icon: HistoryIcon, show: me.data.user.organizationType === "imbc" && role === "expert" && !!can(role, "lps.read", "g_lps") },
    { href: "/references", label: t("nav.references"), icon: BookOpenIcon, show: !!can(role, "reference.read") },
    {href:"/operator/requests",label:t("nav.operatorRequests"),icon:ClipboardListIcon,show:!!can(role,"imbc_request.read","d_operator")},
    {href:"/imbc/requests",label:t("nav.operatorRequests"),icon:ClipboardListIcon,show:!!can(role,"imbc_request.read","c_imbc")},
    { href: "/manufacturer/forecast", label: t("manufacturerForecast.title"), icon: TrendingUpIcon, show: role === "manufacturer" && me.data.user.organizationType === "manufacturer" && !!can(role, "forecast.read", "f_forecast") },
    { href: "/imbc/forecast", label: t("manufacturerForecast.title"), icon: TrendingUpIcon, show: isStaffForecastReader(role) && me.data.user.organizationType === "imbc" && !!can(role, "forecast.read", "f_forecast") },
    {href:"/manufacturer/requests",label:t("nav.manufacturerRequests"),icon:ClipboardListIcon,show:!!can(role,"operator_request.read","b_manufacturer")},
    { href: "/technical-requirements", label: t("technicalRequirements.title"), icon: BookOpenIcon,
      show: !!can(role, "forecast.read", "f_forecast") &&
        (role === "manufacturer" || (me.data.user.organizationType === "imbc" && isTechnicalRequirementsStaffRole(role))) },
    { href: "/account", label: t("nav.account"), icon: UserRoundIcon, show: true },
  ].filter((i) => i.show);

  return (
    <SidebarProvider>
      <Sidebar collapsible="icon" mobileTitle={t("nav.sheetTitle")} mobileDescription={t("nav.sheetDescription")}>
        <SidebarHeader>
          <div className="flex items-center gap-2 px-1 py-1.5 font-semibold">
            {/* Сайдбар тёмно-синий — логотипу подложка не нужна; квадратного знака нет,
                поэтому в свёрнутом виде логотип скрыт (NFR-15). Название — в sr-only рядом,
                поэтому логотип декоративный: диктор не читает имя дважды. */}
            <Logo decorative className="h-7 group-data-[collapsible=icon]:hidden" />
            <span className="sr-only">{t("common.appName")}</span>
          </div>
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarMenu>
              {items.map((i) => (
                <SidebarMenuItem key={i.href}>
                  <SidebarMenuButton
                    render={<Link to={i.href} />}
                    isActive={(i.href !== "/lps" || !pathname.startsWith("/lps/audit")) && (i.href !== "/catalog" || !pathname.startsWith("/catalog/subscriptions")) && (i.active ?? [i.href]).some((prefix) => pathname.startsWith(prefix))}
                    tooltip={i.label}
                  >
                    <i.icon />
                    <span>{i.label}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter>
          {logout.isError && (
            <Alert variant="destructive">
              <AlertDescription>{t("auth.logoutError")}</AlertDescription>
            </Alert>
          )}
          <SidebarMenu>
            <SidebarMenuItem>
              {/* Видимый текст — адрес; имя кнопки называет действие и содержит этот адрес (WCAG 2.5.3). */}
              <SidebarMenuButton
                onClick={() => logout.mutate()}
                disabled={logout.isPending}
                tooltip={t("common.signOut")}
                aria-label={t("nav.signOutAs", { email: me.data.user.email })}
              >
                <LogOutIcon />
                <span className="truncate">{me.data.user.email}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
      </Sidebar>
      {/* min-w-0: flex-элемент с min-width: auto растянула бы широкая таблица каталога, и страница стала бы
          шире окна; так таблица прокручивается в своём контейнере. */}
      <SidebarInset className="min-w-0">
        <header className="flex h-14 items-center gap-2 border-b px-4">
          <SidebarTrigger aria-label={t("nav.toggleSidebar")} />
          {/* base-nova задаёт вертикальному разделителю data-vertical:self-stretch: с явной высотой
              stretch не растягивает, и линия встаёт к верху шапки, а не по центру. Высота и выравнивание —
              как в блоке sidebar-07 base-nova. */}
          <Separator orientation="vertical" className="mr-2 data-vertical:h-4 data-vertical:self-auto" />
          <div className="flex-1" />
          <LocaleSwitcher />
        </header>
        <div className="flex-1 p-4 md:p-6">
          <Outlet />
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
