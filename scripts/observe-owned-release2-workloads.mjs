import { setTimeout as pause } from 'node:timers/promises';

const digest = /^[a-f0-9]{64}$/;
const roles = ['api', 'worker'];
const manifest = 'sha256:6a4bad10eb11477787b51bb2d5ad2e3646fece537d7ad0ccba6aa2659a615f50';
const config = 'sha256:9a110dc3d5ca2709780f4af5a20858d32e3a4a8b59e74f3f6abd996f53e61410';
const source = 'e8f16925196e149220a3f7dca6e7421767c68ff6';
function need(x, stage) { if (!x) throw new Error('owned Release 2 workload refused: ' + stage); }
function ip4(value) {
  return typeof value === 'string' && /^([0-9]{1,3}\.){3}[0-9]{1,3}$/.test(value) &&
    value.split('.').every(o => String(Number(o)) === o && Number(o) <= 255);
}

// Inspect actual IPs and roles as exposed by the lease-owned daemon. Never
// let caller-supplied IPs substitute for the current container/network state.
export async function inspectExactR2Workloads({ g, runtime, inspectOwned, attestNetwork }) {
  need(/^[0-9a-f]{32}$/.test(g?.nonce ?? '') && g.ownedPrivateCluster === true && g.disposable === true &&
    g.isolated === true && g.noExternalDelivery === true, 'fixture');
  const network = 'r1upgrade_' + g.nonce.slice(0, 16);
  const db = 'imbc_r2_upgrade_' + g.nonce.slice(0, 16);
  need(g.database === db && digest.test(runtime?.api) && digest.test(runtime?.worker) &&
    runtime.api !== runtime.worker && digest.test(runtime.networkId), 'runtime-binding');
  const net = await attestNetwork(network);
  need(net?.name === network && net.id === runtime.networkId && net.internal === true &&
    net.leaseNonce === g.nonce && net.driver === 'bridge' && net.disposable === true, 'network');
  const ips = {};
  for (const role of roles) {
    const cid = runtime[role];
    const row = await inspectOwned(cid);
    const ns = row?.NetworkSettings?.Networks;
    const hc = row?.HostConfig;
    const c = row?.Config;
    need(row?.Id === cid && (row.Image === manifest || row.Image === config) &&
      c?.Labels?.['org.opencontainers.image.revision'] === source && c.Labels['imbc.lab.phase'] === 'e8' &&
      c.Labels['imbc.lab.nonce'] === g.nonce && c.Labels['imbc.lab.service'] === role &&
      row.State?.Running === true && row.State?.Health?.Status === 'healthy' &&
      hc?.Privileged === false && Object.keys(hc.PortBindings ?? {}).length === 0 &&
      ns && Object.keys(ns).length === 1 && ns[network]?.NetworkID === net.id && ip4(ns[network].IPAddress), 'actual-container');
    const environment = new Map();
    for (const value of c.Env ?? []) {
      const i = value.indexOf('=');
      need(i > 0 && !environment.has(value.slice(0, i)), 'installed-environment');
      environment.set(value.slice(0, i), value.slice(i + 1));
    }
    let uri;
    try { uri = new URL(environment.get('DATABASE_URL')); } catch { need(false, 'database-route'); }
    need(['postgres:', 'postgresql:'].includes(uri.protocol) && uri.username === 'imbc_app' && uri.password &&
      uri.hostname === 'postgres' && uri.port === '5432' && uri.pathname === '/' + db && !uri.search && !uri.hash &&
      environment.get('PROCESS_ROLE') === role && environment.get('PGBOSS_SCHEMA') === 'pgboss' &&
      environment.get('SMTP_URL') === 'smtp://mailpit:1025' && !environment.get('ADATA_API_TOKEN'), 'installed-environment');
    ips[role] = ns[network].IPAddress;
    if (runtime.ips) need(runtime.ips[role] === ips[role], 'supplied-ip-disagrees');
  }
  need(ips.api !== ips.worker, 'distinct-role-ips');
  return { api: runtime.api, worker: runtime.worker, networkId: net.id, ips };
}

// A queue connection can idle out after 10s and refresh on a 60s schedule.
// Use fresh READ COMMITTED samples. An API-ready response or the CJS probe's
// independent socket cannot satisfy this test of the real pg-boss sessions.
export async function observeExactR2Queues({ g, runtime, inspectOwned, attestNetwork, withOwner, timeoutMs = 65000 }) {
  need(Number.isSafeInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= 65000, 'sample-budget');
  const before = await inspectExactR2Workloads({ g, runtime, inspectOwned, attestNetwork });
  need(/^[1-9][0-9]{0,9}$/.test(g.databaseOid ?? '') && /^[1-9][0-9]{15,23}$/.test(g.systemIdentifier ?? ''), 'database-identity');
  const result = await withOwner(g, async client => {
    const { rows: [binding], rowCount } = await client.query(`SELECT current_database() AS db,
      d.oid::text AS oid, shobj_description(d.oid,'pg_database') AS marker,
      (SELECT system_identifier::text FROM pg_control_system()) AS system_id
      FROM pg_database d WHERE d.datname = current_database()`);
    need(rowCount === 1 && binding.db === g.database && binding.oid === g.databaseOid &&
      binding.system_id === g.systemIdentifier && binding.marker === 'imbc:r1-upgrade-fixture:' + g.nonce, 'database-identity');
    const deadline = performance.now() + timeoutMs;
    const observed = new Set();
    let samples = 0;
    for (;;) {
      let open = false;
      let rows;
      try {
        await client.query('BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY');
        open = true;
        await client.query("SET LOCAL statement_timeout = '2000ms'");
        await client.query('SELECT pg_stat_clear_snapshot()');
        ({ rows } = await client.query(`SELECT usename, application_name AS app, host(client_addr) AS ip
          FROM pg_stat_activity WHERE datname = current_database() AND client_addr IN ($1::inet, $2::inet)`,
        [before.ips.api, before.ips.worker]));
      } finally { if (open) await client.query('ROLLBACK'); }
      samples++;
      for (const { usename, app, ip } of rows) {
        const role = ip === before.ips.api ? 'api' : ip === before.ips.worker ? 'worker' : null;
        need(role && usename === 'imbc_app' && app !== `imbc-${role === 'api' ? 'worker' : 'api'}-queue`, 'actual-connection');
        if (app === `imbc-${role}-queue`) observed.add(role);
      }
      if (observed.size === 2) return { apiQueueAsRestrictedRole: true,
        workerQueueAsRestrictedRole: true, distinctObservedAddresses: true, samples };
      const left = deadline - performance.now();
      need(left > 0, 'queue-observation-timeout');
      await pause(Math.min(600, left));
    }
  });
  // Re-attest after sampling to detect a replacement container/address.
  await inspectExactR2Workloads({ g, runtime: before, inspectOwned, attestNetwork });
  return result;
}
