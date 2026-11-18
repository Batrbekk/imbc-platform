import { randomBytes } from 'node:crypto';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { MARKER_KIND, markerPath, OPERATOR_COUNT, PROFILE_COUNT, profilePrefix, USER_COUNT, validBuildConfig } from './contract.mjs';

function syntheticBin(row) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const prefix = '2999' + String(row * 100 + attempt).padStart(7, '0');
    const digits = [...prefix].map(Number);
    const checksum = offset => digits.reduce((sum, digit, i) => sum + digit * ((i + offset) % 11 + 1), 0) % 11;
    const first = checksum(0), last = first === 10 ? checksum(2) : first;
    if (last !== 10) return prefix + last;
  }
  throw new Error('Could not generate the synthetic fixture.');
}

try {
  const [destination, buildSha, configSha256] = process.argv.slice(2);
  if (process.argv.length !== 5 || !validBuildConfig(buildSha, configSha256) ||
    !destination || !isAbsolute(destination) || resolve(destination) !== destination ||
    await realpath(dirname(destination)) !== dirname(destination))
    throw new Error('Supply a new absolute private directory, the build Git SHA and configuration SHA-256.');
  await mkdir(destination, { mode: 0o700 });
  const cohort = randomBytes(6).toString('hex');
  const profiles = Array.from({ length: PROFILE_COUNT }, (_, i) => ({
    legalName: profilePrefix(cohort) + ' ' + String(i + 1).padStart(4, '0'),
    syntheticBin: syntheticBin(i + 1),
  }));
  const accounts = Array.from({ length: USER_COUNT }, (_, i) => {
    const role = i < OPERATOR_COUNT ? 'operator' : 'manufacturer';
    return {
      role, email: `${role}-${String(i + 1).padStart(3, '0')}@nfr07-${cohort}.local`,
      ...(role === 'manufacturer' ? { ownsSyntheticBin: profiles[i - OPERATOR_COUNT].syntheticBin } : {}),
    };
  });
  const write = (name, value) => writeFile(join(destination, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  await write('seed-plan.json', { cohort, buildSha, configSha256, profiles, accounts });
  await write('marker.json', { kind: MARKER_KIND, cohort, buildSha, configSha256, profiles: PROFILE_COUNT, users: USER_COUNT });
  console.log('Wrote the synthetic seed plan and marker. Serve the marker only at ' + markerPath(cohort) + '.');
} catch (error) {
  console.error(error?.code ? 'Could not create a new private fixture directory.' : error.message);
  process.exitCode = 1;
}
