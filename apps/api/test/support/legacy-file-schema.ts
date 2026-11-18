import {
  bigint,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import {
  LEGACY_FILE_SCAN_STATES,
  LEGACY_FILE_REJECTION_REASONS,
} from "@imbc/contracts";

/** Historical0011 fixture only. It is never part of current schema exports or application services. */
const legacyScan = pgEnum("scan_state", LEGACY_FILE_SCAN_STATES);
const legacyReason = pgEnum(
  "file_rejection_reason",
  LEGACY_FILE_REJECTION_REASONS,
);
export const legacyFileVersion = pgTable("file_version", {
  id: uuid("id").defaultRandom().primaryKey(),
  fileObjectId: uuid("file_object_id").notNull(),
  versionNumber: integer("version_number").notNull(),
  originalName: text("original_name").notNull(),
  byteSize: bigint("byte_size", { mode: "number" }).notNull(),
  declaredMediaType: text("declared_media_type").notNull(),
  detectedMediaType: text("detected_media_type"),
  checksum: text("checksum").notNull(),
  uploadedAt: timestamp("uploaded_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  uploadedBy: uuid("uploaded_by"),
  scanState: legacyScan("scan_state").default("pending").notNull(),
  scannedAt: timestamp("scanned_at", { withTimezone: true }),
  rejectionReason: legacyReason("rejection_reason"),
  storageKey: text("storage_key").notNull(),
});
