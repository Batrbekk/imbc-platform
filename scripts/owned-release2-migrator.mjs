// Commands for single-use migration jobs in an already attested disposable
// nested engine. The owner supplies fenced Docker I/O and a durable journal.
// There is no CLI, default socket, or automatic retry.
const id = /^[0-9a-f]{64}$/;
const digest = /^sha256:[0-9a-f]{64}$/;
const emulator = '/dev/.buildkit_qemu_emulator';
const emulatorSha256 = 'dddfd008b8f70ff5d8d582318620b433f070457ba42f1a1b70865ff3011aea13';
const phases = {
  source38: ['r1', 'source', ['--until', '0037_operator_cooperation']],
  source44: ['r1', 'source', []],
  demo44: ['r1', 'source', []],
  clone44: ['r1', 'clone', []],
  clone61: ['e8', 'clone', []],
  replay61: ['e8', 'clone', []],
};

function insist(value) {
  if (!value) throw new Error('owned migration job refused');
}

function same(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function ownedMigrationAdapter({ nonce, engine, journal, exactImages, ownerEnv }) {
  insist(typeof nonce === 'string' && /^[0-9a-f]{32}$/.test(nonce));
  const prefix = '/tmp/r1upgrade-' + nonce;
  const networkName = 'r1upgrade_' + nonce.slice(0, 16);
  const clone = 'imbc_r2_upgrade_' + nonce.slice(0, 16);
  const emulatorSource = prefix + '/qemu';
  const stagedJobs = new Map();
  const requested = new Set();

  async function boundMetadata(spec) {
    const expected = Object.hasOwn(phases, spec.phase) && phases[spec.phase];
    insist(expected && spec.nonce === nonce && spec.networkName === networkName &&
      spec.family === expected[0] && spec.database === (expected[1] === 'source' ? 'imbc' : clone) &&
      spec.dbRole === 'imbc' && spec.appRole === 'imbc_app' && spec.workdir === '/app' && spec.user === 'node');
    const pin = exactImages[spec.family];
    const isEmulated = spec.family === 'e8';
    insist(pin && digest.test(pin.manifest) && digest.test(pin.config) &&
      pin.config === spec.config && pin.source === spec.source &&
      pin.arch === (isEmulated ? 'amd64' : 'arm64') && spec.arch === pin.arch &&
      same(spec.entrypoint, [...(isEmulated ? [emulator] : []), '/sbin/tini', '--']) &&
      same(spec.cmd, ['node', spec.phase === 'demo44' ? 'dist/database/seed.js' : 'dist/database/migrate.js', ...expected[2]]));
    const bound = await engine.assertQualified({ nonce, networkName, pin, emulatorSource: isEmulated ? emulatorSource : undefined });
    insist(bound.isolatedOwnedEngine === true && bound.outerEngineNotTarget === true &&
      bound.ownedInternalNetwork === true && bound.privatePostgresOnly === true && bound.freshAttempt === true &&
      bound.nonce === nonce && bound.networkName === networkName && id.test(bound.networkId) && bound.imageBytesValidated === true &&
      bound.importedManifest === pin.manifest && bound.importedConfig === pin.config &&
      bound.importedRevision === pin.source && bound.importedArch === pin.arch);
    if (isEmulated) insist(bound.innerEmulatorSource === emulatorSource && bound.emulatorSha256 === emulatorSha256);
    return { ...bound };
  }

  async function createStopped(spec) {
    spec = Object.freeze({ ...spec, entrypoint: Object.freeze([...spec.entrypoint]), cmd: Object.freeze([...spec.cmd]) });
    const bound = await boundMetadata(spec);
    insist(!requested.has(spec.phase));
    requested.add(spec.phase);
    const isEmulated = spec.family === 'e8';
    const envFile = prefix + '/owner-' + spec.database + '.env';
    // A transport-specific attestation: owned file, private mode, exact DB and
    // only the database and app-role envs. Never put the values in argv.
    insist(await ownerEnv.assertExact({ envFile, database: spec.database, role: 'imbc', appRole: 'imbc_app' }) === true);
    const name = 'imbc-upgrade-' + nonce + '-' + spec.phase;
    let confirmedId;
    const committedId = await journal.dispatch('create-' + spec.phase, async () => {
      const result = await engine.command([
        'container', 'create', '--pull', 'never', '--name', name,
        '--label', 'imbc.lab.nonce=' + nonce, '--label', 'imbc.lab.phase=' + spec.phase,
        '--restart', 'no', '--network', networkName, '--user', 'node', '--workdir', '/app',
        '--platform', 'linux/' + spec.arch, '--env-file', envFile,
        '--log-driver', 'none', '--entrypoint', spec.entrypoint[0],
        ...(isEmulated ? ['--mount', `type=bind,source=${emulatorSource},target=${emulator},readonly`] : []),
        bound.importedManifest, ...spec.entrypoint.slice(1), ...spec.cmd,
      ], { timeoutMs: 45000 });
      // Docker CLI's successful response is exactly one full ID with newline.
      insist(typeof result === 'string' && /^[0-9a-f]{64}\n$/.test(result));
      const cid = result.slice(0, -1);
      const row = await engine.inspect(cid);
      const observed = await boundMetadata(spec);
      const networks = row.NetworkSettings?.Networks ?? {};
      insist(row.Id === cid && row.Name === '/' + name && row.State?.Status === 'created' &&
        (row.Image === bound.importedManifest || row.Image === bound.importedConfig) &&
        row.Config?.Labels?.['imbc.lab.nonce'] === nonce && row.Config?.Labels?.['imbc.lab.phase'] === spec.phase &&
        row.HostConfig?.NetworkMode === networkName && Object.keys(networks).length === 1 &&
        Object.hasOwn(networks, networkName) && ['', bound.networkId].includes(networks[networkName].NetworkID) &&
        observed.networkId === bound.networkId);
      assertConfig(row, spec);
      confirmedId = cid;
      return cid;
    });
    insist(id.test(committedId) && committedId === confirmedId && !stagedJobs.has(committedId));
    stagedJobs.set(committedId, { spec, bound, name, inspectReturned: false, starting: false, started: false });
    return committedId;
  }

  function assertConfig(row, spec) {
    const config = row.Config;
    const hc = row.HostConfig;
    const mounts = row.Mounts ?? [];
    insist(config?.Labels?.['org.opencontainers.image.revision'] === spec.source &&
      config.User === 'node' && config.WorkingDir === '/app' &&
      same(config.Entrypoint, [spec.entrypoint[0]]) && same(config.Cmd, [...spec.entrypoint.slice(1), ...spec.cmd]) &&
      hc?.NetworkMode === networkName && hc.Privileged === false && !hc.PidMode && hc.IpcMode !== 'host' &&
      Object.keys(hc.PortBindings ?? {}).length === 0 && hc.LogConfig?.Type === 'none' &&
      (!hc.Devices || hc.Devices.length === 0) && (!hc.CapAdd || hc.CapAdd.length === 0) &&
      ['no', ''].includes(hc.RestartPolicy?.Name));
    if (spec.family === 'r1') insist(mounts.length === 0);
    else insist(mounts.length === 1 && mounts[0].Type === 'bind' && mounts[0].Source === emulatorSource &&
      mounts[0].Destination === emulator && mounts[0].RW === false);
    const env = new Map();
    insist(Array.isArray(config.Env));
    for (const line of config.Env) {
      const at = line.indexOf('=');
      const key = line.slice(0, at);
      insist(at > 0 && !env.has(key) &&
        ['NODE_ENV', 'PATH', 'NODE_VERSION', 'YARN_VERSION', 'DATABASE_URL', 'DB_APP_ROLE', 'TZ', 'PGTZ', 'LANG'].includes(key));
      env.set(key, line.slice(at + 1));
    }
    let db;
    try { db = new URL(env.get('DATABASE_URL')); } catch { insist(false); }
    insist(env.get('DB_APP_ROLE') === 'imbc_app' && env.get('NODE_ENV') === 'production' &&
      (!env.has('TZ') || env.get('TZ') === 'UTC') && (!env.has('PGTZ') || env.get('PGTZ') === 'UTC') &&
      ['postgres:', 'postgresql:'].includes(db.protocol) && db.username === 'imbc' && db.password &&
      db.hostname === 'postgres' && db.port === '5432' && db.pathname === '/' + spec.database && !db.search && !db.hash);
  }

  async function inspect(cid) {
    const job = stagedJobs.get(cid);
    insist(id.test(cid) && job);
    const fresh = await boundMetadata(job.spec);
    insist(fresh.networkId === job.bound.networkId && fresh.importedManifest === job.bound.importedManifest);
    const row = await engine.inspect(cid);
    const networks = row.NetworkSettings?.Networks ?? {};
    insist(row.Id === cid && row.Name === '/' + job.name &&
      (row.Image === fresh.importedManifest || row.Image === fresh.importedConfig) &&
      Object.keys(networks).length === 1 && Object.hasOwn(networks, networkName) &&
      ['', fresh.networkId].includes(networks[networkName].NetworkID) &&
      row.Config?.Labels?.['imbc.lab.nonce'] === nonce && row.Config?.Labels?.['imbc.lab.phase'] === job.spec.phase);
    assertConfig(row, job.spec);
    if (!job.started) insist(row.State?.Status === 'created');
    job.inspectReturned = true;
    return row;
  }

  async function startAndWait(cid) {
    const job = stagedJobs.get(cid);
    insist(job?.inspectReturned && !job.starting && !job.started);
    job.starting = true;
    await inspect(cid);
    job.started = true;
    await journal.dispatch('start-' + job.spec.phase, async () => {
      const started = await engine.command(['container', 'start', cid], { timeoutMs: 65000 });
      insist(started === cid + '\n');
      const waited = await engine.command(['container', 'wait', cid], { timeoutMs: 360000 });
      const row = await inspect(cid);
      insist(waited === '0\n' && row.State?.Status === 'exited' && row.State?.ExitCode === 0 &&
        row.State?.OOMKilled === false && !row.State?.Error);
      return cid;
    });
  }

  return { boundMetadata, createStopped, inspect, startAndWait };
}
