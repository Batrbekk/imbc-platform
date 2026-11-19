import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { OPERATOR_COUNT, PROFILE_COUNT, profilePrefix, USER_COUNT, validBuildConfig } from './contract.mjs';

const MAX_PLAN_BYTES = 256 * 1024;
const fields = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const invalid = () => new Error('Invalid canonical synthetic NFR-07 seed plan.');

function syntheticBin(row) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const prefix = '2999' + String(row * 100 + attempt).padStart(7, '0');
    const digits = [...prefix].map(Number);
    const checksum = offset => digits.reduce((sum, digit, i) => sum + digit * ((i + offset) % 11 + 1), 0) % 11;
    const first = checksum(0), last = first === 10 ? checksum(2) : first;
    if (last !== 10) return prefix + last;
  }
  throw invalid();
}

export function createSeedPlan(cohort, buildSha, configSha256) {
  if (typeof cohort !== 'string' || !/^[a-f0-9]{12}$/.test(cohort) || !validBuildConfig(buildSha, configSha256))
    throw invalid();
  const profiles = Array.from({ length: PROFILE_COUNT }, (_, i) => ({
    legalName: profilePrefix(cohort) + ' ' + String(i + 1).padStart(4, '0'), syntheticBin: syntheticBin(i + 1),
  }));
  const accounts = Array.from({ length: USER_COUNT }, (_, i) => {
    const role = i < OPERATOR_COUNT ? 'operator' : 'manufacturer';
    return {
      role, email: `${role}-${String(i + 1).padStart(3, '0')}@nfr07-${cohort}.local`,
      ...(role === 'manufacturer' ? { ownsSyntheticBin: profiles[i - OPERATOR_COUNT].syntheticBin } : {}),
    };
  });
  return { cohort, buildSha, configSha256, profiles, accounts };
}

export function validateSeedPlan(value) {
  if (!fields(value, ['cohort', 'buildSha', 'configSha256', 'profiles', 'accounts'])) throw invalid();
  const expected = createSeedPlan(value.cohort, value.buildSha, value.configSha256);
  for (const key of ['profiles', 'accounts']) {
    if (!Array.isArray(value[key]) || value[key].length !== expected[key].length) throw invalid();
    for (const [i, reference] of expected[key].entries()) {
      const keys = Object.keys(reference), row = value[key][i];
      if (!fields(row, keys) || keys.some(field => row[field] !== reference[field])) throw invalid();
    }
  }
  return expected;
}

/** Only read regular owner-only files in a canonical private directory. Never surface input or OS paths on failure. */
export function readSeedPlan(path) {
  let fd;
  try {
    if (typeof path !== 'string' || !isAbsolute(path) || realpathSync(path) !== path) throw invalid();
    const parent = lstatSync(dirname(path));
    if (!parent.isDirectory() || (parent.mode & 0o777) !== 0o700 || parent.uid !== process.getuid?.()) throw invalid();
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const meta = fstatSync(fd);
    if (!meta.isFile() || (meta.mode & 0o777) !== 0o600 || meta.uid !== process.getuid?.() || meta.size > MAX_PLAN_BYTES)
      throw invalid();
    const buffer = Buffer.alloc(meta.size + 1);
    let read = 0;
    while (read < buffer.length) {
      const count = readSync(fd, buffer, read, buffer.length - read, null);
      if (!count) break;
      read += count;
    }
    if (read !== meta.size) throw invalid();
    const bytes = buffer.subarray(0, read);
    const plan = validateSeedPlan(JSON.parse(bytes.toString('utf8')));
    if (!bytes.equals(Buffer.from(JSON.stringify(plan, null, 2) + '\n'))) throw invalid();
    return { plan, sha256: createHash('sha256').update(bytes).digest('hex') };
  } catch {
    throw invalid();
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function pilotCount(value = '10') {
  if (typeof value !== 'string' || !/^(?:1[0-9]|20)$/.test(value)) throw new Error('NFR-07 pilot requires 10 to 20 profiles.');
  return Number(value);
}

/** Match every visible page against the exact profile IDs and names created by this run. */
export async function verifyCatalogCohort(expected, search, verifyCompany) {
  const pageSize = 100;
  const expectedCount = expected.size;
  if (!Number.isSafeInteger(expectedCount) || expectedCount < 1 || expectedCount > PROFILE_COUNT)
    throw new Error('Invalid synthetic catalog size.');
  const seen = new Set();
  for (let page = 1; page <= Math.ceil(expectedCount / pageSize); page++) {
    const response = await search(page, pageSize);
    const remaining = expectedCount - (page - 1) * pageSize;
    if (response.contractVersion !== 2 || response.view !== 'public' ||
        response.total !== expectedCount || response.page !== page || response.pageSize !== pageSize ||
        !Array.isArray(response.items) || response.items.length !== Math.min(pageSize, remaining))
      throw new Error('Synthetic catalog page does not match the cohort.');
    for (const item of response.items) {
      const profile = expected.get(item.profileId);
      if (!profile || seen.has(item.profileId) || item.nameRu !== profile.legalName || item.bin !== profile.syntheticBin)
        throw new Error('Synthetic catalog profile does not match the cohort.');
      seen.add(item.profileId);
      if (!(await verifyCompany(item.profileId))) throw new Error('Synthetic catalog company is not fully verified.');
    }
  }
  if (seen.size !== expectedCount) throw new Error('Synthetic catalog is incomplete.');
  return seen.size;
}

/** This is the public detail payload, independent of the search row. Bind two stable seeded item identities as well as values. */
export function matchesSeededCompany(card,id,profile,links) {
  const v=card?.verifiedSections, main=v?.main_information, products=v?.products?.lines;
  if (!profile || !links || typeof links.siteId!=='string' || typeof links.lineId!=='string') return false;
  return card.contractVersion===2 && card.view==='public' && card.profileId===id && card.bin===profile.syntheticBin &&
    card.nameRu===profile.legalName && card.legalName===profile.legalName && main?.legalInformation?.legalName===profile.legalName &&
    Array.isArray(main.sites) && main.sites.some(x=>x.identityId===links.siteId && x.address==='Factory street' && x.city==='Almaty') &&
    Array.isArray(products) && products.some(x=>x.identityId===links.lineId && x.nameEn==='Widget' && x.nameRu==='Изделие' && x.tnVedCode==='0012345678');
}
