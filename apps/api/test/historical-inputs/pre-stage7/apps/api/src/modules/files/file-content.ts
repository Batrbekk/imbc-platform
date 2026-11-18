import { createHash, timingSafeEqual } from 'node:crypto';
import type { Readable } from 'node:stream';
import { ObjectStorageError, type ObjectStorage } from './object-storage.js';

export class StoredContentCorrupt extends Error {
  constructor(readonly kind: 'metadata' | 'size' | 'checksum' = 'metadata', readonly observedByteSize: number | null = null,
    readonly observedChecksum: string | null = null) { super('Stored file content differs from its registered version'); }
}
export class FileReadCapacity extends Error {
  constructor() { super('File read capacity is occupied'); }
}

/** Expected bytes and concurrency bound actual reads; this is not an upload-purpose size policy. */
export class FileReadBudget {
  private bytes = 0;
  private readonly actors = new Map<string, number>();
  constructor(readonly maxBytes = 128 * 1024 * 1024, readonly maxConcurrent = 8, readonly perActor = 2) {}
  acquire(actorId: string, expectedBytes: number): () => void {
    if (!Number.isSafeInteger(expectedBytes) || expectedBytes <= 0) throw new StoredContentCorrupt();
    const count = [...this.actors.values()].reduce((a, b) => a + b, 0), own = this.actors.get(actorId) ?? 0;
    if (expectedBytes > this.maxBytes - this.bytes || count >= this.maxConcurrent || own >= this.perActor)
      throw new FileReadCapacity();
    this.bytes += expectedBytes; this.actors.set(actorId, own + 1);
    let released = false;
    return () => {
      if (released) return; released = true; this.bytes -= expectedBytes;
      const remaining = this.actors.get(actorId)! - 1;
      if (remaining) this.actors.set(actorId, remaining); else this.actors.delete(actorId);
    };
  }
}

export const PRIVATE_FILE_READ_BUDGET = new FileReadBudget();

/** GET and HEAD verify the actual complete object, not copy ACK/ETag or a last-registration timestamp. */
export async function verifyStoredContent(
  storage: ObjectStorage, bucket: string, key: string,
  expected: { byteSize: number; checksum: string }, collect: boolean,
  controls: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<Buffer | null> {
  if (!Number.isSafeInteger(expected.byteSize) || expected.byteSize <= 0 || !/^[0-9a-f]{64}$/.test(expected.checksum))
    throw new StoredContentCorrupt();
  const stored = collect ? Buffer.allocUnsafe(expected.byteSize) : null;
  const hash = createHash('sha256'), request = new AbortController();
  let stream: Readable | undefined, cancelError: ObjectStorageError | undefined, size = 0;
  const cancel = (reason: ObjectStorageError) => {
    cancelError ??= reason;
    request.abort(reason); stream?.destroy(reason);
  };
  const abort = () => cancel(new ObjectStorageError('get', 'ClientAborted'));
  const timeout = setTimeout(() => cancel(new ObjectStorageError('get', 'TimeoutError')), controls.timeoutMs ?? 60_000);
  timeout.unref(); controls.signal?.addEventListener('abort', abort, { once: true });
  try {
    if (controls.signal?.aborted) abort();
    if (cancelError) throw cancelError;
    // Await actual getter settlement. A noncompliant adapter keeps its reservation until its IO ends;
    // ignoring the signal cannot create unlimited reusable slots behind an early rejection.
    stream = await storage.get(bucket, key, request.signal);
    stream.on('error', ignoreStreamError);
    if (cancelError) throw cancelError;
    for await (const raw of stream) {
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      size += chunk.length;
      if (!Number.isSafeInteger(size) || size > expected.byteSize) throw new StoredContentCorrupt('size', size);
      hash.update(chunk); stored?.set(chunk, size - chunk.length);
    }
    if (cancelError) throw cancelError;
    if (size !== expected.byteSize) throw new StoredContentCorrupt('size', size);
    const actualChecksum = hash.digest();
    if (!timingSafeEqual(actualChecksum, Buffer.from(expected.checksum, 'hex')))
      throw new StoredContentCorrupt('checksum', size, actualChecksum.toString('hex'));
    return stored;
  } catch (error) { throw cancelError ?? error; }
  finally {
    clearTimeout(timeout); controls.signal?.removeEventListener('abort', abort); request.abort();
    if (stream) {
      await closeStoredStream(stream);
      stream.removeListener('error', ignoreStreamError);
    }
  }
}

const ignoreStreamError = () => undefined;
/** ObjectStorage wrapper close settles after its underlying response body has closed. */
async function closeStoredStream(stream: Readable): Promise<void> {
  if (stream.closed) return;
  await new Promise<void>((resolve) => {
    const closed = () => resolve(); stream.once('close', closed); stream.destroy();
    if (stream.closed) { stream.removeListener('close', closed); resolve(); }
  });
}
