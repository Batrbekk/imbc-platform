import { promisify } from 'node:util';
import { crc32, deflate, inflate } from 'node:zlib';
import { TECHNICAL_REQUIREMENTS_MAX_IMAGE_BYTES } from '@imbc/contracts';

const magic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const expand = promisify(inflate);
const compress = promisify(deflate);

function chunk(kind: string, bytes: Buffer) {
  const result = Buffer.allocUnsafe(bytes.length + 12);
  result.writeUInt32BE(bytes.length, 0);
  result.write(kind, 4, 4, 'ascii');
  bytes.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
  return result;
}

/** Re-encode the bounded RGB raster. No original bytes, ancillary metadata or appended data survive. */
export async function canonicalPagePng(input: Buffer, dimension: number): Promise<Buffer> {
  const fail = () => new Error('Invalid renderer raster');
  if (input.length < 45 || input.length > TECHNICAL_REQUIREMENTS_MAX_IMAGE_BYTES || !input.subarray(0, 8).equals(magic))
    throw fail();
  let header: Buffer | undefined;
  let endSeen = false;
  const data: Buffer[] = [];
  for (let offset = 8; offset < input.length;) {
    if (offset + 12 > input.length || endSeen) throw fail();
    const length = input.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > input.length) throw fail();
    if (crc32(input.subarray(offset + 4, end - 4)) !== input.readUInt32BE(end - 4)) throw fail();
    const kind = input.toString('ascii', offset + 4, offset + 8);
    const payload = input.subarray(offset + 8, end - 4);
    if (!header) {
      if (kind !== 'IHDR' || length !== 13) throw fail();
      header = payload;
    } else if (kind === 'IDAT') {
      if (data.length >= 1024) throw fail();
      data.push(payload);
    } else if (kind === 'IEND') {
      if (length !== 0 || data.length === 0) throw fail();
      endSeen = true;
    } else if (!/^[a-z][A-Za-z]{3}$/u.test(kind)) {
      throw fail();
    }
    offset = end;
  }
  if (!header || !endSeen || !header.subarray(8).equals(Buffer.from([8, 2, 0, 0, 0]))) throw fail();
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  if (!width || !height || width > dimension || height > dimension) throw fail();
  const stride = width * 3 + 1;
  const raw = await expand(Buffer.concat(data), { maxOutputLength: stride * height });
  if (raw.length !== stride * height) throw fail();
  for (let row = 0; row < raw.length; row += stride) if (raw[row]! > 4) throw fail();
  const output = Buffer.concat([
    magic,
    chunk('IHDR', header),
    chunk('IDAT', await compress(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  if (output.length > TECHNICAL_REQUIREMENTS_MAX_IMAGE_BYTES) throw fail();
  return output;
}
