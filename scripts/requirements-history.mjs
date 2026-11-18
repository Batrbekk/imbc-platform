// Exact immutable history is provenance, never evidence of current test coverage.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, posix } from 'node:path';

export const HISTORY_FILE = 'scripts/requirements-history.json';
// The old scanner remains business-identical. Only these exact fixture dependency/type bindings may differ.
// In particular, helpers and constants before @Injectable() are not a replaceable prefix.
const SCANNER_BINDINGS = [
  {
    before: "import type { FilePurpose, FileRejectionReason } from '@imbc/contracts';",
    after: "import type { FilePurpose, LegacyFileRejectionReason as FileRejectionReason } from '@imbc/contracts';",
    count: 1,
  },
  {
    before: "import { isUuid } from '../common/actor-transaction.js';",
    after: "import { isUuid } from '../../src/common/actor-transaction.js';",
    count: 1,
  },
  {
    before: "import { AuditService } from '../common/audit.service.js';",
    after: "import { AuditService } from '../../src/common/audit.service.js';",
    count: 1,
  },
  {
    before: "import { ENV, type Env } from '../config/env.js';",
    after:
      "import { ENV } from '../../src/config/env.js';\ntype Env = { S3_BUCKET_QUARANTINE: string; S3_BUCKET_FILES: string };",
    count: 1,
  },
  {
    before: "import { DB, type Database } from '../database/database.module.js';",
    after: "import { DB, type Database } from '../../src/database/database.module.js';",
    count: 1,
  },
  {
    before: "import { boundLockWaits } from '../database/lock-waits.js';",
    after: "import { boundLockWaits } from '../../src/database/lock-waits.js';",
    count: 1,
  },
  {
    before: "import { fileObject, fileVersion } from '../database/schema/index.js';",
    after:
      "import { fileObject } from '../../src/database/schema/index.js';\nimport { fileVersion } from './schema.js';",
    count: 1,
  },
  {
    before: "import { QUEUE } from '../infra/infra.module.js';",
    after: "import { QUEUE } from '../../src/infra/infra.module.js';",
    count: 1,
  },
  {
    before: "import { type FileScanJobData, QUEUES } from '../jobs/queues.js';",
    after: "type FileScanJobData = { fileVersionId: string };\nconst QUEUES = { fileScan: 'file-scan' } as const;",
    count: 1,
  },
  {
    before: "import { ANTIVIRUS, type Antivirus } from '../modules/files/antivirus.js';",
    after:
      "const ANTIVIRUS = Symbol('legacy-antivirus');\ninterface Antivirus { scan(body: Readable): Promise<ScanVerdict> }",
    count: 1,
  },
  {
    before: "} from '../modules/files/object-storage.js';",
    after: "} from '../../src/modules/files/object-storage.js';",
    count: 1,
  },
  {
    before: "import type { ScanVerdict } from './clamd.js';",
    after: 'type ScanVerdict = { clean: true } | { clean: false; signature: string };',
    count: 1,
  },
];
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const fail = (message) => {
  throw new Error(`requirements-history: ${message}`);
};
const hex = (value, length) => typeof value === 'string' && new RegExp(`^[a-f0-9]{${length}}$`).test(value);
export function safeHistoryPath(path) {
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    !path.includes('\\') &&
    !path.includes('\0') &&
    !path.includes('%') &&
    !path.includes(':') &&
    !path.startsWith('-') &&
    !path.split('/').some((part) => !part || part === '.' || part === '..') &&
    !path.startsWith('/')
  );
}
function shape(value, required, optional = []) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    required.some((key) => !Object.hasOwn(value, key)) ||
    Object.keys(value).some((key) => !required.includes(key) && !optional.includes(key))
  )
    fail('invalid metadata shape');
}
function pinned(root, pin) {
  shape(pin, ['path', 'sha256']);
  if (!safeHistoryPath(pin.path) || !hex(pin.sha256, 64)) fail('invalid path/SHA pin');
  let bytes;
  try {
    bytes = readFileSync(`${root}/${pin.path}`);
  } catch {
    fail(`${pin.path}: missing pinned evidence`);
  }
  if (sha(bytes) !== pin.sha256) fail(`${pin.path}: SHA mismatch`);
  return bytes;
}
function gitBlob(root, revision, path) {
  if (!hex(revision, 40) || !safeHistoryPath(path)) fail('invalid immutable Git source');
  try {
    return execFileSync('git', ['show', `${revision}:${path}`], {
      cwd: root,
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    fail(`${path}: original Git object unavailable at ${revision}`);
  }
}
function json(bytes) {
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    fail('invalid JSON evidence');
  }
}
function exactSet(actual, expected, label) {
  const a = [...actual].sort();
  const b = [...expected].sort();
  if (new Set(a).size !== a.length || JSON.stringify(a) !== JSON.stringify(b))
    fail(`${label}: members differ from original manifest`);
}
function applyTransforms(original, transforms) {
  if (!Array.isArray(transforms)) fail('invalid transforms');
  let result = original.toString('utf8');
  for (const transform of transforms) {
    shape(transform, ['before', 'after', 'count']);
    if (
      typeof transform.before !== 'string' ||
      !transform.before ||
      typeof transform.after !== 'string' ||
      !Number.isSafeInteger(transform.count) ||
      transform.count < 1 ||
      result.split(transform.before).length - 1 !== transform.count
    )
      fail('transform count mismatch');
    result = result.split(transform.before).join(transform.after);
  }
  return Buffer.from(result);
}

/** Every registered member/evidence is verified, regardless of the current scan selection. */
export function loadRequirementsHistory(root, parseSpecIds, scanReferences) {
  let registry;
  try {
    registry = json(readFileSync(`${root}/${HISTORY_FILE}`));
  } catch (error) {
    fail(error.message);
  }
  shape(registry, ['version', 'specs', 'artifacts'], ['currentSource']);
  if (registry.version !== 1 || !Array.isArray(registry.specs) || !Array.isArray(registry.artifacts))
    fail('unknown registry version');
  const specs = new Map();
  const members = new Map();
  const metadataPaths = new Set([HISTORY_FILE]);
  if (registry.currentSource) {
    const source = registry.currentSource;
    shape(source, ['repository', 'revision', 'spec', 'source']);
    const spec = pinned(root, source.spec);
    const provenance = json(pinned(root, source.source));
    if (
      source.repository !== 'AZhunis/imbc-prototype' ||
      !hex(source.revision, 40) ||
      provenance.repository !== `https://github.com/${source.repository}` ||
      provenance.commit !== source.revision ||
      !provenance.files?.some((r) => r.localPath === posix.basename(source.spec.path) && r.sha256 === sha(spec))
    )
      fail('current specification provenance mismatch');
    metadataPaths.add(source.source.path);
  }
  for (const source of registry.specs) {
    shape(source, ['id', 'repository', 'revision', 'spec', 'source', 'codeRevision']);
    if (
      typeof source.id !== 'string' ||
      !source.id ||
      specs.has(source.id) ||
      source.repository !== 'AZhunis/imbc-prototype' ||
      !hex(source.revision, 40)
    )
      fail('invalid specification source');
    const spec = pinned(root, source.spec);
    const sourceJson = json(pinned(root, source.source));
    if (
      !((sourceJson.repository === source.repository &&
      sourceJson.revision === source.revision &&
      sourceJson.sha256?.[posix.basename(source.spec.path)] === source.spec.sha256) ||
      (sourceJson.repository === `https://github.com/${source.repository}` &&
      sourceJson.commit === source.revision && Array.isArray(sourceJson.files) &&
      sourceJson.files.filter((r) => r.localPath === posix.basename(source.spec.path) && r.sha256 === sha(spec)).length === 1))
    )
      fail('specification source revision/SHA mismatch');
    if (
      !gitBlob(root, source.codeRevision, source.spec.path).equals(spec) ||
      !gitBlob(root, source.codeRevision, source.source.path).equals(readFileSync(`${root}/${source.source.path}`))
    )
      fail('specification original Git bytes mismatch');
    const ids = new Set(parseSpecIds(spec.toString('utf8')));
    if (!ids.size || [...specs.values()].some((s) => s.path === source.spec.path))
      fail('empty/duplicate historical specification');
    specs.set(source.id, {
      path: source.spec.path,
      revision: source.revision,
      ids,
    });
    metadataPaths.add(source.source.path);
  }
  const artifactIds = new Set();
  for (const artifact of registry.artifacts) {
    shape(
      artifact,
      ['id', 'kind', 'specId', 'codeRevision', 'manifest', 'members'],
      ['archive', 'unresolvedBaseline', 'evidence', 'originals'],
    );
    if (
      typeof artifact.id !== 'string' ||
      artifactIds.has(artifact.id) ||
      !specs.has(artifact.specId) ||
      !Array.isArray(artifact.members)
    )
      fail('invalid artifact source');
    artifactIds.add(artifact.id);
    const manifest = json(pinned(root, artifact.manifest));
    metadataPaths.add(artifact.manifest.path);
    const evidence = (artifact.evidence ?? []).map((pin) => {
      metadataPaths.add(pin.path);
      return json(pinned(root, pin));
    });
    let expected;
    let baseline = {};
    if (artifact.kind === 'archive-originals') {
      if (
        artifact.archive ||
        artifact.originals ||
        artifact.unresolvedBaseline ||
        evidence.length !== 2 ||
        !Array.isArray(manifest.files)
      )
        fail('invalid archive provenance');
      expected = manifest.files.map((r) => ({
        path: r.suggestedRootPath,
        originalPath: `apps/api/test/${posix.basename(r.path).replace(/\.original$/, '')}`,
        originalSHA256: r.originalSHA256,
        sha256: r.originalSHA256,
      }));
      for (const row of manifest.files) {
        if (
          evidence[0].some((r) => r.archive === row.path && r.originalSha256 !== row.originalSHA256) ||
          !evidence[1].files?.some(
            (r) =>
              r.path === expected.find((x) => x.path === row.suggestedRootPath).originalPath &&
              r.originalSHA256 === row.originalSHA256,
          )
        )
          fail('archive original promotion/source mapping mismatch');
      }
    } else if (artifact.kind === 'source-closure') {
      if (
        artifact.evidence ||
        artifact.originals ||
        manifest.gitBase !== artifact.codeRevision ||
        !Array.isArray(manifest.files) ||
        manifest.count !== manifest.files.length
      )
        fail('invalid source closure provenance');
      const archive = pinned(root, artifact.archive);
      metadataPaths.add(artifact.archive.path);
      if (manifest.originalArchiveSHA256 !== sha(archive)) fail('original tar manifest mismatch');
      const rawBaseline = pinned(root, artifact.unresolvedBaseline);
      metadataPaths.add(artifact.unresolvedBaseline.path);
      if (!gitBlob(root, artifact.codeRevision, 'scripts/requirements-baseline.json').equals(rawBaseline))
        fail('unresolved numbering baseline source mismatch');
      baseline = json(rawBaseline);
      expected = manifest.files.map((r) => ({
        path: `${posix.dirname(artifact.manifest.path)}/${r.path}`,
        originalPath: r.path,
        originalSHA256: r.originalSHA256,
        sha256: r.runtimeSHA256,
        onlyTransform: r.onlyTransform,
      }));
    } else if (artifact.kind === 'scanner-runtime') {
      if (
        artifact.evidence ||
        artifact.archive ||
        artifact.unresolvedBaseline ||
        !Array.isArray(artifact.originals) ||
        !Array.isArray(manifest.files) ||
        artifact.members.length !== 1
      )
        fail('invalid scanner provenance');
      exactSet(
        artifact.originals.map((r) => r.originalPath),
        manifest.files.map((r) => r.path),
        'scanner originals',
      );
      for (const original of artifact.originals) {
        shape(original, ['path', 'sha256', 'originalPath']);
        const row = manifest.files.find((r) => r.path === original.originalPath);
        if (
          original.sha256 !== row.sha256 ||
          !gitBlob(root, artifact.codeRevision, original.originalPath).equals(
            pinned(root, { path: original.path, sha256: original.sha256 }),
          )
        )
          fail('scanner original bytes mismatch');
      }
      const original = manifest.files.find((r) => r.path === 'apps/api/src/worker/file-scan.job.ts');
      if (!original) fail('scanner manifest lacks exact original worker');
      expected = [
        {
          path: 'apps/api/test/legacy-scan-runtime/file-scan.job.ts',
          originalPath: original.path,
          originalSHA256: original.sha256,
          sha256: artifact.members[0].sha256,
        },
      ];
    } else fail('unknown artifact kind');
    exactSet(
      artifact.members.map((r) => r.path),
      expected.map((r) => r.path),
      artifact.id,
    );
    for (const member of artifact.members) {
      shape(member, ['path', 'sha256', 'originalPath', 'originalSHA256', 'transforms']);
      const row = expected.find((r) => r.path === member.path);
      if (
        members.has(member.path) ||
        member.originalPath !== row.originalPath ||
        member.originalSHA256 !== row.originalSHA256 ||
        member.sha256 !== row.sha256
      )
        fail('member original mapping mismatch');
      const original = gitBlob(root, artifact.codeRevision, member.originalPath);
      if (sha(original) !== member.originalSHA256) fail('original Git SHA mismatch');
      if (artifact.kind === 'source-closure') {
        let tar;
        try {
          tar = execFileSync('tar', ['-xOf', `${root}/${artifact.archive.path}`, '--', member.originalPath], {
            maxBuffer: 32 * 1024 * 1024,
            stdio: ['ignore', 'pipe', 'ignore'],
          });
        } catch {
          fail('original tar member unavailable');
        }
        if (!original.equals(tar)) fail('original tar member/Git mismatch');
        if (row.onlyTransform === null && member.transforms.length) fail('unapproved closure transform');
        if (row.onlyTransform !== null && row.onlyTransform !== '@imbc/contracts → exact private legacy index')
          fail('unknown closure transform');
        for (const t of member.transforms) {
          const target = posix.relative(
            posix.dirname(member.path),
            `${posix.dirname(artifact.manifest.path)}/packages/contracts/src/index.js`,
          );
          if (!/^(['"])@imbc\/contracts\1$/.test(t.before) || t.after !== `${t.before[0]}${target}${t.before[0]}`)
            fail('closure transform is not exact private import rebinding');
        }
      }
      const runtime = pinned(root, {
        path: member.path,
        sha256: member.sha256,
      });
      if (artifact.kind === 'scanner-runtime') {
        if (
          !Array.isArray(member.transforms) ||
          member.transforms.length !== SCANNER_BINDINGS.length ||
          member.transforms.some(
            (transform, index) =>
              !transform ||
              transform.before !== SCANNER_BINDINGS[index].before ||
              transform.after !== SCANNER_BINDINGS[index].after ||
              transform.count !== SCANNER_BINDINGS[index].count,
          )
        )
          fail('scanner transform is not exact approved dependency/type rebinding');
      }
      if (!applyTransforms(original, member.transforms).equals(runtime))
        fail('original/runtime exact transform mismatch');
      const spec = specs.get(artifact.specId);
      const scanned = scanReferences(runtime.toString('utf8'));
      if (scanned.issues.length) fail('unresolved historical notation');
      const historical = scanned.refs.map((ref) => ({
        ...ref,
        file: member.path,
        artifact: artifact.id,
        revision: spec.revision,
        originalPath: member.originalPath,
        unresolved: !spec.ids.has(ref.id),
      }));
      const counts = {};
      for (const r of historical.filter((r) => r.unresolved)) counts[r.id] = (counts[r.id] ?? 0) + 1;
      for (const [id, count] of Object.entries(counts))
        if (artifact.kind !== 'source-closure' || count !== baseline[member.originalPath]?.[id])
          fail('historical unknown ID lacks exact original ceiling evidence');
      members.set(member.path, historical);
    }
  }
  return { members, specs, metadataPaths };
}

/** Only a local pinned spec citation qualifies an individual historical occurrence. */
export function historicalCitations(text, file, history) {
  const refs = [];
  const issues = [];
  const cleaned = text.replace(/\[([A-Z]+-\d{2})\]\(([^\s)]+)\)/g, (whole, id, target, offset) => {
    const [path, anchor, extra] = target.split('#');
    const resolved = posix.normalize(posix.join(posix.dirname(file), path));
    const spec = [...history.specs.values()].find((source) => source.path === resolved);
    const line = text.slice(0, offset).split('\n').length;
    if (!spec) return whole;
    if (
      extra !== undefined ||
      anchor !== id.toLowerCase() ||
      !safeHistoryPath(resolved) ||
      target.includes('%') ||
      target.includes('\\') ||
      !spec.ids.has(id)
    ) {
      issues.push({
        file,
        line,
        message: 'invalid source-qualified historical citation',
      });
      return whole;
    }
    refs.push({
      id,
      line,
      file,
      revision: spec.revision,
      source: spec.path,
      unresolved: false,
    });
    return whole.replace(/[^\n]/g, ' ');
  });
  return { cleaned, refs, issues };
}
