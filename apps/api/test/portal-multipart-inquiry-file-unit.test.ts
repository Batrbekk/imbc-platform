import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { CFB } from '@e965/xlsx';
import { MAX_FILE_BYTES } from '@imbc/contracts';
import { Controller, Module, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { acceptUpload } from '../src/modules/files/upload.js';
import { ProblemDetailsFilter, ProblemException } from '../src/common/problem.js';
import { UPLOAD_SLOTS, UploadSlots } from '../src/modules/files/upload-slots.js';
import {
  acceptInquiryFile,
  inquiryUploadInterceptor,
} from '../src/modules/operator-requests/portal-inquiry-files.validation.js';

const fixture = (name: string) => readFileSync(new URL('./fixtures/files/' + name, import.meta.url));
const upload = (name: string, bytes: Buffer) =>
  ({
    fieldname: 'file',
    originalname: name,
    mimetype: 'application/octet-stream',
    size: bytes.length,
    buffer: bytes,
  }) as Express.Multer.File;
const pdf = fixture('sample.pdf');
const pptx = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const office = 'application/vnd.openxmlformats-officedocument.';
function presentation(part = true, mainType = pptx + '.main+xml') {
  const archive = CFB.utils.cfb_new();
  CFB.utils.cfb_add(
    archive,
    '[Content_Types].xml',
    Buffer.from(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="' +
        mainType +
        '"/></Types>',
    ),
  );
  if (part)
    CFB.utils.cfb_add(
      archive,
      'ppt/presentation.xml',
      Buffer.from('<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>'),
    );
  return Buffer.from(CFB.write(archive, { type: 'buffer', fileType: 'zip', compression: true }));
}

describe('OP-05 received attachment formats', () => {
  it.each([
    ['sample.pdf', 'application/pdf'],
    ['sample.jpg', 'image/jpeg'],
    ['sample.png', 'image/png'],
    ['sample.docx', office + 'wordprocessingml.document'],
    ['sample.xlsx', office + 'spreadsheetml.sheet'],
  ])('accepts the independently verified bytes of %s', async (name, type) => {
    const actual = await acceptInquiryFile(upload('../unsafe-dir/' + name, fixture(name)));
    expect(actual.mimeType).toBe(type);
    expect(actual.name).toBe(name);
  });

  it('supports a real presentation package only on the inquiry route', async () => {
    const file = upload('Example.PPTX', presentation());
    expect((await acceptInquiryFile(file)).mimeType).toBe(pptx);
    await expect(acceptUpload(file)).rejects.toMatchObject({ code: 'file_type_not_allowed' });
  });

  it('rejects an unproven presentation or mismatched filename', async () => {
    for (const value of [
      fixture('plain.zip'),
      pdf,
      presentation(false),
      presentation(true, 'application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml'),
    ])
      await expect(acceptInquiryFile(upload('Example.pptx', value))).rejects.toBeInstanceOf(ProblemException);
    await expect(acceptInquiryFile(upload('Example.xlsx', presentation()))).rejects.toBeInstanceOf(ProblemException);
  });

  it('enforces received-byte size, including an empty or missing file', async () => {
    await expect(acceptInquiryFile(undefined)).rejects.toMatchObject({ code: 'file_missing' });
    await expect(acceptInquiryFile(upload('x.pptx', Buffer.alloc(0)))).rejects.toMatchObject({ code: 'file_empty' });
    await expect(acceptInquiryFile(upload('x.pptx', Buffer.alloc(MAX_FILE_BYTES + 1)))).rejects.toMatchObject({
      code: 'file_too_large',
    });
  });
});

@Controller('attachments')
class LocalUpload {
  @Post()
  @UseInterceptors(inquiryUploadInterceptor())
  async upload(@UploadedFile() file: Express.Multer.File | undefined) {
    const received = await acceptInquiryFile(file);
    return { size: received.bytes.length, type: received.mimeType };
  }
}
@Module({
  controllers: [LocalUpload],
  providers: [{ provide: UPLOAD_SLOTS, useValue: new UploadSlots({ process: 2, account: 1 }) }],
})
class LocalUploadModule {}

describe('OP-05 multipart limit on actual received bytes', () => {
  let app: INestApplication;
  let url: string;
  beforeAll(async () => {
    app = await NestFactory.create(LocalUploadModule, { logger: false });
    const id = randomUUID();
    app.use((req: Request, _res: Response, next: NextFunction) => {
      req.auth = { user: { id } } as Request['auth'];
      next();
    });
    app.useGlobalFilters(new ProblemDetailsFilter());
    await app.listen(0, '127.0.0.1');
    url = (await app.getUrl()) + '/attachments';
  });
  afterAll(async () => {
    await app?.close();
  });

  function form(size: number, extra = false) {
    const pdf = readFileSync(new URL('./fixtures/files/sample.pdf', import.meta.url));
    const eof = pdf.lastIndexOf('%%EOF');
    const parts = [
      new Uint8Array(pdf.subarray(0, eof)),
      new Uint8Array(size - pdf.length).fill(32),
      new Uint8Array(pdf.subarray(eof)),
    ];
    const data = new FormData();
    data.append('file', new Blob(parts, { type: 'application/pdf' }), 'example.pdf');
    if (extra) data.append('name', 'client-override');
    return data;
  }
  it('accepts exactly 25 MiB when multipart framing makes the request itself larger', async () => {
    const response = await fetch(url, { method: 'POST', body: form(MAX_FILE_BYTES) });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ size: MAX_FILE_BYTES, type: 'application/pdf' });
  });
  it('rejects one extra byte as 413, and refuses multipart metadata', async () => {
    const response = await fetch(url, { method: 'POST', body: form(MAX_FILE_BYTES + 1) });
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ code: 'file_too_large' });
    const extra = await fetch(url, { method: 'POST', body: form(4096, true) });
    expect(extra.status).toBe(400);
  });
});
