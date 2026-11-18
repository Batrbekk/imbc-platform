import { Module } from '@nestjs/common';
import { KeycloakAdminService } from '../auth/keycloak-admin.service.js';
import { IdentityProvisioningService } from '../auth/identity-provisioning.service.js';
import { MailService } from '../../mail/mail.service.js';
import { MigrationInvitesController } from './migration-invites.controller.js';
import { MigrationInvitesService } from './migration-invites.service.js';
@Module({controllers:[MigrationInvitesController],providers:[MigrationInvitesService,IdentityProvisioningService,KeycloakAdminService,MailService],exports:[MigrationInvitesService]})
export class MigrationInvitesModule {}
