import { profileUploadSchema, type ProfileUpload } from "@imbc/contracts";
import { Inject, Injectable } from "@nestjs/common";
import { sql } from "drizzle-orm";
import type pg from "pg";
import { AuditService } from "../../common/audit.service.js";
import { parseResponse } from "../../common/response.js";
import { PG_POOL } from "../../database/database.module.js";
import type { AuthUser } from "../auth/auth.types.js";
import { FilesService } from "../files/files.service.js";
import type { AcceptedUpload } from "../files/upload.js";
import { runVisitAction } from "./visit-scope.js";
export const VISIT_UPLOAD_ROUTE =
  "/v1/profiles/:profileId/operator-visits/files";
@Injectable()
export class VisitUploadService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly files: FilesService,
    private readonly audit: AuditService,
  ) {}
  async authorize(actor: AuthUser, p: string, ip: string | null) {
    await runVisitAction(
      this.pool,
      this.audit,
      actor,
      p,
      "operator",
      VISIT_UPLOAD_ROUTE,
      ip,
      async () => {},
    );
  }
  async upload(
    actor: AuthUser,
    p: string,
    upload: AcceptedUpload,
    ip: string | null,
  ): Promise<ProfileUpload> {
    await this.authorize(actor, p, ip);
    return this.files.withStagedObject(upload, (storageKey) =>
      runVisitAction(
        this.pool,
        this.audit,
        actor,
        p,
        "operator",
        VISIT_UPLOAD_ROUTE,
        ip,
        async (tx, queueDb, s) => {
          const saved = await this.files.recordNew(tx, queueDb, {
            organizationId: s.operatorOrganizationId!,
            purpose: "operator_visit_file",
            dataClass: "d_operator",
            uploadedBy: actor.id,
            upload,
            storageKey,
          });
          const version = (
            await tx.execute<{
              fileId: string;
              versionId: string;
              versionNumber: number;
              originalName: string;
              byteSize: number;
              mediaType: string;
              uploadedAt: string;
              contentAvailable: boolean;
            }>(sql`select file_object_id as "fileId",id as "versionId",version_number as "versionNumber",original_name as "originalName",byte_size::int as "byteSize",
    coalesce(detected_media_type,declared_media_type) as "mediaType",to_char(uploaded_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "uploadedAt",storage_verified_at is not null as "contentAvailable"
    from file_version where id=${saved.versionId} and file_object_id=${saved.fileObjectId} and version_number=1 and uploaded_by=${actor.id}`)
          ).rows[0];
          if (!version) throw new Error("Visit upload registration mismatch");
          await this.audit.record(
            {
              userId: actor.id,
              organizationId: s.operatorOrganizationId,
              action: "operator_visit.file_uploaded",
              objectType: "file_object",
              objectId: saved.fileObjectId,
              diff: {
                profileId: s.profileId,
                purpose: "operator_visit_file",
                versionId: saved.versionId,
              },
              ip,
            },
            tx,
          );
          return parseResponse(
            profileUploadSchema,
            { upload: { ...version, canDownload: false } },
            "файл визита",
          );
        },
      ),
    );
  }
}
