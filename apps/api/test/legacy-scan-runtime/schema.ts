import { bigint, integer, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
const legacyScan = pgEnum('file_scan_state',['pending','passed','rejected']);
const legacyReason = pgEnum('file_rejection_reason',['malware','encrypted','scan_limits','unverifiable']);
export const fileVersion = pgTable('file_version',{
 id:uuid('id').primaryKey(),fileObjectId:uuid('file_object_id').notNull(),versionNumber:integer('version_number').notNull(),
 originalName:text('original_name').notNull(),byteSize:bigint('byte_size',{mode:'number'}).notNull(),declaredMediaType:text('declared_media_type').notNull(),
 detectedMediaType:text('detected_media_type'),checksum:text('checksum').notNull(),uploadedAt:timestamp('uploaded_at',{withTimezone:true}).notNull(),
 uploadedBy:uuid('uploaded_by'),scanState:legacyScan('scan_state').notNull(),scannedAt:timestamp('scanned_at',{withTimezone:true}),
 rejectionReason:legacyReason('rejection_reason'),storageKey:text('storage_key').notNull()
});
