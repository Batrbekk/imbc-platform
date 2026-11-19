import { Duplex } from 'node:stream';

// The parent must fence the nested engine and independently bind the exact
// postgres CID, image, network, and volume before handing out this transport.
// A PG socket is never opened or forwarded on the host by this module.
const hex = /^[a-f0-9]{64}$/;
const pgArgs = Object.freeze(['/bin/busybox', 'nc', '127.0.0.1', '5432']);
function requirePrivate(ok, stage) { if (!ok) throw new Error('owned PostgreSQL refused: ' + stage); }

async function boundClose(promise, ms) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('owned PostgreSQL closure unconfirmed')), ms);
    })]);
  } finally { clearTimeout(timer); }
}

export function openOwnedUpgradePostgres({ nonce, endpoint, ownerPassword, Client, io }) {
  requirePrivate(/^[a-f0-9]{32}$/.test(nonce ?? '') && /^[a-f0-9]{48}$/.test(ownerPassword ?? '') &&
    typeof Client === 'function', 'fixture-input');
  const expected = Object.freeze({ ...endpoint });
  const network = 'r1upgrade_' + nonce.slice(0, 16);
  const clone = 'imbc_r2_upgrade_' + nonce.slice(0, 16);
  requirePrivate(hex.test(expected.cid) && hex.test(expected.networkId) && hex.test(expected.volumeIdentitySha256) &&
    expected.imageManifest === 'sha256:7ee67556528c88a95421a2c4d46698f306e6004233dae7f3a9e8325c8dab24ae' &&
    expected.imageConfig === 'sha256:bc06ed2188a33388c6952bc58b9ce06dac389bbded2d70101c7c138218900f2f', 'pg18-pin');
  let active = false;
  let unresolved = false;

  async function withClient(database, fn) {
    requirePrivate(!active && !unresolved && typeof fn === 'function' && ['postgres', 'imbc', clone].includes(database), 'single-use-connection');
    active = true;
    let client, stream, session, execId;
    let stage = 'inspect-owned-postgres';
    let result;
    let accepted = false;
    let asyncError = false;
    let closing = false;
    try {
      const inspected = await io.inspectEndpoint(expected.cid);
      requirePrivate(inspected?.cid === expected.cid && inspected.leaseNonce === nonce &&
        inspected.appService === 'postgres' && inspected.state === 'running' && inspected.healthy === true &&
        inspected.imageManifest === expected.imageManifest && inspected.imageConfig === expected.imageConfig &&
        inspected.internalNetwork === true && inspected.networkName === network && inspected.networkId === expected.networkId &&
        inspected.volumeIdentitySha256 === expected.volumeIdentitySha256 && inspected.noPublishedPorts === true &&
        inspected.localOwnedEngine === true, stage);
      stage = 'open-stdio';
      // If acknowledgement is lost, only reconciliation of the owned lab can
      // declare this connection gone. A second SQL client must not be opened.
      unresolved = true;
      session = await io.openOwnedExec(expected.cid, [...pgArgs]);
      requirePrivate(session?.stdin && session?.stdout && typeof session.waitClosed === 'function' &&
        session.leaseNonce === nonce && session.cid === expected.cid && hex.test(session.execId) &&
        session.engineBindingVerified === true, stage);
      execId = session.execId;
      stream = Duplex.from({ writable: session.stdin, readable: session.stdout });
      stream.on('error', () => { if (!closing) asyncError = true; });
      stream.setNoDelay = () => stream;
      stream.connect = (port, host) => {
        requirePrivate(port === 5432 && host === 'postgres', 'target');
        queueMicrotask(() => { if (!stream.destroyed) stream.emit('connect'); });
        return stream;
      };
      stage = 'authenticate-owned-postgres';
      client = new Client({ stream, host: 'postgres', port: 5432, user: 'imbc', database, password: ownerPassword,
        ssl: false, application_name: 'imbc-r1-r2-owned-owner', connectionTimeoutMillis: 7000,
        statement_timeout: database === 'postgres' ? 95000 : 25000,
        query_timeout: database === 'postgres' ? 100000 : 28000, lock_timeout: 5000 });
      client.on('error', () => { asyncError = true; });
      await client.connect();
      stage = 'postgres-identity';
      const { rows: [r], rowCount } = await client.query(`SELECT current_user AS role, session_user AS session_role,
        current_database() AS db, pg_backend_pid() AS pid, current_setting('server_version_num')::int AS version,
        host(inet_server_addr()) AS ip, inet_server_port() AS port`);
      requirePrivate(rowCount === 1 && r.role === 'imbc' && r.session_role === 'imbc' && r.db === database &&
        r.ip === '127.0.0.1' && r.port === 5432 && r.version >= 180000 && r.version < 190000 &&
        Number.isSafeInteger(r.pid) && r.pid > 0 && r.pid === client.processID, stage);
      stage = 'fixture-sql';
      result = await fn(client);
      stage = 'close-stdio';
      accepted = true;
    } catch {
      throw new Error('owned PostgreSQL refused: ' + stage);
    } finally {
      closing = true;
      try {
        if (client) await boundClose(client.end(), 5000);
        else if (stream) stream.destroy();
        else if (execId) { session.stdin.destroy(); session.stdout.destroy(); }
        if (session && execId) {
          // No child client is reused; exit status must be independently
          // observed by the engine transport, not guessed from EOF.
          const closure = await boundClose(session.waitClosed(6000), 6500);
          requirePrivate(closure?.exited === true && closure.code === 0 && closure.signal === null &&
            closure.execId === execId && closure.cid === expected.cid && closure.leaseNonce === nonce, 'close-stdio');
          unresolved = false;
        }
      } catch {
        stream?.destroy();
        throw new Error('owned PostgreSQL refused: close-stdio');
      } finally { active = false; }
    }
    requirePrivate(accepted && !asyncError && !unresolved, 'private-connection');
    return result;
  }

  const assertGate = g => requirePrivate(g?.nonce === nonce && g.owner === 'imbc' &&
    g.ownedPrivateCluster === true && g.disposable === true && g.isolated === true &&
    (g.database === 'imbc' || g.database === clone), 'database-gate');
  return {
    // Construction evidence is observed, before the first marker is set.
    async bootstrapEvidence() {
      return withClient('imbc', async c => {
        const { rows: [r], rowCount } = await c.query(`SELECT d.oid::text AS oid,
          (SELECT system_identifier::text FROM pg_control_system()) AS system_id,
          pg_get_userbyid(d.datdba) AS owner, shobj_description(d.oid, 'pg_database') AS marker,
          current_setting('TimeZone') AS zone
          FROM pg_database d WHERE d.datname = current_database()`);
        requirePrivate(rowCount === 1 && r.owner === 'imbc' && r.marker === null && r.zone === 'UTC' &&
          /^[1-9][0-9]{0,9}$/.test(r.oid) && /^[1-9][0-9]{15,23}$/.test(r.system_id), 'fresh-owned-database');
        return { databaseOid: r.oid, systemIdentifier: r.system_id, database: 'imbc', owner: 'imbc' };
      });
    },
    withOwner(g, fn) { assertGate(g); return withClient(g.database, fn); },
    withMaintenance(g, fn) { assertGate(g); return withClient('postgres', fn); },
  };
}
