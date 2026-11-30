import { createCipheriv, createHash, timingSafeEqual } from 'node:crypto';
import { inflateSync } from 'node:zlib';

type Reference = { id: number; generation: number };
type Value = string | number | boolean | null | Buffer | Reference | Value[] | Dictionary;
type Dictionary = Map<string, Value>;
type Xref = { dictionary: Dictionary; find(ref: Reference): number | undefined; free?: (ref: Reference) => boolean };
const white = /[\x00\t\n\f\r ]/;
const maxMetadataBytes = 4 * 1024 * 1024;

class Tokens {
  private readonly pattern = /[\x00\t\n\f\r ]+|%[^\r\n]*|<<|>>|<[\da-fA-F\x00\t\n\f\r ]*>|[()[\]{}<>]|\/[^\x00\t\n\f\r ()<>\[\]{}/%]*|[^\x00\t\n\f\r ()<>\[\]{}/%]+/y;
  constructor(private readonly text: string, public position: number, private readonly limit = text.length) {}
  next(): string | undefined {
    while (this.position < this.limit) {
      this.pattern.lastIndex = this.position;
      const match = this.pattern.exec(this.text);
      if (!match || this.pattern.lastIndex > this.limit) break;
      this.position = this.pattern.lastIndex;
      if (!white.test(match[0][0]!) && match[0][0] !== '%') return match[0];
    }
  }
  value(token = this.next(), depth = 0): Value {
    if (depth > 16) throw new Error('PDF dictionary is too deeply nested');
    if (token === '<<') {
      const entries: Dictionary = new Map();
      for (let key = this.next(); key !== '>>'; key = this.next()) {
        if (!key?.startsWith('/')) throw new Error('Invalid PDF dictionary');
        entries.set(decodeName(key), this.value(this.next(), depth + 1));
      }
      return entries;
    }
    if (token === '[') {
      const values: Value[] = [];
      for (let item = this.next(); item !== ']'; item = this.next())
        values.push(this.value(item, depth + 1));
      return values;
    }
    if (token === '(') return this.literal();
    if (token?.startsWith('<') && token.endsWith('>')) {
      const hex = token.slice(1, -1).replace(/[\x00\t\n\f\r ]/g, '');
      return Buffer.from(hex.length % 2 ? hex + '0' : hex, 'hex');
    }
    if (token?.startsWith('/')) return decodeName(token);
    if (token === 'true' || token === 'false') return token === 'true';
    if (token === 'null') return null;
    if (token && /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(token)) {
      const saved = this.position, number = Number(token);
      if (/^\d+$/.test(token)) {
        const generation = this.next();
        if (generation && /^\d+$/.test(generation) && this.next() === 'R')
          return { id: number, generation: Number(generation) };
      }
      this.position = saved;
      return number;
    }
    throw new Error('Invalid PDF value');
  }
  private literal(): Buffer {
    const bytes: number[] = [];
    let depth = 1;
    while (this.position < this.limit) {
      const char = this.text[this.position++]!;
      if (char === ')') {
        if (--depth === 0) return Buffer.from(bytes);
      } else if (char === '(') depth++;
      if (char === '\\') {
        const escaped = this.text[this.position++];
        if (escaped === undefined) break;
        if (escaped === '\r' || escaped === '\n') {
          if (escaped === '\r' && this.text[this.position] === '\n') this.position++;
          continue;
        }
        if (/[0-7]/.test(escaped)) {
          let octal = escaped;
          while (octal.length < 3 && /[0-7]/.test(this.text[this.position] ?? '')) octal += this.text[this.position++]!;
          bytes.push(parseInt(octal, 8) & 255);
        } else {
          const controls: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12 };
          bytes.push(controls[escaped] ?? escaped.charCodeAt(0));
        }
      } else if (char === '\r') {
        if (this.text[this.position] === '\n') this.position++;
        bytes.push(10);
      } else bytes.push(char.charCodeAt(0));
    }
    throw new Error('Invalid PDF string');
  }
}

function decodeName(name: string): string {
  return name.replace(/#([\da-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}
function integer(value: Value | undefined): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}
function ref(value: Value): value is Reference {
  return !!value && typeof value === 'object' && 'id' in value && 'generation' in value;
}
function dictionaryAt(text: string, offset: number, expected?: Reference) {
  const tokens = new Tokens(text, offset, Math.min(text.length, offset + maxMetadataBytes));
  const id = tokens.next(), gen = tokens.next();
  if (!id || !gen || !/^\d+$/.test(id) || !/^\d+$/.test(gen) || tokens.next() !== 'obj' ||
    (expected && (expected.id !== Number(id) || expected.generation !== Number(gen)))) return;
  const dictionary = tokens.value();
  if (dictionary instanceof Map) return { dictionary, tokens };
}

function classicXref(text: string, offset: number): Xref | undefined {
  const token = new Tokens(text, offset);
  if (token.next() !== 'xref') return;
  // The encryption object must be uncompressed. Read its slot only after parsing the trailer.
  const sections: { first: number; count: number; start: number }[] = [];
  for (let item = token.next(); item; item = token.next()) {
    if (item === 'trailer') {
      const dictionary = token.value();
      if (!(dictionary instanceof Map)) return;
      const slot = (id: number) => {
        const section = sections.findLast((s) => id >= s.first && id - s.first < s.count);
        if (!section) return;
        const entry = new Tokens(text, section.start);
        for (let i = section.first; i <= id; i++) {
          const position = Number(entry.next()), generation = Number(entry.next()), state = entry.next();
          if (i === id) return { position, generation, state };
        }
      };
      return {
        dictionary,
        find(ref) {
          const entry = slot(ref.id);
          return entry?.state === 'n' && entry.generation === ref.generation ? entry.position : undefined;
        },
        free(ref) {
          const entry = slot(ref.id);
          return entry !== undefined && (entry.state !== 'n' || entry.generation !== ref.generation);
        },
      };
    }
    const first = Number(item), count = Number(token.next()), start = token.position;
    if (!Number.isSafeInteger(first) || first < 0 || !Number.isSafeInteger(count) || count < 0 || count * 17 > text.length)
      return;
    sections.push({ first, count, start });
    for (let i = 0; i < count; i++) {
      if (!/^\d+$/.test(token.next() ?? '') || !/^\d+$/.test(token.next() ?? '')) return;
      const state = token.next();
      if (state !== 'n' && state !== 'f') return;
    }
  }
}

function xrefStream(text: string, offset: number): Xref | undefined {
  const obj = dictionaryAt(text, offset);
  if (!obj || obj.dictionary.get('/Type') !== '/XRef') return;
  const { dictionary, tokens } = obj;
  let data: Buffer | undefined;
  const slot = (id: number) => {
    // Xref metadata is decoded lazily, only if an encryption dictionary must be found.
    const widths = dictionary.get('/W'), index = dictionary.get('/Index') ?? [0, dictionary.get('/Size') ?? -1];
    if (!Array.isArray(widths) || widths.length !== 3 || !widths.every((w): w is number =>
      typeof w === 'number' && Number.isInteger(w) && w >= 0 && w <= 8) || !Array.isArray(index) || index.length % 2)
      return;
    const stride = widths.reduce((a, b) => a + b, 0);
    if (stride === 0) return;
    let position = 0, found = false;
    for (let i = 0; i < index.length; i += 2) {
      const first = integer(index[i]), count = integer(index[i + 1]);
      if (first === undefined || count === undefined || first < 0 || count < 0) return;
      if (id >= first && id - first < count) { position += (id - first) * stride; found = true; break; }
      position += count * stride;
    }
    if (!found || position + stride > maxMetadataBytes) return;
    data ??= xrefBytes(text, tokens, dictionary);
    if (!data || position + stride > data.length) return;
    const entry = widths.map((width) => {
      let value = 0;
      for (let i = 0; i < width; i++) value = value * 256 + data![position++]!;
      return value;
    });
    return { type: widths[0] ? entry[0] : 1, position: entry[1], generation: entry[2] };
  };
  return {
    dictionary,
    find(ref) {
      const entry = slot(ref.id);
      return entry?.type === 1 && entry.generation === ref.generation ? entry.position : undefined;
    },
    free(ref) {
      const entry = slot(ref.id);
      return entry !== undefined && (entry.type !== 1 || entry.generation !== ref.generation);
    },
  };
}

function xrefBytes(text: string, tokens: Tokens, dictionary: Dictionary): Buffer | undefined {
  const length = integer(dictionary.get('/Length'));
  if (!length || length < 0 || length > maxMetadataBytes || tokens.next() !== 'stream') return;
  let start = tokens.position;
  if (text[start] === '\r') start++;
  if (text[start] === '\n') start++;
  if (start === tokens.position || start + length > text.length) return;
  const body = Buffer.from(text.slice(start, start + length), 'latin1');
  const filter = dictionary.get('/Filter');
  if (filter === undefined) return body;
  if (filter !== '/FlateDecode' && filter !== '/Fl' &&
    !(Array.isArray(filter) && filter.length === 1 && (filter[0] === '/FlateDecode' || filter[0] === '/Fl'))) return;
  const decoded = inflateSync(body, { maxOutputLength: maxMetadataBytes });
  const rawParams = dictionary.get('/DecodeParms'), params = Array.isArray(rawParams) ? rawParams[0] : rawParams;
  if (!(params instanceof Map)) return decoded;
  const predictor = integer(params.get('/Predictor')) ?? 1;
  if (predictor === 1) return decoded;
  const columns = integer(params.get('/Columns')) ?? 1;
  if (columns < 1 || (integer(params.get('/Colors')) ?? 1) !== 1 ||
    (integer(params.get('/BitsPerComponent')) ?? 8) !== 8) return;
  if (predictor === 2 && decoded.length % columns === 0) {
    for (let i = 0; i < decoded.length; i++) if (i % columns !== 0) decoded[i] = decoded[i]! + decoded[i - 1]!;
    return decoded;
  }
  if (predictor < 10 || predictor > 15 || decoded.length % (columns + 1)) return;
  const out = Buffer.alloc(decoded.length / (columns + 1) * columns);
  for (let input = 0, output = 0; input < decoded.length;) {
    const filter = decoded[input++]!;
    if (filter > 4) return;
    for (let column = 0; column < columns; column++) {
      const left = column ? out[output - 1]! : 0, above = output >= columns ? out[output - columns]! : 0;
      const corner = column && output >= columns ? out[output - columns - 1]! : 0;
      const p = left + above - corner;
      const l = Math.abs(p - left), a = Math.abs(p - above), c = Math.abs(p - corner);
      const prediction = [0, left, above, (left + above) >>> 1, l <= a && l <= c ? left : a <= c ? above : corner][filter]!;
      out[output++] = decoded[input++]! + prediction;
    }
  }
  return out;
}

const padding = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');
function digest(algorithm: string, ...data: Buffer[]): Buffer {
  const hash = createHash(algorithm);
  for (const part of data) hash.update(part);
  return hash.digest();
}

// RC4 is part of the older PDF password check; modern OpenSSL disables its cipher by default.
function rc4(key: Buffer, input: Buffer): Buffer {
  const state = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < state.length; i++) {
    j = (j + state[i]! + key[i % key.length]!) & 255;
    [state[i], state[j]] = [state[j]!, state[i]!];
  }
  const output = Buffer.alloc(input.length);
  for (let n = 0, i = 0, j = 0; n < input.length; n++) {
    i = (i + 1) & 255;
    j = (j + state[i]!) & 255;
    [state[i], state[j]] = [state[j]!, state[i]!];
    output[n] = input[n]! ^ state[(state[i]! + state[j]!) & 255]!;
  }
  return output;
}

function emptyUserPassword(dictionary: Dictionary, fileId: Buffer | undefined): boolean {
  if (dictionary.get('/Filter') !== '/Standard') return false;
  const revision = integer(dictionary.get('/R')), version = integer(dictionary.get('/V'));
  const expected = dictionary.get('/U');
  if (!Buffer.isBuffer(expected)) return false;
  if ((revision === 5 || revision === 6) && version === 5) {
    if (expected.length !== 48) return false;
    let hash = digest('sha256', expected.subarray(32, 40));
    if (revision === 6) {
      // ISO 32000-2 algorithm 2.B with an empty candidate, user validation salt and no owner context.
      let encrypted: Buffer, round = 0;
      do {
        const cipher = createCipheriv('aes-128-cbc', hash.subarray(0, 16), hash.subarray(16, 32));
        cipher.setAutoPadding(false);
        const repeated = Buffer.alloc(hash.length * 64, hash);
        encrypted = Buffer.concat([cipher.update(repeated), cipher.final()]);
        const algorithm = ['sha256', 'sha384', 'sha512'][encrypted.subarray(0, 16).reduce((sum, b) => sum + b, 0) % 3]!;
        hash = digest(algorithm, encrypted);
        round++;
      } while (round < 64 || encrypted[encrypted.length - 1]! > round - 32);
    }
    return timingSafeEqual(hash.subarray(0, 32), expected.subarray(0, 32));
  }

  // ISO 32000 algorithm 2 with an empty candidate, then compare the user validation entry.
  const validVersion = revision === 2 ? version === 1 || version === 2 :
    revision === 3 ? version === 2 || version === 3 : revision === 4 && version === 4;
  if (!validVersion || !fileId || expected.length !== 32) return false;
  const owner = dictionary.get('/O'), permissions = integer(dictionary.get('/P'));
  const bits = revision === 2 ? 40 : integer(dictionary.get('/Length')) ?? 40;
  if (!Buffer.isBuffer(owner) || owner.length !== 32 || permissions === undefined ||
    permissions < -2147483648 || permissions > 4294967295 || bits < 40 || bits > 128 || bits % 8) return false;
  const p = Buffer.alloc(4);
  p.writeUInt32LE(permissions >>> 0);
  let key = digest('md5', padding, owner, p, fileId,
    revision === 4 && dictionary.get('/EncryptMetadata') === false ? Buffer.alloc(4, 255) : Buffer.alloc(0));
  const keyBytes = bits / 8;
  if (revision === 2) return timingSafeEqual(rc4(key.subarray(0, keyBytes), padding), expected);
  for (let i = 0; i < 50; i++) key = digest('md5', key.subarray(0, keyBytes));
  key = key.subarray(0, keyBytes);
  let check = rc4(key, digest('md5', padding, fileId));
  for (let i = 1; i < 20; i++) check = rc4(Buffer.from(key.map((b) => b ^ i)), check);
  return timingSafeEqual(check, expected.subarray(0, 16));
}

/** Inspect the trailer and authenticate only the empty user password, without reading any pages. */
export function pdfRequiresOpenPassword(bytes: Buffer): boolean {
  const text = bytes.toString('latin1');
  const eof = text.lastIndexOf('%%EOF');
  if (eof < 0) return false;
  const start = /startxref[\x00\t\n\f\r ]+(\d+)[\x00\t\n\f\r ]+$/.exec(text.slice(Math.max(0, eof - 4096), eof));
  let offset = Number(start?.[1]), encryption: Value | undefined, fileId: Buffer | undefined;
  const xrefs: Xref[] = [];
  try {
    while (Number.isSafeInteger(offset) && offset >= 0 && offset < text.length && xrefs.length < 128) {
      const xref = text.startsWith('xref', offset) ? classicXref(text, offset) : xrefStream(text, offset);
      if (!xref) break;
      xrefs.push(xref);
      encryption ??= xref.dictionary.get('/Encrypt');
      const ids = xref.dictionary.get('/ID');
      if (!fileId && Array.isArray(ids) && Buffer.isBuffer(ids[0])) fileId = ids[0];
      const previous = integer(xref.dictionary.get('/Prev'));
      if (previous === undefined || previous >= offset) break;
      offset = previous;
    }
    if (encryption === undefined || encryption === null) return false;
    if (ref(encryption)) {
      for (const xref of xrefs) {
        const position = xref.find(encryption);
        if (position !== undefined)
          return !emptyUserPassword(dictionaryAt(text, position, encryption)?.dictionary ?? new Map(), fileId);
        if (xref.free?.(encryption)) break;
      }
      return true;
    }
    return !(encryption instanceof Map && emptyUserPassword(encryption, fileId));
  } catch {
    // Invalid encryption metadata must not allow an encrypted PDF through.
    return encryption !== undefined && encryption !== null;
  }
}
