import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { TECHNICAL_REQUIREMENTS_PAGE_COUNT_HEADER } from '@imbc/contracts';

function chunk(kind: string, payload: Buffer): Buffer {
  const frame = Buffer.alloc(payload.length + 12);
  frame.writeUInt32BE(payload.length);
  frame.write(kind, 4, 'ascii');
  payload.copy(frame, 8);
  frame.writeUInt32BE(crc32(frame.subarray(4, -4)), frame.length - 4);
  return frame;
}

/** A known synthetic RGB raster. The real Poppler process is exercised separately. */
export function syntheticRequirementsPng(metadata: boolean): Buffer {
  const pngHeader = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', pngHeader),
    ...(metadata ? [chunk('tEXt', Buffer.from('Comment\0synthetic metadata'))] : []),
    chunk('IDAT', deflateSync(Buffer.from([0, 255, 249, 247]))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export async function startRequirementsRenderer(beforeReply: (path: string | undefined, pdf: Buffer) => unknown) {
  const directory = await mkdtemp('/tmp/imbc-render-http-');
  const socket = join(directory, 'r.sock');
  const server = createServer(async (request, response) => {
    try {
      const parts: Buffer[] = [];
      for await (const part of request) parts.push(Buffer.from(part));
      await beforeReply(request.url, Buffer.concat(parts));
      const image = syntheticRequirementsPng(true);
      response.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': image.length,
        [TECHNICAL_REQUIREMENTS_PAGE_COUNT_HEADER]: 3,
      });
      response.end(image);
    } catch {
      response.writeHead(503);
      response.end();
    }
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(socket, resolve);
    });
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  return {
    socket,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(directory, { recursive: true, force: true });
    },
  };
}
