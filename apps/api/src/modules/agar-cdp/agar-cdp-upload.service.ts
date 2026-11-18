import {
  profileUploadSchema,
  profileUploadStateSchema,
  type ProfileUpload,
  type ProfileUploadState,
} from '@imbc/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { isUuid } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { parseResponse } from '../../common/response.js';
import { PG_POOL, type Database } from '../../database/database.module.js';
import type { AuthUser } from '../auth/auth.types.js';
import { FilesService } from '../files/files.service.js';
import type { AcceptedUpload } from '../files/upload.js';
import { agarCdpReportReadRule } from './agar-cdp-files.js';
import { runAgarAction, agarNotFound } from './agar-cdp-scope.js';

export const AGAR_UPLOAD_ROUTE = '/v1/profiles/:profileId/agar-cdp/files';
export const AGAR_UPLOAD_STATE_ROUTE = AGAR_UPLOAD_ROUTE + '/:fileId/state';
type Candidate = {
  fileId: string;
  versionId: string;
  versionNumber: number;
  originalName: string;
  byteSize: number;
  mediaType: string;
  contentAvailable: boolean;
  uploadedAt: string;
  uploadedBy: string | null;
};
const candidate = async (tx: Database, id: string) =>
  (
    await tx.execute<Candidate>(sql`select file_object_id as "fileId",id as "versionId",version_number as "versionNumber",
 original_name as "originalName",byte_size::int as "byteSize",coalesce(detected_media_type,declared_media_type) as "mediaType",
 storage_verified_at is not null as "contentAvailable",to_char(uploaded_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "uploadedAt",
 uploaded_by as "uploadedBy" from file_version where file_object_id=${id} order by version_number desc limit 1 for share`)
  ).rows[0];
const preview = async (tx: Database, actor: AuthUser, organizationId: string, row: Candidate) => {
  const { uploadedBy: _, ...upload } = row;
  const decision = await agarCdpReportReadRule({ tx, auth: { user: actor, sessionId: '', mfaPassed: true, responsibilityAccepted: true },
    file: { id: row.fileId, organizationId, purpose: 'agar_cdp_report', dataClass: 'c_imbc' } });
  return { upload: { ...upload, canDownload: row.contentAvailable && decision.allowed &&
    (decision.versions === 'latest' || decision.versions.includes(row.versionId)) } };
};

/** Fresh candidate object per upload. Metadata is same-profile/uploader-only and never grants unbound bytes. */
@Injectable()
export class AgarCdpUploadService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly files: FilesService,
    private readonly audit: AuditService,
  ) {}
  async authorize(actor: AuthUser, p: string, ip: string | null): Promise<void> {
    await runAgarAction(
      this.pool,
      this.audit,
      actor,
      { profileId: p, edit: true, route: AGAR_UPLOAD_ROUTE, ip },
      async () => {},
    );
  }
  async upload(actor: AuthUser, p: string, upload: AcceptedUpload, ip: string | null): Promise<ProfileUpload> {
    // Guard precedes multipart; repeat fresh authorization before private storage and inside registration.
    await this.authorize(actor, p, ip);
    return this.files.withStagedObject(upload, (storageKey) =>
      runAgarAction(
        this.pool,
        this.audit,
        actor,
        { profileId: p, edit: true, route: AGAR_UPLOAD_ROUTE, ip },
        async (tx, scope, queueDb) => {
          const saved = await this.files.recordNew(tx, queueDb, {
            organizationId: scope.organizationId,
            purpose: 'agar_cdp_report',
            dataClass: 'c_imbc',
            uploadedBy: actor.id,
            upload,
            storageKey,
          });
          const row = await candidate(tx, saved.fileObjectId);
          if (
            !row ||
            row.versionId !== saved.versionId ||
            row.versionNumber !== 1 ||
            row.uploadedBy !== actor.id ||
            !row.contentAvailable
          )
            throw new Error('AGAR upload registration mismatch');
          await this.audit.record(
            {
              userId: actor.id,
              organizationId: scope.organizationId,
              action: 'agar_cdp.file_uploaded',
              objectType: 'file_object',
              objectId: saved.fileObjectId,
              diff: { profileId: scope.profileId, purpose: 'agar_cdp_report', versionId: saved.versionId },
              ip,
            },
            tx,
          );
          return parseResponse(profileUploadSchema, await preview(tx, actor, scope.organizationId, row), 'загрузка отчёта AGAR/CDP');
        },
      ),
    );
  }
  async metadata(actor: AuthUser, p: string, id: string, ip: string | null): Promise<ProfileUploadState> {
    return runAgarAction(
      this.pool,
      this.audit,
      actor,
      { profileId: p, edit: true, route: AGAR_UPLOAD_STATE_ROUTE, ip },
      async (tx, scope) => {
        if (!isUuid(id)) throw agarNotFound();
        const object = (
          await tx.execute(sql`select id from file_object where id=${id} and organization_id=${scope.organizationId}
    and purpose='agar_cdp_report' and data_class='c_imbc' and purge_requested_at is null for share`)
        ).rows[0];
        if (!object) throw agarNotFound();
        const row = await candidate(tx, id);
        if (!row || row.uploadedBy !== actor.id) throw agarNotFound();
        return parseResponse(profileUploadStateSchema, await preview(tx, actor, scope.organizationId, row), 'состояние отчёта AGAR/CDP');
      },
    );
  }
}
