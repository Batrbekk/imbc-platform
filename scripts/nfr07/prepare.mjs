import { randomBytes } from 'node:crypto';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { MARKER_KIND, markerPath, PROFILE_COUNT, USER_COUNT, validBuildConfig } from './contract.mjs';
import { createSeedPlan } from './seed-plan.mjs';

try {
  const [destination, buildSha, configSha256] = process.argv.slice(2);
  if (process.argv.length !== 5 || !validBuildConfig(buildSha, configSha256) ||
    !destination || !isAbsolute(destination) || resolve(destination) !== destination ||
    await realpath(dirname(destination)) !== dirname(destination))
    throw new Error('Supply a new absolute private directory, the build Git SHA and configuration SHA-256.');
  await mkdir(destination, { mode: 0o700 });
  const cohort = randomBytes(6).toString('hex');
  const write = (name, value) => writeFile(join(destination, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  await write('seed-plan.json', createSeedPlan(cohort, buildSha, configSha256));
  await write('marker.json', { kind: MARKER_KIND, cohort, buildSha, configSha256, profiles: PROFILE_COUNT, users: USER_COUNT });
  console.log('Wrote the synthetic seed plan and marker. Serve the marker only at ' + markerPath(cohort) + '.');
} catch (error) {
  console.error(error?.code ? 'Could not create a new private fixture directory.' : error.message);
  process.exitCode = 1;
}
