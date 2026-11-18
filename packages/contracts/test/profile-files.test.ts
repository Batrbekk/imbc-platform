import { describe, expect, it } from 'vitest';
import * as currentFiles from '../src/files.js';
import { profileFileSchema, unavailableProfileFile } from '../src/profile-files.js';
import { profileUploadSchema } from '../src/profile-upload.js';
import { MAX_FILE_BYTES } from '../src/enums.js';

const fileId = '00000000-0000-4000-8000-000000000001';
const versionId = '00000000-0000-4000-8000-000000000002';
const candidate = {
  fileId,
  versionId,
  versionNumber: 1,
  originalName: 'Өндіріс.pdf',
  byteSize: MAX_FILE_BYTES,
  mediaType: 'application/pdf',
  uploadedAt: '2026-11-16T10:00:00.123456Z',
  contentAvailable: true,
  canDownload: false,
};

describe('current private-file capabilities', () => {
  it('separates completed unbound upload, unavailable exact history and uncaptured evidence', () => {
    expect(profileUploadSchema.parse({ upload: candidate }).upload).toEqual(candidate);
    expect(profileFileSchema.parse({ ...candidate, contentAvailable: false })).toMatchObject({
      fileId,
      versionId,
      versionNumber: 1,
      originalName: 'Өндіріс.pdf',
      contentAvailable: false,
      canDownload: false,
    });
    expect(profileFileSchema.parse(unavailableProfileFile(fileId))).toEqual({
      fileId,
      versionId: null,
      versionNumber: null,
      originalName: null,
      byteSize: null,
      mediaType: null,
      uploadedAt: null,
      contentAvailable: false,
      canDownload: false,
    });
    expect(profileFileSchema.parse({ ...candidate, canDownload: true }).canDownload).toBe(true);
  });
  it.each([
    { versionId: null },
    { versionNumber: null },
    { versionId: null, versionNumber: null },
    { contentAvailable: false, canDownload: true },
    { scanState: 'passed' },
    { rejectionReason: null },
    { contentAvailable: undefined },
    { storageVerifiedAt: '2026-11-16T10:00:00Z' },
  ])('rejects fabricated permissions, incomplete pins or internal/legacy fields: %j', (changed) => {
    expect(profileFileSchema.safeParse({ ...candidate, ...changed }).success).toBe(false);
  });
  it('has no current scan constants and distinguishes exact-byte missing/corruption from transient storage', () => {
    expect(currentFiles).not.toHaveProperty('FILE_SCAN_STATES');
    expect(currentFiles).not.toHaveProperty('FILE_REJECTION_REASONS');
    expect(currentFiles.FILE_PROBLEM_CODES).toEqual(
      expect.arrayContaining(['file_content_unavailable', 'file_content_corrupt', 'storage_unavailable']),
    );
    expect(currentFiles.FILE_PROBLEM_CODES).not.toContain('file_pending_scan');
    expect(currentFiles.FILE_PROBLEM_CODES).not.toContain('file_rejected');
  });
  it('accepts the maximum file on both completed-upload paths, rejects one byte more and zero bytes', () => {
    const { fileId: objectId, originalName, byteSize, mediaType, uploadedAt, contentAvailable } = candidate;
    const sample = {
      fileId: objectId,
      originalName,
      byteSize,
      mediaType,
      uploadedAt,
      contentAvailable,
    };
    expect(currentFiles.orgChartSampleUploadSchema.parse({ upload: sample }).upload.byteSize).toBe(MAX_FILE_BYTES);
    for (const invalidSize of [0, MAX_FILE_BYTES + 1]) {
      expect(
        profileUploadSchema.safeParse({
          upload: { ...candidate, byteSize: invalidSize },
        }).success,
      ).toBe(false);
      expect(
        currentFiles.orgChartSampleUploadSchema.safeParse({
          upload: { ...sample, byteSize: invalidSize },
        }).success,
      ).toBe(false);
    }
  });
});
