import { AdminPortalOverviewController } from './modules/admin/portal-overview.controller.js';
import { AdminCompanySyncController, AdminCompanySyncService } from './modules/admin/company-sync.controller.js';
import { PortalNoticesController } from './modules/portal-notices/portal-notices.controller.js';
import { PortalHelpModule } from './modules/portal-help/portal-help.module.js';
import { PortalNewsModule } from './modules/portal-news/portal-news.module.js';
import { OwnImbcRequestsController, OwnManufacturerRequestsController, SendManufacturerRequestController, StaffImbcRequestsController, StaffOperatorRequestsController, ManufacturerRequestsController, RequestReconciliationController } from './modules/operator-requests/operator-requests.controller.js';
import { PortalInquiriesController } from './modules/operator-requests/thread-controller.js';
import { PortalInquiriesService } from './modules/operator-requests/thread-service.js';
import { InquiryContextGuard } from './modules/operator-requests/thread-access.js';
import { PrivateWorkController, PrivateWorkContext, StaffOperatorActivityController } from './modules/operator-private-work/controller.js';
import { PrivateWorkService } from './modules/operator-private-work/service.js';
import { PortalInquiryFilesController } from './modules/operator-requests/portal-inquiry-files.controller.js';
import { PortalInquiryFilesService } from './modules/operator-requests/portal-inquiry-files.service.js';
import { OperatorRequestsService } from './modules/operator-requests/operator-requests.service.js';
import { MigrationInvitesModule } from './modules/migration-invites/migration-invites.module.js';
import { OperatorCooperationController, OperatorCooperationReviewsController } from './modules/operator-cooperation/operator-cooperation.controller.js';
import { OperatorCooperationService } from './modules/operator-cooperation/operator-cooperation.service.js';
import { CooperationSchemaService } from './modules/operator-cooperation/cooperation-schema.service.js';
import {DirectorAuditController} from './modules/audit/director-audit.controller.js';
import {DirectorAuditService} from './modules/audit/director-audit.service.js';
import {ActivityAuditController,LpsAuditController} from './modules/audit/activity-audit.controller.js';
import {ActivityAuditService} from './modules/audit/activity-audit.service.js';
import {ProfileFreshnessController} from './modules/freshness/profile-freshness.controller.js';
import {ProfileFreshnessService} from './modules/freshness/profile-freshness.service.js';
import { OperatorVisitsController, OperatorVisitReviewsController } from './modules/operator-visits/operator-visits.controller.js';
import { OperatorVisitsService } from './modules/operator-visits/operator-visits.service.js';
import { VisitUploadController, VisitUploadGuard } from './modules/operator-visits/visit-upload.controller.js';
import { VisitUploadService } from './modules/operator-visits/visit-upload.service.js';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import { AuditModule } from './common/audit.service.js';
import { PolicyModule } from './common/policy.js';
import { httpLoggerOptions } from './common/logging.js';
import { ProblemDetailsFilter } from './common/problem.js';
import { ConfigModule } from './config/config.module.js';
import { ENV, type Env } from './config/env.js';
import { DatabaseModule } from './database/database.module.js';
import { InfraModule } from './infra/infra.module.js';
import { MailService } from './mail/mail.service.js';
import { AccountLifecycleService } from './modules/admin/account-lifecycle.service.js';
import { AccountsController } from './modules/admin/accounts.controller.js';
import { AccountsService } from './modules/admin/accounts.service.js';
import { InvitationsService } from './modules/admin/invitations.service.js';
import { OrganizationsController } from './modules/admin/organizations.controller.js';
import { OrganizationsService } from './modules/admin/organizations.service.js';
import { AdataScheduler } from './modules/adata/adata.scheduler.js';
import { EOndirisReadScheduler } from './modules/e-ondiris/read-scheduler.js';
import { AuthController } from './modules/auth/auth.controller.js';
import { SessionGuard } from './modules/auth/guards.js';
import { IdentityProvisioningService } from './modules/auth/identity-provisioning.service.js';
import { KeycloakAdminService } from './modules/auth/keycloak-admin.service.js';
import { OidcService } from './modules/auth/oidc.service.js';
import { SessionService } from './modules/auth/session.service.js';
import { AuthRateLimitService } from './modules/auth/rate-limit.service.js';
import { CatalogController } from './modules/catalog/catalog.controller.js';
import {
  CatalogDeliveryController,
  CatalogPullAdminController,
  CatalogPullController,
} from './modules/catalog/catalog-delivery.controller.js';
import { CatalogDeliveryService } from './modules/catalog/catalog-delivery.service.js';
import { CatalogPullService } from './modules/catalog/catalog-pull.service.js';
import { InitialImportModule } from './modules/initial-import/initial-import.module.js';
import { CatalogService } from './modules/catalog/catalog.service.js';
import { ExportSubscriptionDownloadsController } from './modules/catalog/export-subscription-download.controller.js';
import { ExportSubscriptionDownloadService } from './modules/catalog/export-subscription-download.service.js';
import { PortalExportWorkspaceController } from './modules/catalog/portal-export-workspace.controller.js';
import { PortalExportWorkspaceService } from './modules/catalog/portal-export-workspace.service.js';
import { ExportSubscriptionsController } from './modules/catalog/export-subscriptions.controller.js';
import { ExportSubscriptionsService } from './modules/catalog/export-subscriptions.service.js';
import { DictionariesController } from './modules/dictionaries/dictionaries.controller.js';
import { DictionariesService } from './modules/dictionaries/dictionaries.service.js';
import { LpsAttachmentController } from './modules/lps/lps-attachment.controller.js';
import { FilesController } from './modules/files/files.controller.js';
import { FilesService } from './modules/files/files.service.js';
import { OrgChartSampleController } from './modules/files/org-chart-sample.controller.js';
import { OrgChartSampleService } from './modules/files/org-chart-sample.service.js';
import { UPLOAD_SLOTS, UploadSlots } from './modules/files/upload-slots.js';
import { HealthController } from './modules/health/health.controller.js';
import { ProfilesController } from './modules/profiles/profiles.controller.js';
import { ProfilesService } from './modules/profiles/profiles.service.js';
import { ProfileSectionsController } from './modules/profiles/profile-sections.controller.js';
import { ProfileSectionsService } from './modules/profiles/profile-sections.service.js';
import { ProfileSubmitController } from './modules/profiles/profile-submit.controller.js';
import { ProfileSubmitService } from './modules/profiles/profile-submit.service.js';
import { ProfileUnlockController } from './modules/profiles/profile-unlock.controller.js';
import { ProfileUnlockService } from './modules/profiles/profile-unlock.service.js';
import { ManufacturerPortalController, ManufacturerPortalService } from './modules/profiles/manufacturer-portal.service.js';
import { ProfileSubmissionStateController } from './modules/profiles/profile-submission-state.controller.js';
import { ProfileSubmissionStateService } from './modules/profiles/profile-submission-state.service.js';
import { ProfileReviewDetailsController } from './modules/profiles/profile-review-details.controller.js';
import { ProfileReviewDetailsService } from './modules/profiles/profile-review-details.service.js';
import { ProfileReviewService } from './modules/profiles/profile-review.service.js';
import { MainInformationHandler } from './modules/profiles/main-information.handler.js';
import { ContactsHandler } from './modules/profiles/contacts.handler.js';
import { PersonnelHandler } from './modules/profiles/personnel.handler.js';
import { DocumentsHandler } from './modules/profiles/documents.handler.js';
import { CertificatesHandler } from './modules/profiles/certificates.handler.js';
import { ProductsHandler } from './modules/profiles/products.handler.js';
import { ProductionHandler } from './modules/profiles/production.handler.js';
import { ProfileUploadController, ProfileUploadGuard } from './modules/profiles/profile-upload.controller.js';
import { ProfileUploadService } from './modules/profiles/profile-upload.service.js';
import { defineSectionHandler, PROFILE_SECTION_HANDLERS } from './modules/profiles/section-handler.js';
import { EOndirisModule } from './modules/e-ondiris/e-ondiris.module.js';
import { LpsModule } from './modules/lps/lps.module.js';
import { LpsOperatorController } from './modules/lps/lps-operator.controller.js';
import { LpsOperatorService } from './modules/lps/lps-operator.service.js';
import { DiligenceModule } from './modules/due-diligence/diligence.module.js';
import {
  DiligenceUploadController,
  DiligenceUploadGuard,
} from './modules/due-diligence/diligence-upload.controller.js';
import { DiligenceUploadService } from './modules/due-diligence/diligence-upload.service.js';
import { ExpertTechnicalRequirementsController, TechnicalRequirementsUploadGuard } from './modules/technical-requirements/technical-requirements.controller.js';
import { TechnicalRequirementsService } from './modules/technical-requirements/technical-requirements.service.js';
import { ManufacturerTechnicalRequirementsController } from './modules/technical-requirements/technical-requirements-manufacturer.controller.js';
import { ManufacturerTechnicalRequirementsService } from './modules/technical-requirements/technical-requirements-manufacturer.service.js';
import { StaffTechnicalRequirementsController } from './modules/technical-requirements/technical-requirements-staff.controller.js';
import { TechnicalRequirementsViewerController } from './modules/technical-requirements/technical-requirements-viewer.controller.js';
import { TechnicalRequirementsViewerService } from './modules/technical-requirements/technical-requirements-viewer.service.js';
import { DiligenceRunController } from './modules/due-diligence/diligence-run.controller.js';
import { DiligenceRunService } from './modules/due-diligence/diligence-run.service.js';
import { ManufacturerOnboardingService } from './modules/registration/onboarding.service.js';
import { RegistrationController } from './modules/registration/registration.controller.js';
import { PortalNdaController } from './modules/registration/portal-nda.controller.js';
import { CurrentNdaController } from './modules/registration/current-nda.controller.js';
import { CurrentNdaService } from './modules/registration/current-nda.service.js';
import { NdaDirectorController, NdaPublicationController } from './modules/registration/nda-publication.controller.js';
import { NdaPublicationService } from './modules/registration/nda-publication.service.js';
import { ManufacturerForecastController, StaffForecastController } from './modules/forecast/forecast-read.controller.js';
import { ManufacturerForecastService } from './modules/forecast/forecast-read.service.js';
import { ForecastAdministrationModule } from './modules/forecast/forecast-administration.module.js';
import { ExpertForecastIntakeController, ForecastIntakeController } from './modules/forecast/forecast-intake.controller.js';
import {ExpertForecastEditionsController,PortalForecastAdminController,PortalForecastDocumentsController,ForecastPdfUploadGuard} from './modules/forecast/portal-forecast.controller.js';
import {PortalForecastService} from './modules/forecast/portal-forecast.service.js';
import { ForecastIntakeService } from './modules/forecast/forecast-intake.service.js';
import { SmeTasksController, SmeTaskAssignmentsController } from './modules/sme-tasks/sme-tasks.controller.js';
import { SmeTasksService } from './modules/sme-tasks/sme-tasks.service.js';
import { ReviewsController } from './modules/reviews/reviews.controller.js';
import { ReviewsService } from './modules/reviews/reviews.service.js';
import {
  ReviewActionsController,
  ReviewAssignmentMetadataController,
} from './modules/reviews/review-actions.controller.js';
import { ReviewAssignmentService } from './modules/reviews/review-assignment.service.js';
import { ReviewWorkbenchService } from './modules/reviews/review-workbench.service.js';
import {
  SiteSurveyController,
  OwnSiteSurveyRequestsController,
  SiteSurveyRequestsController,
} from './modules/site-survey/site-survey.controller.js';
import { ImbcAssessmentController } from './modules/site-survey/survey-assessment.controller.js';
import { SiteSurveyService } from './modules/site-survey/site-survey.service.js';
import { SiteSurveyRequestsService } from './modules/site-survey/site-survey-requests.service.js';
import { SiteSurveyPublicationService } from './modules/site-survey/site-survey-publication.service.js';
import { SITE_SURVEY_PUBLICATION } from './modules/site-survey/survey-operation.js';
import {
  SiteSurveyUploadController,
  SiteSurveyUploadGuard,
} from './modules/site-survey/site-survey-upload.controller.js';
import { SiteSurveyUploadService } from './modules/site-survey/site-survey-upload.service.js';
import {
  ImbcNotesController,
  ImbcEngagementController,
  ImbcProductContextController,
  ImbcRecordsOptionsController,
} from './modules/imbc-records/imbc-records.controller.js';
import { ImbcRecordsService } from './modules/imbc-records/imbc-records.service.js';
import { ProfileTierController, ProfileTierService } from './modules/profiles/profile-tier.service.js';
import { FilePublicationReconciliationService } from './modules/site-survey/file-publication-reconciliation.service.js';
import { AgarCdpController } from './modules/agar-cdp/agar-cdp.controller.js';
import { AgarRequestsController } from './modules/agar-cdp/agar-requests.controller.js';
import { AgarRequestsService } from './modules/agar-cdp/agar-requests.service.js';
import { AgarRosterController } from './modules/agar-cdp/agar-roster.controller.js';
import { AgarRosterService } from './modules/agar-cdp/agar-roster.service.js';
import { AgarCdpOwnStatusesController } from './modules/agar-cdp/agar-cdp-own.controller.js';
import { AgarCdpUploadController, AgarCdpUploadGuard } from './modules/agar-cdp/agar-cdp-upload.controller.js';
import { AgarCdpService, AGAR_CDP_PROJECTION } from './modules/agar-cdp/agar-cdp.service.js';
import { AgarCdpUploadService } from './modules/agar-cdp/agar-cdp-upload.service.js';
import { AgarCdpPublicationService } from './modules/agar-cdp/agar-cdp-publication.service.js';
import { OperatorNotesController } from './modules/operator-notes/operator-notes.controller.js';
import { OperatorNotesService } from './modules/operator-notes/operator-notes.service.js';

@Module({
  imports: [
    InitialImportModule,
    PortalHelpModule,
    PortalNewsModule,
    ConfigModule,
    LoggerModule.forRootAsync({
      inject: [ENV],
      useFactory: (env: Env) => ({ pinoHttp: httpLoggerOptions(env) }),
    }),
    DatabaseModule,
    PolicyModule,
    InfraModule,
    AuditModule,
    EOndirisModule,
    LpsModule,
    MigrationInvitesModule,
    DiligenceModule,
    ForecastAdministrationModule,
  ],
  controllers: [
    PortalNoticesController,
    AdminPortalOverviewController,
    AdminCompanySyncController,
    PrivateWorkController, StaffOperatorActivityController,
    OperatorCooperationController, OperatorCooperationReviewsController,
    ProfileFreshnessController,
    ActivityAuditController,LpsAuditController,DirectorAuditController,
    LpsOperatorController,
    HealthController,
    AuthController,
    RegistrationController,
    CurrentNdaController,
    PortalNdaController,
    NdaPublicationController,
    NdaDirectorController,
    ManufacturerForecastController,
    StaffForecastController,
    ExpertForecastIntakeController,
    // P1-10 (решение владельца 05.12.2026): Администратор IMBC импортирует и публикует прогноз по своим маршрутам
    // `/v1/admin/forecast/*` (forecast.manage), SME — по `/v1/imbc/forecast/*` (forecast.publish).
    ForecastIntakeController,
    ExpertForecastEditionsController, PortalForecastAdminController, PortalForecastDocumentsController,
    CatalogController,
    CatalogDeliveryController,
    PortalExportWorkspaceController,
    ExportSubscriptionsController,
    ExportSubscriptionDownloadsController,
    CatalogPullAdminController,
    CatalogPullController,
    PortalInquiriesController,
    PortalInquiryFilesController,
    OwnImbcRequestsController,
    OwnManufacturerRequestsController,
    SendManufacturerRequestController,
    StaffImbcRequestsController,
    StaffOperatorRequestsController,
    ManufacturerRequestsController,
    RequestReconciliationController,
    ProfilesController,
    ProfileSectionsController,
    ProfileSubmitController,
    ProfileUnlockController,
    ProfileSubmissionStateController,
    ManufacturerPortalController,
    ProfileReviewDetailsController,
    ProfileUploadController,
    SmeTasksController, SmeTaskAssignmentsController,
    ReviewsController,
    ReviewActionsController,
    ReviewAssignmentMetadataController,
    AccountsController,
    OrganizationsController,
    DictionariesController,
    FilesController,
    LpsAttachmentController,
    OrgChartSampleController,
    DiligenceUploadController,
    ExpertTechnicalRequirementsController,
    ManufacturerTechnicalRequirementsController,
    TechnicalRequirementsViewerController,
    StaffTechnicalRequirementsController,
    DiligenceRunController,
    SiteSurveyController,
    ImbcAssessmentController,
    OwnSiteSurveyRequestsController,
    SiteSurveyRequestsController,
    SiteSurveyUploadController,
    ImbcNotesController,
    ProfileTierController,
    ImbcEngagementController,
    ImbcProductContextController,
    ImbcRecordsOptionsController,
    AgarCdpController,
    AgarRequestsController,
    AgarRosterController,
    AgarCdpOwnStatusesController,
    AgarCdpUploadController,
    OperatorNotesController,
    OperatorVisitsController,
    OperatorVisitReviewsController,
    VisitUploadController,
  ],
  providers: [
    AdminCompanySyncService,
    PrivateWorkService, PrivateWorkContext,
    OperatorCooperationService,
    CooperationSchemaService,
    ProfileFreshnessService,
    ActivityAuditService,DirectorAuditService,
    LpsOperatorService,
    OidcService,
    SessionService,
    AuthRateLimitService,
    KeycloakAdminService,
    ProfilesService,
    ProfileSectionsService,
    ProfileSubmitService,
    ProfileUnlockService,
    ProfileSubmissionStateService,
    ManufacturerPortalService,
    ProfileReviewDetailsService,
    ProfileReviewService,
    ProfileUploadService,
    ProfileUploadGuard,
    DiligenceUploadGuard,
    DiligenceUploadService,
    TechnicalRequirementsService,
    ManufacturerTechnicalRequirementsService,
    TechnicalRequirementsViewerService,
    PortalForecastService,ForecastPdfUploadGuard,
    TechnicalRequirementsUploadGuard,
    DiligenceRunService,
    SiteSurveyService,
    SiteSurveyRequestsService,
    SiteSurveyPublicationService,
    FilePublicationReconciliationService,
    { provide: SITE_SURVEY_PUBLICATION, useExisting: SiteSurveyPublicationService },
    SiteSurveyUploadService,
    SiteSurveyUploadGuard,
    ImbcRecordsService,
    ProfileTierService,
    AgarCdpService,
    AgarRequestsService,
    AgarRosterService,
    AgarCdpUploadService,
    AgarCdpUploadGuard,
    AgarCdpPublicationService,
    { provide: AGAR_CDP_PROJECTION, useExisting: AgarCdpPublicationService },
    OperatorNotesService,
    OperatorVisitsService,
    VisitUploadService,
    VisitUploadGuard,
    MainInformationHandler,
    ContactsHandler,
    PersonnelHandler,
    DocumentsHandler,
    CertificatesHandler,
    ProductsHandler,
    ProductionHandler,
    {
      provide: PROFILE_SECTION_HANDLERS,
      inject: [
        MainInformationHandler,
        ContactsHandler,
        PersonnelHandler,
        DocumentsHandler,
        CertificatesHandler,
        ProductsHandler,
        ProductionHandler,
      ],
      useFactory: (
        main: MainInformationHandler,
        contacts: ContactsHandler,
        personnel: PersonnelHandler,
        documents: DocumentsHandler,
        certificates: CertificatesHandler,
        products: ProductsHandler,
        production: ProductionHandler,
      ) => [
        defineSectionHandler(main),
        defineSectionHandler(contacts),
        defineSectionHandler(personnel),
        defineSectionHandler(documents),
        defineSectionHandler(certificates),
        defineSectionHandler(products),
        defineSectionHandler(production),
      ],
    },
    CatalogService,
    CatalogDeliveryService,
    PortalExportWorkspaceService,
    ExportSubscriptionsService,
    ExportSubscriptionDownloadService,
    CatalogPullService,
    InquiryContextGuard,
    PortalInquiriesService,
    PortalInquiryFilesService,
    OperatorRequestsService,
    SmeTasksService,
    ReviewsService,
    ReviewAssignmentService,
    ReviewWorkbenchService,
    AccountsService,
    OrganizationsService,
    InvitationsService,
    AccountLifecycleService,
    DictionariesService,
    FilesService,
    OrgChartSampleService,
    {
      provide: UPLOAD_SLOTS,
      inject: [ENV],
      useFactory: (env: Env) =>
        new UploadSlots({ process: env.UPLOAD_CONCURRENCY, account: env.UPLOAD_CONCURRENCY_PER_ACCOUNT }),
    },
    MailService,
    AdataScheduler,
    EOndirisReadScheduler,
    IdentityProvisioningService,
    ManufacturerOnboardingService,
    CurrentNdaService,
    NdaPublicationService,
    ManufacturerForecastService,
    ForecastIntakeService,
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_FILTER, useClass: ProblemDetailsFilter },
  ],
})
export class AppModule {}
