import { get } from 'node:http';
import { isAbsolute } from 'node:path';

// This is the readiness probe for the separate page BFF, which can connect to
// the renderer's inbound socket. The renderer itself may not initiate connections.
const port = Number(process.env.PORT);
const socketPath = process.env.TECHNICAL_REQUIREMENTS_RENDERER_SOCKET;
if (!Number.isInteger(port) || port < 1 || port > 65535 || !socketPath || !isAbsolute(socketPath)) {
  process.exit(1);
}

function check(target, path, expected) {
  return new Promise((resolve) => {
    const req = get({ ...target, path, agent: false, signal: AbortSignal.timeout(2500) }, (response) => {
      response.on('error', () => resolve(false));
      resolve(response.statusCode === expected);
      response.destroy();
    });
    req.once('error', () => resolve(false));
  });
}

const ready = await Promise.all([
  check({ hostname: '127.0.0.1', port }, '/api/health/ready', 200),
  check({ socketPath }, '/ready', 204),
]);
process.exitCode = ready.every(Boolean) ? 0 : 1;
