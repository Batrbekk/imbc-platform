import type { ComponentType } from "react";
import { createBrowserRouter, Navigate, type DataRouter, type RouteObject } from "react-router";

import type { AppRouteHandle } from "@/components/app/app-shell";
import { AuthLayout, type AuthRouteHandle } from "@/routes/auth/layout";
import { LoginPage } from "@/routes/auth/login";
import { InitialNdaPage } from "@/routes/auth/initial-nda";
import { RegisterPage } from "@/routes/auth/register";
import { ResetPasswordPage } from "@/routes/auth/reset-password";
import { ResponsibilityPage } from "@/routes/auth/responsibility";
import { VerifyPage } from "@/routes/auth/verify";
import { HomePage } from "@/routes/home";
import { NotFoundPage } from "@/routes/not-found";
import { Root, RootFallback } from "@/routes/root";
import { RouteError } from "@/routes/route-error";

/**
 * Ленивый маршрут: свой чанк на страницу (и на оболочку). Флаг перезагрузки здесь не снимается:
 * оболочка и страница грузятся параллельно, и загруженная оболочка при упавшей странице
 * зациклила бы перезагрузки. Флаг снимает Root, когда вся ветка отрисовалась (см. RouteError).
 */
function lazyPage<M>(load: () => Promise<M>, pick: (module: M) => ComponentType) {
  return async () => ({ Component: pick(await load()) });
}

/**
 * Пути сравниваются с учётом регистра: по умолчанию React Router принял бы `/CATALOG` за каталог,
 * а шлюз роли сравнивает путь буквально и пропустил бы его. Теперь такой адрес — «не найдено».
 */
function caseSensitive(route: RouteObject): RouteObject {
  if (route.index) return route;
  return { ...route, caseSensitive: true, children: route.children?.map(caseSensitive) };
}

/** Маршруты приложения. Страницы — дети корня; «*» остаётся последним. */
export const routes: RouteObject[] = [
  {
    element: <Root />,
    // Ленивые страницы: до загрузки чанка первой открытой страницы роутер показывает это.
    HydrateFallback: RootFallback,
    // Внутри Providers: экран ошибки переведён; чанк старше выката — одна перезагрузка.
    ErrorBoundary: RouteError,
    children: [
      { index: true, element: <HomePage /> },
      {
        // Экраны входа: на эти адреса ведут редиректы BFF, поэтому они не меняются (ADR-04).
        element: <AuthLayout />,
        children: [
          { path: "login", handle: { authView: "login" } satisfies AuthRouteHandle, element: <LoginPage /> },
          { path: "register", handle: { authView: "register" } satisfies AuthRouteHandle, element: <RegisterPage /> },
          { path: "auth/verify", handle: { authView: "verify" } satisfies AuthRouteHandle, element: <VerifyPage /> },
          { path: "auth/responsibility", handle: { authView: "responsibility" } satisfies AuthRouteHandle, element: <ResponsibilityPage /> },
          { path: "auth/nda", handle: { authView: "nda" } satisfies AuthRouteHandle, element: <InitialNdaPage /> },
          // P2-04: a direct address of the recovery screen goes into the identity service's recovery, as «Забыли пароль?».
          { path: "reset-password", handle: { authView: "login" } satisfies AuthRouteHandle, element: <ResetPasswordPage /> },
        ],
      },
      {
        // Рабочие страницы за проверкой сеанса; оболочка (сайдбар, панель, подсказки) и каждая
        // страница — отдельные чанки, экраны входа — в основном.
        lazy: lazyPage(
          () => import("@/components/app/app-shell"),
          (m) => m.AppShell,
        ),
        children: [
          {
            path: "technical-requirements",
            handle: { title: "technicalRequirements.title" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/routes/app/technical-requirements"), (m) => m.Component),
          },
          {
            path: "imbc/profiles/:profileId/agar-cdp",
            handle: { title: "agarCdp.title", preserveTransientSession: true } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/routes/app/agar-cdp"), (m) => m.Component),
          },
          {
            path: "imbc/agar-cdp",
            handle: { title: "agarRoster.title" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/features/agar-roster/page"), (m) => m.AgarRosterPage),
          },
          // Owner's decision 30.11.2026 (delta v1.4): the earlier operator pages are gone; their records are in
          // «Работа с компанией» (migration 0107). The old addresses send the operator there and IMBC to its records.
          {
            path: "companies/:profileId/operator-cooperation",
            handle: { title: "operatorCooperation.title" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/features/company-profile/staff-activity-page"), (m) => m.EarlierCooperationPage),
          },
          {
            path: "imbc/profiles/:profileId/operator-cooperation",
            handle: { title: "operatorCooperation.title", preserveTransientSession: true } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/routes/app/operator-cooperation"), (m) => m.Component),
          },
          {
            path: "companies/:profileId/operator-visits",
            handle: { title: "operatorVisits.title" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/features/company-profile/staff-activity-page"), (m) => m.EarlierVisitsPage),
          },
          {
            path: "imbc/profiles/:profileId/operator-visits",
            handle: { title: "operatorVisits.title" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/features/company-profile/staff-activity-page"), (m) => m.EarlierVisitsPage),
          },
          {
            path: "companies/:profileId/operator-notes",
            handle: { title: "operatorNotes.title" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/features/company-profile/staff-activity-page"), (m) => m.EarlierNotesPage),
          },
          {
            path: "companies/:profileId/operator-activity",
            handle: { title: "privateWork.staff.tabs" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/features/company-profile/staff-activity-page"), (m) => m.StaffActivityPage),
          },
          {
            path: "imbc/profiles/:profileId/records",
            handle: { title: "imbcRecords.title", preserveTransientSession: true } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/routes/app/imbc-records"), (m) => m.Component),
          },
          {
            path: "imbc/profiles/:profileId/site-surveys",
            handle: { title: "siteSurvey.title" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/routes/app/site-surveys"), (m) => m.Component),
          },
          {
            path: "imbc/site-survey-requests",
            handle: { title: "siteSurvey.requestsTitle" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/routes/app/site-survey-requests"), (m) => m.Component),
          },
          {path:"reviews/agar-assessment/:profileId/:recordId",handle:{title:"smeAgarField.title"} satisfies AppRouteHandle,
            lazy:lazyPage(()=>import("@/features/sme-tasks/agar-field"),m=>m.AgarFieldPage)},
          {path:"imbc/profiles/:profileId/inspections/new",handle:{title:"smeField.title"} satisfies AppRouteHandle,
            lazy:lazyPage(()=>import("@/features/sme-tasks/survey-field"),m=>m.SurveyFieldPage)},
          {path:"reviews/site-inspection/:profileId/:requestId",handle:{title:"smeField.title"} satisfies AppRouteHandle,
            lazy:lazyPage(()=>import("@/features/sme-tasks/survey-field"),m=>m.SurveyFieldPage)},
          {
            path: "reviews/assignments/:assignmentId",
            handle: { title: "reviewWorkflow.workbenchTitle" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/routes/app/review"), (m) => m.ReviewPage),
          },
          {
            path: "admin/reviews",
            handle: { title: "reviewWorkflow.assignmentTitle" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/routes/app/review-assignments"), (m) => m.ReviewAssignmentsPage),
          },
          { path: "notifications", handle: { title: "portalNotices.title" } satisfies AppRouteHandle, lazy: lazyPage(() => import("@/features/portal-notices/view"), m=>m.NoticesPage) },
          { path: "help", handle: { title: "portalHelp.helpTitle" } satisfies AppRouteHandle, lazy: lazyPage(() => import("@/features/portal-help/reader"), m=>m.HelpPage) },
          { path: "admin/content/help", handle: { title: "portalHelp.centre" } satisfies AppRouteHandle, lazy: lazyPage(() => import("@/features/portal-help/editor"), m=>m.HelpEditor) },
          { path: "news", handle: { title: "portalNews.title" } satisfies AppRouteHandle, lazy: lazyPage(() => import("@/features/portal-news/feed"), m=>m.NewsPage) },
          { path: "admin/forecast", element: <Navigate to="/" replace /> },
          // P1-10 (решение владельца 05.12.2026): импорт прогноза Администратора в «Контенте».
          { path: "admin/content/forecast", handle: { title: "adminContent.forecast" } satisfies AppRouteHandle, lazy: lazyPage(() => import("@/features/forecast/admin-content"), m=>m.AdminContentForecastPage) },
          { path: "admin/content/forecast/:versionId", handle: { title: "forecastAdmin.versionTitle" } satisfies AppRouteHandle, lazy: lazyPage(() => import("@/features/forecast/admin-content"), m=>m.AdminContentForecastVersionPage) },
          { path: "admin/content/news", handle: { title: "portalNews.manager" } satisfies AppRouteHandle, lazy: lazyPage(() => import("@/features/portal-news/editorial"), m=>m.NewsEditorialPage) },
          {
            path: "imbc/forecast/publication",
            handle: { title: "forecastAdmin.title" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/routes/app/admin-forecast-import"), (m) => m.AdminForecastImportPage),
          },
          {
            path: "imbc/forecast/publication/:versionId",
            handle: { title: "forecastAdmin.versionTitle" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/routes/app/admin-forecast-version"), (m) => m.AdminForecastVersionPage),
          },
          { path: "imbc/overview", handle:{ title:"smeTasks.lead.overview" } satisfies AppRouteHandle, lazy:lazyPage(()=>import("@/features/sme-tasks/pages"),m=>m.SmeOverviewPage) },
          { path: "imbc/due-diligence", handle: { title: "smeJournal.dd" } satisfies AppRouteHandle, lazy:lazyPage(()=>import("@/features/portal-diligence/journal"),m=>m.SmeJournalPage) },
          { path: "imbc/due-diligence/tasks", handle: { title: "portalDiligence.queue" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/features/portal-diligence/tasks"), (m) => m.DiligenceTasks) },
          {
            path: "imbc/profiles/:profileId/due-diligence",
            handle: { title: "diligence.title" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/routes/app/diligence"), (m) => m.DiligencePage),
          },
          {
            path: "lps/operator",
            handle: { title: "lpsProjects.title" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/routes/app/lps-operator"), (m) => m.OperatorLpsProjectsPage),
          },
          {
            path: "lps",
            handle: { title: "lps.title", preserveTransientSession: true } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/features/role-projects/page"), (m) => m.RoleProjectsPage),
          },
          {
            path: "lps/companies",
            handle: { title: "lps.companies", preserveTransientSession: true } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/routes/app/lps-companies"), (m) => m.LpsCompaniesPage),
          },
          {
            // Очередь проверки SME (REV-01, REV-04).
            path: "reviews",
            handle: { title: "reviews.title" } satisfies AppRouteHandle,
            lazy: lazyPage(
              () => import("@/routes/app/reviews"),
              (m) => m.ReviewsPage,
            ),
          },
          {
            path: "catalog/subscriptions",
            handle: { title: "exportSubscriptions.title", preserveTransientSession: true } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/routes/app/export-subscriptions"), (m) => m.ExportSubscriptionsPage),
          },
          {
            path: "catalog/subscriptions/files/:fileId",
            handle: { title: "exportSubscriptions.fileTitle" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/routes/app/export-subscriptions"), (m) => m.ExportSubscriptionFilePage),
          },
          {
            path: "catalog",
            handle: { title: "portal.catalogue.title", preserveTransientSession: true } satisfies AppRouteHandle,
            lazy: lazyPage(
              () => import("@/routes/app/catalog"),
              (m) => m.CatalogPage,
            ),
          },
          {
            // Страница компании из каталога (OPR-06, OPR-09); заголовок вкладки — название компании.
            path: "companies/:profileId",
            handle: { title: "company.title" } satisfies AppRouteHandle,
            lazy: lazyPage(
              () => import("@/routes/app/company"),
              (m) => m.CompanyPage,
            ),
          },
          {
            path: "dashboard",
            handle: { title: "dashboard.title" } satisfies AppRouteHandle,
            lazy: lazyPage(
              () => import("@/routes/app/dashboard"),
              (m) => m.DashboardPage,
            ),
          },
          {
            path: "admin/audit",
            handle: { title: "audit.title" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/features/director-audit/page"), (m) => m.PortalAuditPage),
          },
          {
            path: "admin/audit/snapshots",
            handle: { title: "audit.snapshots" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/routes/app/audit"), (m) => m.ActivitySnapshotsPage),
          },
          {
            path: "lps/audit",
            handle: { title: "audit.lpsTitle" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/routes/app/audit"), (m) => m.LpsAuditPage),
          },
          {
            path: "admin/migration-invitations",
            handle: { title: "migrationInvitations.title" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/routes/app/admin-migration-invitations"), (m) => m.Component),
          },
          {
            path: "admin/nda",
            handle: { title: "ndaAdmin.title", preserveTransientSession: true } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/routes/app/admin-nda"), (m) => m.Component),
          },
          {
            path: "imbc/nda",
            handle: { title: "ndaAdmin.title", preserveTransientSession: true } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/routes/app/admin-nda"), (m) => m.DirectorComponent),
          },
          {
            path: "imbc/forecast/standards/:productId?",
            handle: { title: "technicalRequirementsAdmin.title" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/routes/app/admin-technical-requirements"), (m) => m.Component),
          },
          {path:"admin/system",handle:{title:"adminSystem.system"} satisfies AppRouteHandle,lazy:lazyPage(()=>import("@/features/admin-portal/system"),m=>m.AdminSystem)},
          {path:"admin/catalog",handle:{title:"adminRegistry.title"} satisfies AppRouteHandle,lazy:lazyPage(()=>import("@/features/admin-portal/registry"),m=>m.AdminRegistry)},
          {path:"admin/catalog/localization",handle:{title:"lpsProjects.title"} satisfies AppRouteHandle,lazy:lazyPage(()=>import("@/features/admin-portal/registry"),m=>m.AdminRegistry)},
          {path:"admin/overview",handle:{title:"adminPortal.overview"} satisfies AppRouteHandle,lazy:lazyPage(()=>import("@/features/admin-portal/overview"),m=>m.AdminOverview)},
          {
            // Организации и аккаунты для администратора (ADM-02, ADM-06).
            path: "admin/accounts",
            handle: { title: "adminAccounts.title" } satisfies AppRouteHandle,
            lazy: lazyPage(
              () => import("@/routes/app/admin-accounts"),
              (m) => m.AdminAccountsPage,
            ),
          },
          {
            // Справочники и образец оргструктуры: администратор правит, директор читает (ADM-08, GEN-04).
            path: "references",
            handle: { title: "references.title" } satisfies AppRouteHandle,
            lazy: lazyPage(
              () => import("@/routes/app/references"),
              (m) => m.ReferencesPage,
            ),
          },
          {path:"operator/requests",handle:{title:"operatorRequests.titleImbc",preserveTransientSession:true}satisfies AppRouteHandle,lazy:lazyPage(()=>import("@/routes/app/operator-requests"),m=>m.OperatorImbcRequestsPage)},
          {path:"operator/requests/manufacturer",handle:{title:"operatorRequests.titleManufacturer",preserveTransientSession:true}satisfies AppRouteHandle,lazy:lazyPage(()=>import("@/routes/app/operator-requests"),m=>m.OperatorManufacturerRequestsPage)},
          {path:"imbc/requests/inbox",handle:{title:"portalInquiries.title",preserveTransientSession:true}satisfies AppRouteHandle,lazy:lazyPage(()=>import("@/routes/app/operator-requests"),m=>m.StaffImbcRequestsPage)},
          {path:"manufacturer/preview",handle:{title:"manufacturerPortal.previewCard"}satisfies AppRouteHandle,lazy:lazyPage(()=>import("@/features/manufacturer-portal/preview"),m=>m.ManufacturerPreviewPage)},
          {path:"manufacturer/overview",handle:{title:"manufacturerPortal.overview"}satisfies AppRouteHandle,lazy:lazyPage(()=>import("@/features/manufacturer-portal/page"),m=>m.ManufacturerOverviewPage)},
          {path:"manufacturer/development",handle:{title:"manufacturerPortal.development.title"}satisfies AppRouteHandle,lazy:lazyPage(()=>import("@/features/manufacturer-portal/page"),m=>m.ManufacturerDevelopmentPage)},
          {path:"manufacturer/requests/inbox",handle:{title:"portalInquiries.title",preserveTransientSession:true}satisfies AppRouteHandle,lazy:lazyPage(()=>import("@/routes/app/operator-requests"),m=>m.ManufacturerRequestsPage)},
          {path:"imbc/requests/reconciliation",handle:{title:"operatorRequests.reconciliation"}satisfies AppRouteHandle,lazy:lazyPage(()=>import("@/routes/app/operator-requests"),m=>m.RequestReconciliationPage)},
          {path:"imbc/requests",handle:{title:"operatorRequests.titleImbc",preserveTransientSession:true}satisfies AppRouteHandle,lazy:lazyPage(()=>import("@/routes/app/operator-requests"),m=>m.StaffImbcRequestsPage)},
          {path:"imbc/requests/operator",handle:{title:"operatorRequests.titleManufacturer",preserveTransientSession:true}satisfies AppRouteHandle,lazy:lazyPage(()=>import("@/routes/app/operator-requests"),m=>m.StaffManufacturerRequestsPage)},
          {
            path: "manufacturer/forecast",
            handle: { title: "manufacturerForecast.title" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/routes/app/manufacturer-forecast"), (m) => m.ManufacturerForecastPage),
          },
          {
            path: "imbc/forecast",
            handle: { title: "manufacturerForecast.title" } satisfies AppRouteHandle,
            lazy: lazyPage(() => import("@/features/forecast/expert-workspace"), (m) => m.StaffForecastWorkspace),
          },
          {path:"manufacturer/requests",handle:{title:"operatorRequests.titleManufacturer",preserveTransientSession:true}satisfies AppRouteHandle,lazy:lazyPage(()=>import("@/routes/app/operator-requests"),m=>m.ManufacturerRequestsPage)},
          {
            path: "account",
            handle: { title: "account.title" } satisfies AppRouteHandle,
            lazy: lazyPage(
              () => import("@/routes/app/account"),
              (m) => m.AccountPage,
            ),
          },
          {
            path: "profile",
            handle: { title: "nav.profile" } satisfies AppRouteHandle,
            lazy: lazyPage(
              () => import("@/routes/app/profile"),
              (m) => m.ProfilePage,
            ),
          },
          {
            path: "profile/:section",
            handle: { title: "nav.profile" } satisfies AppRouteHandle,
            lazy: lazyPage(
              () => import("@/routes/app/profile-section"),
              (m) => m.ProfileSectionPage,
            ),
          },
        ],
      },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
].map(caseSensitive);

export function createAppRouter(): DataRouter {
  return createBrowserRouter(routes);
}
