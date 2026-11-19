import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { lstat } from 'node:fs/promises';
import { context, hash, need, Refusal, blank, prepare } from './core.mjs';
import { directory, readPrivate, atomic, reserve, absent } from './files.mjs';
import { commitPrepared } from './admission.mjs';
import { browserDriver } from './browser.mjs';
const usage = 'node scripts/nfr07/session-preparer/cli.mjs --check-only DIR | --confirm-disposable enroll|collect DIR';
const parse = (b) => {
  try {
    return JSON.parse(b.toString('utf8'));
  } catch {
    throw new Refusal('malformed-private-json');
  }
};
async function inputs(dir) {
  const [i, p, r, c, m] = await Promise.all(
    ['session-intent.json', 'seed-plan.json', 'session-roster.json', 'conditions.json', 'marker.json'].map((n) =>
      readPrivate(dir, n),
    ),
  );
  const intent = parse(i);
  need(hash(p) === intent.planSha256 && hash(r) === intent.rosterSha256, 'private-roster-or-plan-hash');
  const ctx = context(intent, parse(p), parse(r), c);
  need((await import('../contract.mjs')).markerMatches(parse(m), intent), 'local-marker-mismatch');
  return ctx;
}
export async function main(args) {
  if (args.length === 1 && args[0] === '--help') {
    console.log(usage);
    return;
  }
  const check = args.length === 2 && args[0] === '--check-only';
  need(
    check || (args.length === 3 && args[0] === '--confirm-disposable' && ['enroll', 'collect'].includes(args[1])),
    'explicit-disposable-opt-in-required',
  );
  need(process.versions.node.split('.')[0] === '26', 'node-26-required');
  const path = await directory(args.at(-1));
  // Use the actual directory as cwd so renaming a path component cannot redirect reads, lock, or publication.
  const st = await lstat(path);
  process.chdir(path);
  const anchored = await lstat('.');
  need(
    anchored.dev === st.dev &&
      anchored.ino === st.ino &&
      anchored.uid === process.getuid() &&
      (anchored.mode & 0o777) === 0o700,
    'private-directory-changed',
  );
  const dir = '.';
  const c = await inputs(dir);
  if (check) {
    console.log('Offline input check passed. No account, browser, mailbox or load was contacted.');
    return;
  }
  need(
    ![
      'DEBUG',
      'PWDEBUG',
      'NODE_DEBUG',
      'NODE_PATH',
      'NODE_DEBUG_NATIVE',
      'NODE_OPTIONS',
      'NODE_V8_COVERAGE',
      'SSLKEYLOGFILE',
      'NODE_TLS_REJECT_UNAUTHORIZED',
      'PLAYWRIGHT_BROWSERS_PATH',
      'HTTP_PROXY',
      'HTTPS_PROXY',
      'ALL_PROXY',
      'http_proxy',
      'https_proxy',
      'all_proxy',
    ].some((x) => process.env[x]),
    'unsafe-process-environment',
  );
  need(typeof process.getuid === 'function' && process.getuid() !== 0, 'unprivileged-run-required');
  process.umask(0o077);
  const release = await reserve(dir);
  let driver = null,
    signalSeen = false,
    complete = false,
    browserAttempted = false,
    result;
  const interrupted = () => {
    signalSeen = true;
    void driver?.close().catch(() => {});
  };
  for (const n of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(n, interrupted);
  try {
    need(
      (await absent(dir, 'fixture.json')) && (await absent(dir, 'session-commit.json')),
      'destination-already-exists',
    );
    let s = (await absent(dir, 'session-state.json')) ? blank(c) : parse(await readPrivate(dir, 'session-state.json'));
    const n = () => {
      need(!signalSeen, 'interrupted-reconcile-first');
      return Date.now();
    };
    // Validate journal/phase before any browser. Browser launch gets per-attempt local marker checks.
    let acquiring;
    const live = async () => {
      n();
      browserAttempted = true;
      driver ??= await (acquiring ??= browserDriver(c));
      n();
      return driver;
    };
    const endpoint = {};
    for (const key of ['markers', 'enroll', 'collect', 'recheck'])
      endpoint[key] = async (...v) => (await live())[key](...v);
    endpoint.close = async () => {
      if (driver) await driver.close();
    };
    result = await prepare({
      phase: args[1],
      c,
      s,
      driver: endpoint,
      producerLock: release.id,
      commit: () => commitPrepared(dir, release),
      now: n,
      save: async (v) => {
        await release.held();
        return atomic(dir, 'session-state.json', v, false);
      },
      publish: async (v) => {
        n();
        await release.held();
        return await atomic(dir, 'fixture.json', v, true);
      },
    });
    await endpoint.close();
    n();
    complete = true;
  } finally {
    try {
      if (driver) await driver.close();
    } finally {
      for (const n of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.removeListener(n, interrupted);
      // If a browser/credential dispatch or filesystem commit is ambiguous, an operator reconciles the private
      // reservation and tenant. No automatic retry. A quota pause is a completed safe boundary.
      if ((complete || !browserAttempted) && !signalSeen) await release();
    }
  }
  if (result.status === 'sealed') {
    const at = Date.now();
    need(at >= result.verifiedToUnixMs && at < result.useBeforeUnixMs, 'published-fixture-expired-before-handoff');
  }
  console.log(JSON.stringify(result));
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((e) => {
    const why =
      e instanceof Refusal
        ? e.code.replaceAll('-', ' ')
        : 'private input, local browser, mailbox, or filesystem check failed';
    console.error(
      'Preparation stopped: ' + why + '. No retry is automatic. Check the private reservation and disposable tenant.',
    );
    process.exitCode = 1;
  });
}
