import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { buffer } from 'node:stream/consumers';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NextFunction, Request, Response } from 'express';
import type pg from 'pg';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../src/common/audit.service.js';
import { ProblemDetailsFilter, ProblemException } from '../src/common/problem.js';
import type { Env } from '../src/config/env.js';
import type { Database } from '../src/database/database.module.js';
import { UPLOAD_SLOTS, UploadSlots } from '../src/modules/files/upload-slots.js';
import { PortalInquiryFilesController } from '../src/modules/operator-requests/portal-inquiry-files.controller.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { PortalInquiryFilesService } from '../src/modules/operator-requests/portal-inquiry-files.service.js';
import { MemoryObjectStorage } from './support/memory-storage.js';

const doubles = vi.hoisted(() => ({
  transaction: vi.fn(),
  register: vi.fn(),
  get: vi.fn(),
  discard: vi.fn(),
  audit: vi.fn(),
  rolledBack: new WeakSet<object>(),
}));
vi.mock('../src/modules/operator-requests/thread-access.js', async (original) => ({
  ...(await original<typeof import('../src/modules/operator-requests/thread-access.js')>()),
  inquiryTransaction: doubles.transaction,
}));
vi.mock('../src/modules/operator-requests/thread-store.js', () => ({
  inquiryStore: { registerAttachment: doubles.register, getAttachment: doubles.get, discardAttachment: doubles.discard },
}));
vi.mock('../src/database/transaction.js', async (original) => ({
  ...(await original<typeof import('../src/database/transaction.js')>()),
  transactionWasRolledBack: (e: object) => doubles.rolledBack.has(e),
}));

const fixture = (name: string) => readFileSync(new URL('./fixtures/files/' + name, import.meta.url));
const upload = (name: string, bytes: Buffer) =>
  ({
    fieldname: 'file',
    originalname: name,
    mimetype: 'application/octet-stream',
    size: bytes.length,
    buffer: bytes,
  }) as Express.Multer.File;
const actor: AuthUser = {
  id: randomUUID(),
  email: 'actor@inquiries.local',
  fullName: null,
  role: 'operator',
  organizationId: randomUUID(),
  organizationType: 'operator',
  locale: 'en',
};
const pdf = fixture('sample.pdf');
const thread = randomUUID(),
  fileId = randomUUID(),
  storageKey = randomUUID(),
  bucket = 'private-files';
const row = {
  id: fileId,
  name: 'attachment.pdf',
  mimeType: 'application/pdf',
  sizeBytes: pdf.length,
  storageKey,
  sha256: createHash('sha256').update(pdf).digest('hex'),
};
const setup = () => {
  const storage = new MemoryObjectStorage();
  const service = new PortalInquiryFilesService(
    {} as pg.Pool,
    { record: doubles.audit } as unknown as AuditService,
    storage,
    { S3_BUCKET_FILES: bucket } as Env,
  );
  return { service, storage };
};
beforeEach(() => {
  vi.resetAllMocks();
  doubles.transaction.mockImplementation(
    async (_pool, _audit, _actor, _action, _route, _ip, work: (tx: Database) => unknown) => {
      try {
        return await work({} as Database);
      } catch (error) {
        if (error instanceof Error) doubles.rolledBack.add(error);
        throw error;
      }
    },
  );
  doubles.get.mockResolvedValue(row);
});

describe('private inquiry attachment lifecycle', () => {
  it('stores only received bytes under a separate key, registers ownership and returns only public metadata', async () => {
    const { service, storage } = setup();
    const result = await service.upload(actor, upload('резюме.pdf', pdf), null);
    expect(result).toEqual({
      id: expect.any(String),
      name: 'резюме.pdf',
      sizeBytes: pdf.length,
      mimeType: 'application/pdf',
    });
    const [key] = storage.keys(bucket);
    expect(key).toMatch(/^[a-f0-9-]{36}$/);
    expect(key).not.toBe(result.id);
    expect(storage.objects.get(bucket + '/' + key)).toEqual(pdf);
    expect(doubles.register).toHaveBeenCalledWith(expect.anything(), actor, {
      ...result,
      storageKey: key,
      sha256: row.sha256,
    });
  });

  it('on role denial or storage failure does not register; removes bytes after a proven rollback', async () => {
    const { service, storage } = setup();
    const denied = new ProblemException(403, 'forbidden', 'Forbidden');
    doubles.transaction.mockRejectedValueOnce(denied);
    await expect(service.upload(actor, upload('a.pdf', pdf), null)).rejects.toBe(denied);
    expect(storage.objects.size).toBe(0);
    expect(doubles.register).not.toHaveBeenCalled();
    storage.failNext('put');
    await expect(service.upload(actor, upload('a.pdf', pdf), null)).rejects.toMatchObject({
      code: 'storage_unavailable',
    });
    expect(doubles.register).not.toHaveBeenCalled();
    const failure = new Error('registration failed');
    doubles.register.mockRejectedValueOnce(failure);
    await expect(service.upload(actor, upload('a.pdf', pdf), null)).rejects.toBe(failure);
    expect(storage.objects.size).toBe(0);
  });

  it('P1-03: discarding an own unsent upload audits it, then removes its bytes; a refused discard keeps them', async () => {
    const { service, storage } = setup();
    const kept = await service.upload(actor, upload('draft.pdf', pdf), null);
    const [key] = storage.keys(bucket);
    const missing = new ProblemException(404, 'not_found', 'Не найдено');
    doubles.discard.mockRejectedValueOnce(missing);
    await expect(service.discardUpload(actor, kept.id, null)).rejects.toBe(missing);
    expect(storage.keys(bucket)).toEqual([key]);
    doubles.discard.mockResolvedValueOnce(key);
    doubles.audit.mockClear();
    await service.discardUpload(actor, kept.id, '10.0.0.1');
    expect(doubles.discard).toHaveBeenLastCalledWith(expect.anything(), actor, kept.id);
    expect(doubles.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'inquiry.attachment_discarded', objectId: kept.id, ip: '10.0.0.1' }),
      expect.anything(),
    );
    expect(storage.keys(bucket)).toEqual([]);
    await expect(service.discardUpload(actor, 'not-a-uuid', null)).rejects.toMatchObject({ status: 404 });
  });

  it('retains already registered private bytes after an ambiguous commit acknowledgement', async () => {
    const { service, storage } = setup();
    const uncertain = new Error('commit outcome unknown');
    doubles.transaction.mockImplementation(async (_pool, _audit, _actor, _action, _route, _ip, work) => {
      const result = await work({});
      if (doubles.register.mock.calls.length) throw uncertain;
      return result;
    });
    await expect(service.upload(actor, upload('a.pdf', pdf), null)).rejects.toBe(uncertain);
    expect(storage.objects.size).toBe(1);
  });

  it('does not retrieve bytes before the thread+file are authorized; checks again after storage IO', async () => {
    const { service, storage } = setup();
    const denied = new ProblemException(404, 'not_found', 'Not found');
    const read = vi.spyOn(storage, 'get');
    doubles.get.mockRejectedValueOnce(denied);
    await expect(service.download(actor, thread, fileId, null, false)).rejects.toBe(denied);
    expect(read).not.toHaveBeenCalled();
    await storage.put(bucket, storageKey, pdf, row.mimeType);
    doubles.get.mockResolvedValueOnce(row).mockRejectedValueOnce(denied);
    await expect(service.download(actor, thread, fileId, null, false)).rejects.toBe(denied);
    expect(doubles.audit).not.toHaveBeenCalled();
    expect(doubles.get).toHaveBeenCalledWith(expect.anything(), actor, thread, fileId);
  });

  it('returns the final audience-safe filename, exact bytes and no storage metadata; HEAD returns no bytes', async () => {
    const { service, storage } = setup();
    await storage.put(bucket, storageKey, pdf, row.mimeType);
    doubles.get.mockResolvedValueOnce({ ...row, name: 'operator-name.pdf' });
    const file = await service.download(actor, thread, fileId, null, false);
    expect(Object.keys(file).sort()).toEqual(['mimeType', 'name', 'sizeBytes', 'stream']);
    expect(file.name).toBe('attachment.pdf');
    expect(await buffer(file.stream)).toEqual(pdf);
    expect(doubles.audit).toHaveBeenCalledTimes(1);
    const head = await service.download(actor, thread, fileId, null, true);
    expect(head.sizeBytes).toBe(pdf.length);
    expect(await buffer(head.stream)).toHaveLength(0);
    expect(doubles.audit).toHaveBeenCalledTimes(1);
  });

  it('refuses changed storage content and a changed authorization pin instead of sending unverified bytes', async () => {
    const { service, storage } = setup();
    await storage.put(bucket, storageKey, Buffer.alloc(pdf.length), row.mimeType);
    await expect(service.download(actor, thread, fileId, null, false)).rejects.toMatchObject({
      code: 'file_content_corrupt',
    });
    await storage.put(bucket, storageKey, pdf, row.mimeType);
    doubles.get.mockResolvedValueOnce(row).mockResolvedValueOnce({ ...row, storageKey: randomUUID() });
    await expect(service.download(actor, thread, fileId, null, false)).rejects.toBeInstanceOf(ProblemException);
    expect(doubles.audit).not.toHaveBeenCalled();
  });
});

it('serves the concrete HTTP routes as a private attachment download through the authorized thread', async () => {
  const { service } = setup();
  let staged: typeof row | undefined;
  doubles.register.mockImplementation(async (_tx, _actor, file) => {
    staged = file;
  });
  doubles.get.mockImplementation(async (_tx, _actor, threadId, id) => {
    if (!staged || threadId !== thread || staged.id !== id) throw new ProblemException(404, 'not_found', 'Not found');
    return { ...staged, name: 'attachment.pdf' };
  });
  @Module({
    controllers: [PortalInquiryFilesController],
    providers: [
      { provide: PortalInquiryFilesService, useValue: service },
      { provide: UPLOAD_SLOTS, useValue: new UploadSlots({ process: 2, account: 1 }) },
    ],
  })
  class FileRoutes {}
  const app = await NestFactory.create(FileRoutes, { logger: false });
  app.use((req: Request, _res: Response, next: NextFunction) => {
    req.auth = { user: actor, mfaPassed: true, responsibilityAccepted: true, sessionId: 'local-test' };
    next();
  });
  app.useGlobalFilters(new ProblemDetailsFilter());
  app.setGlobalPrefix('api');
  try {
    await app.listen(0, '127.0.0.1');
    const base = (await app.getUrl()) + '/api/v1/inquiries';
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(pdf)]), 'OP.name.pdf');
    const stale = await fetch(base + '/attachments', {method:'POST',body:form,headers:{'x-imbc-inquiry-context':'stale-session'}});
    expect(stale.status).toBe(409);
    const receipt = await fetch(base + '/attachments', { method: 'POST', body: form });
    expect(receipt.status).toBe(201);
    const meta = (await receipt.json()) as { id: string };
    expect(meta).toEqual({
      id: expect.any(String),
      name: 'OP.name.pdf',
      mimeType: row.mimeType,
      sizeBytes: pdf.length,
    });
    const wrong = await fetch(base + '/' + randomUUID() + '/attachments/' + meta.id);
    expect(wrong.status).toBe(404);
    const download = await fetch(base + '/' + thread + '/attachments/' + meta.id);
    expect(download.status).toBe(200);
    expect(download.headers.get('cache-control')).toBe('private, no-store');
    expect(download.headers.get('x-content-type-options')).toBe('nosniff');
    expect(download.headers.get('content-disposition')).toBe(
      'attachment; filename="attachment.pdf"; filename*=UTF-8\'\'attachment.pdf',
    );
    expect(download.headers.get('content-length')).toBe(String(pdf.length));
    expect(download.headers.get('content-type')).toBe('application/pdf');
    expect(Buffer.from(await download.arrayBuffer())).toEqual(pdf);
    // P1-03: DELETE of an own unsent upload is 204 without a body; an unknown or sent file is 404.
    doubles.discard.mockImplementation(async (_tx, _actor, id) => {
      if (!staged || staged.id !== id) throw new ProblemException(404, 'not_found', 'Not found');
      const key = staged.storageKey;
      staged = undefined;
      return key;
    });
    const removed = await fetch(base + '/attachments/' + meta.id, { method: 'DELETE' });
    expect(removed.status).toBe(204);
    expect(removed.headers.get('cache-control')).toBe('private, no-store');
    expect(await removed.text()).toBe('');
    expect((await fetch(base + '/attachments/' + meta.id, { method: 'DELETE' })).status).toBe(404);
    expect((await fetch(base + '/attachments/not-a-file', { method: 'DELETE' })).status).toBe(404);
  } finally {
    await app.close();
  }
});
