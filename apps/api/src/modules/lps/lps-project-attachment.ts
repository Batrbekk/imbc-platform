import { lpsProjectAttachmentSchema, type LpsProjectAttachment } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import { policyForTransaction } from '../../common/policy.js';
import { ProblemException } from '../../common/problem.js';
import type { Database } from '../../database/database.module.js';
import type { QueueDb } from '../../database/transaction.js';
import type { AuthUser } from '../auth/auth.types.js';
import type { FileReadRule } from '../files/file-access.js';
import type { FilesService } from '../files/files.service.js';
import type { AcceptedUpload } from '../files/upload.js';

/** Generic content GET/HEAD expose only the current version of a live entry, to its authorised internal readers. */
export const lpsAttachmentReadRule: FileReadRule = async ({ tx, auth, file }) => {
  const u = auth.user;
  if (
    file.dataClass !== 'g_lps' ||
    file.purpose !== 'lps_project_attachment' ||
    file.organizationId !== u.organizationId ||
    u.organizationType !== 'imbc' ||
    !['expert', 'administrator', 'director'].includes(u.role) ||
    (await policyForTransaction(tx)).can(u.role, 'lps.read', 'g_lps') !== 'all'
  )
    return { allowed: false };
  const pin = (
    await tx.execute<{ id: string }>(sql`select a.file_version_id id from lps_project_attachment a
    join lps_entry e on e.id=a.entry_id join lps_company c on c.id=e.lps_company_id
    where a.file_object_id=${file.id} and e.deleted_at is null and c.deleted_at is null for share of a,e,c`)
  ).rows[0];
  return pin ? { allowed: true, versions: [pin.id] } : { allowed: false };
};

export async function readLpsAttachment(
  tx: Database,
  entryId: string,
  organizationId: string,
): Promise<LpsProjectAttachment | null> {
  const pin = (
    await tx.execute<LpsProjectAttachment>(sql`select a.file_object_id "fileObjectId",v.id "fileVersionId",
    v.version_number "versionNumber",v.original_name name,v.byte_size::int "byteSize",v.detected_media_type "mediaType"
    from lps_project_attachment a join file_object o on o.id=a.file_object_id join file_version v on v.id=a.file_version_id and v.file_object_id=o.id
    where a.entry_id=${entryId} and o.organization_id=${organizationId} and o.data_class='g_lps' and o.purpose::text='lps_project_attachment'
      and v.storage_verified_at is not null and o.purge_requested_at is null`)
  ).rows[0];
  return pin ? lpsProjectAttachmentSchema.parse(pin) : null;
}
export type RegisterLpsAttachment = (tx: Database, queue: QueueDb, entryId: string) => Promise<LpsProjectAttachment>;

export function registerLpsAttachment(
  files: FilesService,
  actor: AuthUser,
  upload: AcceptedUpload,
  storageKey: string,
  expectedVersionId: string | null,
): RegisterLpsAttachment {
  return async (tx, queue, entryId) => {
    const prior = await readLpsAttachment(tx, entryId, actor.organizationId);
    if ((prior?.fileVersionId ?? null) !== expectedVersionId)
      throw new ProblemException(409, 'lps_attachment_changed', 'Вложение уже изменено. Откройте проект заново.');
    const data = { uploadedBy: actor.id, upload, storageKey };
    const saved = prior
      ? await files.recordVersion(tx, queue, prior.fileObjectId, data)
      : await files.recordNew(tx, queue, {
          ...data,
          organizationId: actor.organizationId,
          purpose: 'lps_project_attachment',
          dataClass: 'g_lps',
        });
    await tx.execute(sql`insert into lps_project_attachment(entry_id,file_object_id,file_version_id)
      values(${entryId},${saved.fileObjectId},${saved.versionId}) on conflict(entry_id) do update set file_version_id=excluded.file_version_id`);
    return lpsProjectAttachmentSchema.parse({
      fileObjectId: saved.fileObjectId,
      fileVersionId: saved.versionId,
      versionNumber: saved.versionNumber,
      name: upload.originalName,
      byteSize: upload.bytes.length,
      mediaType: upload.mediaType,
    });
  };
}
