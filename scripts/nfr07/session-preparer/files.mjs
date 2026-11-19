import { constants as F } from 'node:fs';
import { open, realpath, lstat, mkdir, rmdir, unlink, rename, link } from 'node:fs/promises';
import { isAbsolute, resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { need, Refusal, hash } from './core.mjs';
async function syncDir(dir) {
  const d = await open(dir, F.O_RDONLY | F.O_DIRECTORY | F.O_NOFOLLOW);
  try {
    await d.sync();
  } finally {
    await d.close();
  }
}
export async function directory(dir) {
  need(
    typeof process.getuid === 'function' && isAbsolute(dir) && resolve(dir) === dir && (await realpath(dir)) === dir,
    'private-directory-required',
  );
  const s = await lstat(dir);
  need(s.isDirectory() && s.uid === process.getuid() && (s.mode & 0o777) === 0o700, 'private-directory-required');
  return dir;
}
export async function readPrivate(dir, name, limit = 1024 * 1024) {
  return (await privateRecord(dir, name, limit)).bytes;
}
export async function privateRecord(dir, name, limit = 1024 * 1024) {
  const f = await open(join(dir, name), F.O_RDONLY | F.O_NOFOLLOW | F.O_NONBLOCK);
  try {
    const s = await f.stat();
    need(
      s.isFile() &&
        s.uid === process.getuid() &&
        (s.mode & 0o777) === 0o600 &&
        s.nlink === 1 &&
        s.size > 0 &&
        s.size <= limit,
      'private-input-refused',
    );
    const buf = Buffer.alloc(s.size + 1);
    let n = 0;
    while (n < buf.length) {
      const r = await f.read(buf, n, buf.length - n, null);
      if (!r.bytesRead) break;
      n += r.bytesRead;
    }
    const after = await f.stat();
    need(
      n === s.size && s.size === after.size && s.ctimeMs === after.ctimeMs && s.nlink === after.nlink,
      'private-input-changed',
    );
    const bytes = buf.subarray(0, n),
      id = await f.stat({ bigint: true });
    return { bytes, identity: { dev: String(id.dev), ino: String(id.ino), sha256: hash(bytes) } };
  } finally {
    await f.close();
  }
}
export async function absent(dir, name) {
  try {
    await lstat(join(dir, name));
    return false;
  } catch (e) {
    if (e.code === 'ENOENT') return true;
    throw e;
  }
}
export async function atomic(dir, name, value, createOnly) {
  const tmp = join(dir, '.nfr07-' + randomUUID()),
    out = join(dir, name);
  const bytes = Buffer.from(JSON.stringify(value) + '\n');
  let identity;
  const f = await open(tmp, F.O_WRONLY | F.O_CREAT | F.O_EXCL | F.O_NOFOLLOW, 0o600);
  try {
    try {
      await f.writeFile(bytes);
      await f.sync();
      const id = await f.stat({ bigint: true });
      identity = { dev: String(id.dev), ino: String(id.ino), sha256: hash(bytes) };
    } finally {
      await f.close();
    }
    if (createOnly) {
      await link(tmp, out);
      await unlink(tmp);
    } else {
      await rename(tmp, out);
    }
    await syncDir(dir);
    return identity;
  } finally {
    await unlink(tmp).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
  }
}
export async function reserve(dir) {
  const p = join(dir, 'session-preparer.lock');
  try {
    await mkdir(p, { mode: 0o700 });
  } catch (e) {
    if (e.code === 'EEXIST') throw new Refusal('existing-reservation-reconcile-first');
    throw e;
  }
  await syncDir(dir);
  const first = await lstat(p, { bigint: true }),
    nonce = randomUUID();
  const id = hash(nonce);
  await atomic(p, 'owner.json', { id }, true);
  const held = async () => {
    const st = await lstat(p, { bigint: true });
    need(
      st.dev === first.dev &&
        st.ino === first.ino &&
        st.isDirectory() &&
        st.uid === BigInt(process.getuid()) &&
        (st.mode & 511n) === 448n,
      'reservation-replaced',
    );
    need(JSON.parse(await readPrivate(p, 'owner.json')).id === id, 'reservation-owner-changed');
  };
  let closed = false;
  const release = async () => {
    if (!closed) {
      await held();
      await unlink(join(p, 'owner.json'));
      await rmdir(p);
      await syncDir(dir);
      closed = true;
    }
  };
  return Object.assign(release, { held, id });
}
