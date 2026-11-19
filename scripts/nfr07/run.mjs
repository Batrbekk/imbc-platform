import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, lstat, mkdtemp, open, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUN_TIMEOUT_MS, validateFixture } from './contract.mjs';
import { completedReport } from './evidence.mjs';
import { Refusal } from './session-preparer/core.mjs';
import { preparedAdmission, refusePreparedManual } from './session-preparer/admission.mjs';
import { writeFixturePdf } from './fixture-pdf.mjs';

const usage = 'node scripts/nfr07/run.mjs --confirm-disposable --fixture /private/.../fixture.json --k6 /absolute/k6 [--mode browser-companion] [--manual-fixture]';

async function privateFixture(path) {
  if (!isAbsolute(path) || (await realpath(path)) !== path) throw new Error('Use the absolute non-symlink path to the fixture.');
  const parent = await lstat(dirname(path));
  const uid = process.getuid();
  if (!parent.isDirectory() || (parent.mode & 0o777) !== 0o700 || parent.uid !== uid)
    throw new Error('Use a dedicated fixture directory owned by you with permissions 0700.');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const st = await file.stat();
    if (!st.isFile() || (st.mode & 0o777) !== 0o600 || st.uid !== uid || st.size > 128 * 1024)
      throw new Error('Use a fixture file owned by you with permissions 0600 and at most 128 KiB.');
    // A malformed private JSON file must not be printed by Node's built-in parser error.
    let input;
    try { input = JSON.parse(await file.readFile('utf8')); }
    catch { throw new Error('Could not parse private fixture JSON.'); }
    return validateFixture(input);
  } finally { await file.close(); }
}

async function readMeasurement(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 16 * 1024) throw new Error('Missing or oversized load summary.');
    try { return JSON.parse(await file.readFile('utf8')); }
    catch { throw new Error('Invalid load summary JSON.'); }
  } finally { await file.close(); }
}

function flags(args) {
  let confirmed = false, manual = false;
  const parsed = new Map();
  for (let i = 0; i < args.length; i++) {
    const name = args[i];
    if (name === '--confirm-disposable' && !confirmed) confirmed = true;
    else if (name === '--manual-fixture' && !manual) manual = true;
    else if (['--fixture', '--k6', '--mode'].includes(name) && !parsed.has(name) && args[i + 1] && !args[i + 1].startsWith('--'))
      parsed.set(name, args[++i]);
    else throw new Error('Invalid or duplicate runner argument.');
  }
  const mode = parsed.get('--mode') ?? 'http', binary = parsed.get('--k6'), fixturePath = parsed.get('--fixture');
  if (!confirmed || !['http', 'browser-companion'].includes(mode) || !fixturePath || !binary || !isAbsolute(binary))
    throw new Error('Explicit disposable opt-in, private fixture and absolute k6 binary are required.');
  return { mode, binary, fixturePath, manual };
}

async function run() {
  if (process.argv.slice(2).join(' ') === '--help') { console.log(usage); return; }
  const { mode, binary, fixturePath, manual } = flags(process.argv.slice(2));
  if (manual) await refusePreparedManual(dirname(fixturePath));
  const prepared = manual ? null : await preparedAdmission(fixturePath);
  try {
    const fixture = prepared ? prepared.fixture : await privateFixture(fixturePath);
    return await runLoad({ fixture, binary, mode, prepared, fixturePath });
  } finally { if (prepared) await prepared.release(); }
}
async function runLoad({ fixture, binary, mode, prepared, fixturePath }) {
  await access(binary, constants.X_OK);
  const temporary = await mkdtemp(join(await realpath(tmpdir()), 'imbc-nfr07-'));
  try {
    const fixtureCopy = join(temporary, 'fixture.json');
    const pdfPath = join(temporary, 'synthetic.pdf');
    const configPath = join(temporary, 'k6.json');
    const measurementPath = join(temporary, 'measurement.json');
    await writeFile(fixtureCopy, JSON.stringify(fixture), { mode: 0o600, flag: 'wx' });
    await writeFile(configPath, '{}', { mode: 0o600, flag: 'wx' });
    if (mode === 'http') await writeFixturePdf(pdfPath);
    const entry = fileURLToPath(new URL('./load.k6.js', import.meta.url));
    // No caller-provided flags, proxy variables, connection secrets, exporters, or k6 cloud telemetry.
    if (prepared) await prepared.admit(); else await refusePreparedManual(dirname(fixturePath));
    const fromUnixMs = Date.now();
    if (prepared) prepared.attestTime();
    const child = spawn(binary, ['run', '--quiet', '--config', configPath, entry], {
      stdio: ['ignore', 'ignore', 'inherit'],
      env: {
        PATH: '/usr/bin:/bin', NO_PROXY: '*', K6_NO_USAGE_REPORT: 'true',
        IMBC_NFR07_CONFIRMED: 'synthetic-disposable-v2', IMBC_NFR07_MODE: mode,
        IMBC_NFR07_FIXTURE: fixtureCopy, IMBC_NFR07_PDF: pdfPath, IMBC_NFR07_RESULT: measurementPath,
      },
    });
    let stopped = false;
    const stop = signal => { stopped = true; child.kill(signal); };
    const interrupt = () => stop('SIGINT');
    const terminate = () => stop('SIGTERM');
    const deadline = setTimeout(() => stop('SIGKILL'), RUN_TIMEOUT_MS);
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', terminate);
    try {
      const status = await new Promise(resolve => {
        child.once('error', () => resolve({ code: 1 }));
        child.once('close', (code, signal) => resolve({ code, signal }));
      });
      const untilUnixMs = Date.now();
      if (stopped || status.code !== 0 || status.signal) {
        console.error('Local k6 run did not complete successfully. No measurement report was published.');
        process.exitCode = status.code || 1;
        return;
      }
      const report = completedReport(await readMeasurement(measurementPath), { ...fixture, mode }, { fromUnixMs, untilUnixMs });
      // Publish only after successful k6 exit and proof that the measurements reached the required boundary.
      console.log(JSON.stringify(report, null, 2));
    } finally {
      clearTimeout(deadline);
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

run().catch(error => {
  const message = error instanceof Refusal ? 'Prepared handoff refused: ' + error.code.replaceAll('-', ' ') + '.'
    : error?.code || error instanceof SyntaxError ? 'Unable to read the private fixture or start the local runner.' : error?.message;
  console.error(message || 'Local NFR-07 runner failed.');
  console.error(usage);
  process.exitCode = 1;
});
