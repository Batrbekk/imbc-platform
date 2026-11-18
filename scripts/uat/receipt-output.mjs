import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import { SOURCE, SmokeError, require } from './contract.mjs';

const ownerAction = 'destroy-dedicated-webdriver-and-owned-automation-windows';
const unknownCleanup = () => ({ confirmed: false, ownerAction });

export async function reserveReceipt(path) {
  let file;
  try {
    require(isAbsolute(path) && await realpath(dirname(path)) === dirname(path), 'output-realpath');
    const directory = await lstat(dirname(path));
    require(directory.isDirectory() && directory.uid === process.getuid() && (directory.mode & 0o777) === 0o700, 'output-directory-permissions');
    file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    const reserved = await file.stat();
    const check = async () => {
      const current = await lstat(path), dir = await lstat(dirname(path));
      require(await realpath(path) === path && current.isFile() && current.dev === reserved.dev && current.ino === reserved.ino &&
        current.uid === process.getuid() && (current.mode & 0o777) === 0o600 && current.nlink === 1 &&
        dir.dev === directory.dev && dir.ino === directory.ino && dir.uid === process.getuid() && (dir.mode & 0o777) === 0o700, 'output-custody');
    };
    await check();
    return {
      async write(report) {
        await check();
        const bytes = Buffer.from(JSON.stringify(report, null, 2) + '\n');
        let written = 0;
        while (written < bytes.length) {
          const result = await file.write(bytes, written, bytes.length - written, written);
          require(result.bytesWritten > 0, 'output-write'); written += result.bytesWritten;
        }
        await file.truncate(bytes.length); await file.sync(); await check();
      },
      close: () => file.close(),
    };
  } catch (error) {
    if (file) await file.close().catch(() => {});
    throw new SmokeError(error instanceof SmokeError ? error.code : 'output-reservation');
  }
}

/** Reserve and checkpoint before work can touch a stand or create a browser session.
 * After work starts, every failure stays attempted/incomplete, including persistence failure.
 * The injectable reservation is used only by offline storage-fault controls. */
export async function withReceipt(path, channel, work, teardown, reserve = reserveReceipt) {
  const output = await reserve(path);
  let attempted = false, persisted = false;
  let report = { schemaVersion: 2, kind: 'imbc-browser-readonly-smoke', sourceSha: SOURCE, channel,
    attempted: false, outcome: 'not-run', rows: [], errorCode: 'output-checkpoint', cleanup: { confirmed: true, ownerAction: null } };
  try {
    await output.write({ ...report, attempted: true, outcome: 'incomplete', errorCode: 'run-interrupted', cleanup: unknownCleanup() });
    attempted = true;
    try { report = { ...await work(), attempted: true }; }
    catch {
      let cleanup;
      try { cleanup = await teardown(); } catch { cleanup = unknownCleanup(); }
      report = { ...report, attempted: true, outcome: 'incomplete', errorCode: 'smoke-run-failed', cleanup };
    }
    try { await output.write(report); persisted = true; }
    catch {
      report = { ...report, outcome: 'incomplete', errorCode: 'output-persistence' };
      // Preserve the completed work's cleanup facts. Do not create another session or retry
      // an already exhausted DELETE just because receipt storage failed.
      try { await output.write(report); persisted = true; } catch { /* Safe stdout remains authoritative. */ }
    }
  } catch {
    // The only uncaught operation above is the pre-work checkpoint. No live work ran.
    report = { ...report, attempted, outcome: attempted ? 'incomplete' : 'not-run', errorCode: 'output-checkpoint' };
  } finally {
    try { await output.close(); }
    catch { report = { ...report, attempted, outcome: attempted ? 'incomplete' : 'not-run', errorCode: 'output-close' }; persisted = false; }
  }
  return { report, persisted };
}
