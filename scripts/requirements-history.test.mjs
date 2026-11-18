import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { loadRequirementsHistory, historicalCitations, safeHistoryPath } from './requirements-history.mjs';
import { collectReferences, parseSpecIds, scanReferences, formatBaseline } from './check-requirements.mjs';
const roots = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));
const script = join(dirname(fileURLToPath(import.meta.url)), 'check-requirements.mjs');
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'imbc-requirements-history-test-'));
  roots.push(root);
  const put = (path, value) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n');
  };
  const pin = (path) => ({
    path,
    sha256: digest(readFileSync(join(root, path))),
  });
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  git('init', '-q');
  const specPath = 'docs/analyst/old/spec.md';
  put(specPath, '- **GEN-01.** Old first.\n- **DATA-07.** Old malware requirement.\n');
  put('docs/analyst/old/source.json', {
    repository: 'AZhunis/imbc-prototype',
    revision: 'a'.repeat(40),
    sha256: { 'spec.md': pin(specPath).sha256 },
  });
  put('apps/api/test/original.test.ts', '// GEN-01, DATA-07\n');
  put('apps/api/src/old.ts', "import { old } from '@imbc/contracts';\n// GEN-01, DATA-07, GEN-99\n");
  const scannerOriginalPrefix = readFileSync(
    join(dirname(script), '../legacy-source-before-cutover/apps/api/src/worker/file-scan.job.ts'),
    'utf8',
  ).split('/**')[0];
  const scannerRuntimePrefix = readFileSync(
    join(dirname(script), '../apps/api/test/legacy-scan-runtime/file-scan.job.ts'),
    'utf8',
  ).split('/**')[0];
  const scannerBindings = JSON.parse(
    readFileSync(join(dirname(script), 'requirements-history.json'), 'utf8'),
  ).artifacts.find((artifact) => artifact.kind === 'scanner-runtime').members[0].transforms;
  const scannerTail =
    'export const SCAN_STALE_MS = 15 * 60_000;\n' +
    "export function rejectionReasonFor(signature: string) { return signature === 'encrypted' ? 'encrypted' : 'malware'; }\n" +
    '@Injectable()\nclass Old { /* GEN-01, DATA-07 */ }\n';
  put('apps/api/src/worker/file-scan.job.ts', scannerOriginalPrefix + scannerTail);
  put('scripts/requirements-baseline.json', formatBaseline({ 'apps/api/src/old.ts': { 'GEN-99': 1 } }));
  git('add', 'docs', 'apps', 'scripts');
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@imbc.local',
    'commit',
    '-qm',
    'immutable synthetic old source',
  );
  const revision = git('rev-parse', 'HEAD');
  const original = (path) => readFileSync(join(root, path), 'utf8');
  const archivePath = 'apps/api/test/legacy-file-tests/original.test.ts.original';
  put(archivePath, original('apps/api/test/original.test.ts'));
  put('scripts/promotion.json', {
    files: [
      {
        path: 'archive/original.test.ts.original',
        originalSHA256: pin(archivePath).sha256,
        suggestedRootPath: archivePath,
      },
    ],
  });
  put('scripts/mapping.json', [
    {
      archive: 'archive/original.test.ts.original',
      originalSha256: pin(archivePath).sha256,
    },
  ]);
  put('scripts/owned.json', {
    files: [
      {
        path: 'apps/api/test/original.test.ts',
        originalSHA256: pin(archivePath).sha256,
      },
    ],
  });
  const closure = 'apps/api/test/support/old';
  const old = original('apps/api/src/old.ts');
  const runtime = old.replace("'@imbc/contracts'", "'../../../packages/contracts/src/index.js'");
  put(closure + '/apps/api/src/old.ts', runtime);
  execFileSync('tar', ['-cf', join(root, closure, 'original.tar'), 'apps/api/src/old.ts'], { cwd: root });
  const oldHash = digest(old);
  const runtimeHash = digest(runtime);
  put(closure + '/manifest.json', {
    gitBase: revision,
    count: 1,
    originalArchiveSHA256: pin(closure + '/original.tar').sha256,
    files: [
      {
        path: 'apps/api/src/old.ts',
        originalSHA256: oldHash,
        runtimeSHA256: runtimeHash,
        onlyTransform: '@imbc/contracts → exact private legacy index',
      },
    ],
  });
  put('scripts/old-baseline.json', readFileSync(join(root, 'scripts/requirements-baseline.json'), 'utf8'));
  const workerPath = 'apps/api/src/worker/file-scan.job.ts';
  const worker = original(workerPath);
  put('legacy-source-before-cutover/' + workerPath, worker);
  put('scripts/scanner.json', {
    files: [{ path: workerPath, sha256: digest(worker) }],
  });
  const workerRuntime = scannerRuntimePrefix + scannerTail;
  const workerRuntimePath = 'apps/api/test/legacy-scan-runtime/file-scan.job.ts';
  put(workerRuntimePath, workerRuntime);
  const member = (path, originalPath, transforms = []) => ({
    ...pin(path),
    originalPath,
    originalSHA256: digest(original(originalPath)),
    transforms,
  });
  const registry = {
    version: 1,
    specs: [
      {
        id: 'old',
        repository: 'AZhunis/imbc-prototype',
        revision: 'a'.repeat(40),
        spec: pin(specPath),
        source: pin('docs/analyst/old/source.json'),
        codeRevision: revision,
      },
    ],
    artifacts: [
      {
        id: 'archive',
        kind: 'archive-originals',
        specId: 'old',
        codeRevision: revision,
        manifest: pin('scripts/promotion.json'),
        evidence: [pin('scripts/mapping.json'), pin('scripts/owned.json')],
        members: [member(archivePath, 'apps/api/test/original.test.ts')],
      },
      {
        id: 'closure',
        kind: 'source-closure',
        specId: 'old',
        codeRevision: revision,
        manifest: pin(closure + '/manifest.json'),
        archive: pin(closure + '/original.tar'),
        unresolvedBaseline: pin('scripts/old-baseline.json'),
        members: [
          member(closure + '/apps/api/src/old.ts', 'apps/api/src/old.ts', [
            {
              before: "'@imbc/contracts'",
              after: "'../../../packages/contracts/src/index.js'",
              count: 1,
            },
          ]),
        ],
      },
      {
        id: 'scanner',
        kind: 'scanner-runtime',
        specId: 'old',
        codeRevision: revision,
        manifest: pin('scripts/scanner.json'),
        originals: [
          {
            ...pin('legacy-source-before-cutover/' + workerPath),
            originalPath: workerPath,
          },
        ],
        members: [member(workerRuntimePath, workerPath, scannerBindings)],
      },
    ],
  };
  // Current source differs; archive data is checked against committed original source, not current files.
  put(
    'spec.md',
    '- **GEN-01.** Current first.\n- **GEN-02.** Current second.\n- **DATA-06.** Current format requirement.\n',
  );
  put('apps/api/test/original.test.ts', '// GEN-02\n');
  put('apps/api/src/old.ts', '// GEN-02\n');
  put(workerPath, '// GEN-02\n');
  put('scripts/requirements-baseline.json', '{}\n');
  put('scripts/requirements-history.json', registry);
  git('add', 'apps', 'scripts');
  return {
    root,
    put,
    pin,
    registry,
    archivePath,
    closure,
    workerRuntimePath,
    save: () => put('scripts/requirements-history.json', registry),
    load: () => loadRequirementsHistory(root, parseSpecIds, scanReferences),
    cli: (...args) =>
      spawnSync(process.execPath, [script, '--spec', 'spec.md', ...args], {
        cwd: root,
        encoding: 'utf8',
      }),
  };
}

test('actual Git CLI separates exact historical refs, current report and unresolved inherited numbering', () => {
  const f = fixture();
  const h = f.load();
  assert.equal(h.members.size, 3);
  assert.equal([...h.members.values()].flat().length, 7);
  const collected = collectReferences(
    f.root,
    [f.archivePath, f.closure + '/apps/api/src/old.ts', f.workerRuntimePath, 'apps/api/test/original.test.ts'],
    undefined,
    h,
  );
  assert.equal(collected.historicalRefs.length, 7);
  assert.deepEqual(
    collected.historicalRefs.filter((r) => r.unresolved).map((r) => [r.id, r.originalPath]),
    [['GEN-99', 'apps/api/src/old.ts']],
  );
  assert.deepEqual([...collected.refs.keys()], ['apps/api/test/original.test.ts']);
  const run = f.cli('--report');
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /История UNRESOLVED .*GEN-99/);
  assert.match(run.stdout, /\| GEN-01 \| — \| — \|/);
  assert.doesNotMatch(run.stdout.split('Отчёт:')[1], /legacy-file-tests|legacy-scan-runtime|support\/old/);
});

function currentFormatHistoricalFixture() {
  const f = fixture();
  const source = f.registry.specs[0];
  const provenance = {
    repository: `https://github.com/${source.repository}`,
    commit: source.revision,
    files: [{ localPath: 'spec.md', sha256: source.spec.sha256 }],
  };
  f.put(source.source.path, provenance);
  execFileSync('git', ['add', source.source.path], { cwd: f.root });
  execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@imbc.local',
    'commit', '--only', '-qm', 'pin current-format synthetic provenance', '--', source.source.path],
    { cwd: f.root, stdio: ['ignore', 'pipe', 'ignore'] });
  source.codeRevision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: f.root, encoding: 'utf8' }).trim();
  source.source = f.pin(source.source.path);
  f.save();
  return { f, source, provenance };
}

test('current-format historical provenance requires exact original Git bytes and a unique local spec SHA', () => {
  const { f } = currentFormatHistoricalFixture();
  const history = f.load();
  assert.equal(history.members.size, 3);
  assert.equal([...history.members.values()].flat().length, 7);
});

for (const [label, mutate] of [
  ['repository', (p) => { p.repository = 'https://github.com/foreign/spec'; }],
  ['revision', (p) => { p.commit = 'b'.repeat(40); }],
  ['spec SHA', (p) => { p.files[0].sha256 = 'c'.repeat(64); }],
  ['duplicate matching local spec', (p) => { p.files.push({ ...p.files[0] }); }],
]) {
  test(`current-format historical provenance rejects ${label} even with a refreshed metadata pin`, () => {
    const { f, source, provenance } = currentFormatHistoricalFixture();
    mutate(provenance);
    f.put(source.source.path, provenance);
    source.source = f.pin(source.source.path);
    f.save();
    assert.throws(() => f.load(), /specification source revision\/SHA mismatch/);
  });
}

test('matching current-format provenance cannot replace original Git evidence', () => {
  const { f, source, provenance } = currentFormatHistoricalFixture();
  provenance.context = 'uncommitted replacement';
  f.put(source.source.path, provenance);
  source.source = f.pin(source.source.path);
  f.save();
  assert.throws(() => f.load(), /specification original Git bytes mismatch/);
});

for (const [name, mutation] of [
  [
    'missing registered member even when untracked',
    (f) => {
      unlinkSync(join(f.root, f.archivePath));
    },
  ],
  ['runtime byte drift', (f) => f.put(f.workerRuntimePath, 'changed')],
  ['original tar drift', (f) => f.put(f.closure + '/original.tar', 'changed')],
  ['manifest drift', (f) => f.put('scripts/promotion.json', '{}')],
  ['old spec drift', (f) => f.put('docs/analyst/old/spec.md', '- **GEN-01.** changed\n')],
  [
    'source revision drift',
    (f) => {
      f.registry.specs[0].revision = 'b'.repeat(40);
      f.save();
    },
  ],
  [
    'unknown registry version',
    (f) => {
      f.registry.version = 2;
      f.save();
    },
  ],
  [
    'unknown metadata field',
    (f) => {
      f.registry.skipDirectory = 'apps/api/test/';
      f.save();
    },
  ],
  [
    'unavailable Git revision',
    (f) => {
      f.registry.artifacts[0].codeRevision = 'c'.repeat(40);
      f.save();
    },
  ],
  [
    'transform count drift',
    (f) => {
      f.registry.artifacts[1].members[0].transforms[0].count = 2;
      f.save();
    },
  ],
  [
    'runtime facts rewritten with repinned member',
    (f) => {
      const p = f.workerRuntimePath;
      f.put(p, 'changed');
      f.registry.artifacts[2].members[0].sha256 = f.pin(p).sha256;
      f.save();
    },
  ],
  [
    'additional archive member outside original manifest',
    (f) => {
      f.registry.artifacts[0].members.push({
        ...f.registry.artifacts[0].members[0],
        path: 'apps/api/test/copied.original',
      });
      f.save();
    },
  ],
  [
    'original-path substitution',
    (f) => {
      f.registry.artifacts[1].members[0].originalPath = 'apps/api/test/original.test.ts';
      f.save();
    },
  ],
  [
    'unknown numbering is not auto-authorized by history',
    (f) => {
      f.put('scripts/old-baseline.json', '{}\n');
      f.registry.artifacts[1].unresolvedBaseline = f.pin('scripts/old-baseline.json');
      f.save();
    },
  ],
])
  test(`history rejects ${name} before any baseline write`, () => {
    const f = fixture();
    const before = readFileSync(join(f.root, 'scripts/requirements-baseline.json'));
    mutation(f);
    assert.throws(f.load, /requirements-history/);
    const run = f.cli('--update-baseline');
    assert.equal(run.status, 1);
    assert.deepEqual(readFileSync(join(f.root, 'scripts/requirements-baseline.json')), before);
  });

test('source citation qualifies only the exact occurrence; plain removed ID and copied archive still fail', () => {
  const f = fixture();
  const h = f.load();
  const file = 'apps/api/test/current.test.ts';
  const link = '[DATA-07](../../../docs/analyst/old/spec.md#data-07)';
  f.put(file, `// ${link}; DATA-07\n// GEN-02\n`);
  const c = collectReferences(f.root, [file], undefined, h);
  assert.equal(c.historicalRefs.length, 1);
  assert.deepEqual(
    c.refs.get(file).map((r) => r.id),
    ['DATA-07', 'GEN-02'],
  );
  f.put(file, `// ${link}\n// GEN-02\n`);
  execFileSync('git', ['add', file], { cwd: f.root });
  assert.equal(f.cli().status, 0);
  f.put('apps/api/test/copied.original', readFileSync(join(f.root, f.archivePath), 'utf8'));
  execFileSync('git', ['add', 'apps/api/test/copied.original'], {
    cwd: f.root,
  });
  const run = f.cli();
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /copied.original:1: DATA-07/);
});

for (const target of [
  '../../../docs/analyst/old/spec.md#data-08',
  '../../../docs/analyst/old/spec.md#data-07#extra',
  '../../../docs/analyst/old/spec.md#DATA-07',
])
  test(`source citation rejects mismatched anchor ${target}`, () => {
    const f = fixture();
    const c = historicalCitations(`// [DATA-07](${target})`, 'apps/api/test/current.ts', f.load());
    assert.equal(c.refs.length, 0);
    assert.equal(c.issues.length, 1);
  });

test('unsafe paths, mixed source revision and arbitrary historical ID cannot waive current checks', () => {
  for (const path of ['../a', '/a', 'a//b', 'a\\b', '-a', 'a/%2e', 'a:b', 'a/./b'])
    assert.equal(safeHistoryPath(path), false);
  const f = fixture();
  const c = historicalCitations(
    '[GEN-99](../../../docs/analyst/old/spec.md#gen-99)',
    'apps/api/test/current.ts',
    f.load(),
  );
  assert.equal(c.refs.length, 0);
  assert.equal(c.issues.length, 1);
});

test('missing history registry fails closed and malformed/noncanonical ceiling is never regenerated', () => {
  const f = fixture();
  unlinkSync(join(f.root, 'scripts/requirements-history.json'));
  assert.equal(f.cli().status, 1);
  f.save();
  for (const baseline of ['{"apps/a.ts": {"GEN-99": 1}}\n', '{not-json\n']) {
    f.put('scripts/requirements-baseline.json', baseline);
    assert.equal(f.cli('--update-baseline').status, 1);
    assert.equal(readFileSync(join(f.root, 'scripts/requirements-baseline.json'), 'utf8'), baseline);
  }
});

test('a syntactically relative import must resolve to the exact private old index', () => {
  const f = fixture();
  f.registry.artifacts[1].members[0].transforms[0].after = "'../../packages/contracts/src/index.js'";
  f.save();
  assert.throws(f.load, /exact private import rebinding/);
});

test('current source metadata and its revision are pinned independently of the old requirements version', () => {
  const f = fixture();
  f.put('docs/analyst/current/SOURCE.json', {
    repository: 'https://github.com/AZhunis/imbc-prototype',
    commit: 'b'.repeat(40),
    files: [{ localPath: 'spec.md', sha256: f.pin('spec.md').sha256 }],
  });
  f.registry.currentSource = {
    repository: 'AZhunis/imbc-prototype',
    revision: 'b'.repeat(40),
    spec: f.pin('spec.md'),
    source: f.pin('docs/analyst/current/SOURCE.json'),
  };
  f.save();
  assert.equal(f.load().members.size, 3);
  f.registry.currentSource.revision = 'c'.repeat(40);
  f.save();
  assert.throws(f.load, /current specification provenance mismatch/);
});

test('verification never mutates the original/runtime/tar/metadata or occurrence text', () => {
  const f = fixture();
  const paths = [
    f.archivePath,
    f.workerRuntimePath,
    f.closure + '/original.tar',
    f.closure + '/manifest.json',
    'scripts/requirements-history.json',
  ];
  const before = paths.map((path) => readFileSync(join(f.root, path)));
  const text = '// [DATA-07](../../../docs/analyst/old/spec.md#data-07); GEN-02';
  historicalCitations(text, 'apps/api/test/current.ts', f.load());
  assert.equal(text, '// [DATA-07](../../../docs/analyst/old/spec.md#data-07); GEN-02');
  assert.deepEqual(
    paths.map((path) => readFileSync(join(f.root, path))),
    before,
  );
});

// Independent real-Git controls preserved from Astra; the new exact recipe rejects changes before ID interpretation.
const root = process.cwd();
const registryPath = 'scripts/requirements-history.json';
const rawRegistry = readFileSync(registryPath);
const originalRegistry = JSON.parse(rawRegistry);
const load = () => loadRequirementsHistory(root, parseSpecIds, scanReferences);
const scannerArtifact = (r) => r.artifacts.find((a) => a.kind === 'scanner-runtime');
function mutated(mutate, check) {
  const r = JSON.parse(rawRegistry);
  const originals = new Map();
  const put = (path, bytes) => {
    if (!originals.has(path)) originals.set(path, readFileSync(path));
    writeFileSync(path, bytes);
  };
  try {
    mutate(r, put);
    writeFileSync(registryPath, JSON.stringify(r, null, 2) + '\n');
    check();
  } finally {
    writeFileSync(registryPath, rawRegistry);
    for (const [path, bytes] of originals) writeFileSync(path, bytes);
  }
}
function scannerMutation(before, after, repin = true) {
  return (r, put) => {
    const m = scannerArtifact(r).members[0];
    const old = readFileSync(m.path, 'utf8');
    assert.equal(old.split(before).length - 1, 1, 'single meaningful fixture replacement');
    const text = old.replace(before, after);
    assert.notEqual(text, old);
    put(m.path, text);
    if (repin) {
      m.sha256 = digest(text);
      if (m.transforms.length === 1) m.transforms[0].after = text.split('@Injectable()')[0];
    }
  };
}
test('full real Git registry preserves original119/556 and adds exact355 pre38 Git members', () => {
  const h = load();
  const oldPaths = new Set(originalRegistry.artifacts
    .filter((a) => !['source6d-pre38', 'source730-schema11'].includes(a.id))
    .flatMap((a) => a.members.map((m) => m.path)));
  const preserved = [...h.members].filter(([path]) => oldPaths.has(path));
  assert.equal(preserved.length, 119);
  assert.equal(preserved.flatMap(([, refs]) => refs).length, 556);
  assert.equal(h.members.size, 474);
  assert.equal(originalRegistry.artifacts.find((a) => a.id === 'source6d-pre38').members.length, 354);
  assert.equal(originalRegistry.artifacts.find((a) => a.id === 'source730-schema11').members.length, 1);
});
test('unchanged SHA refuses a changed scanner business helper', () => {
  mutated(scannerMutation("return 'encrypted';", "return 'malware';", false), () =>
    assert.throws(load, /SHA mismatch/),
  );
});
test('CAUSAL: repinned scanner prefix must not change rejectionReasonFor behavior', () => {
  mutated(scannerMutation("return 'encrypted';", "return 'malware';"), () =>
    assert.throws(load, /requirements-history/),
  );
});
test('CAUSAL: repinned scanner prefix must not change stale-file lifetime', () => {
  mutated(scannerMutation('export const SCAN_STALE_MS = 15 * 60_000;', 'export const SCAN_STALE_MS = 1;'), () =>
    assert.throws(load, /requirements-history/),
  );
});
test('class method change with matching SHA still refuses despite unchanged prefix', () => {
  mutated(
    scannerMutation(
      "if (typeof fileVersionId !== 'string' || !isUuid(fileVersionId)) return 'skipped';",
      "if (typeof fileVersionId !== 'string' || !isUuid(fileVersionId)) return 'passed';",
    ),
    () => assert.throws(load, /original\/runtime exact transform mismatch/),
  );
});
test('missing original Git commit fails regardless of matching runtime SHA', () => {
  mutated(
    (r) => {
      scannerArtifact(r).codeRevision = 'e'.repeat(40);
    },
    () => assert.throws(load, /original Git object unavailable/),
  );
});
test('unknown arbitrary historical number cannot be introduced by repinning prefix', () => {
  mutated(
    scannerMutation('export const SCAN_STALE_MS = 15 * 60_000;', 'export const SCAN_STALE_MS = 15 * 60_000; // GEN-99'),
    () => assert.throws(load, /original\/runtime exact transform mismatch/),
  );
});
test('repinned old requirement definition still must match exact immutable Git blob', () => {
  mutated(
    (r, put) => {
      const s = r.specs[0];
      const b = readFileSync(s.spec.path, 'utf8') + '\n<!-- altered fact -->\n';
      put(s.spec.path, b);
      s.spec.sha256 = digest(b);
      const provenance = JSON.parse(readFileSync(s.source.path, 'utf8'));
      provenance.sha256[s.spec.path.split('/').at(-1)] = s.spec.sha256;
      const x = JSON.stringify(provenance);
      put(s.source.path, x);
      s.source.sha256 = digest(x);
    },
    () => assert.throws(load, /specification original Git bytes mismatch/),
  );
});
test('source citation removes only cited occurrence while adjacent removed and valid current IDs remain', () => {
  const h = load();
  const f = 'apps/api/test/current-astra.ts';
  const c = historicalCitations(
    '// [DATA-07](../../../docs/analyst/2026-11-13/specification-v1.4.md#data-07); DATA-07; GEN-01',
    f,
    h,
  );
  assert.equal(c.refs.length, 1);
  assert.equal(c.issues.length, 0);
  assert.deepEqual(
    scanReferences(c.cleaned).refs.map((x) => x.id),
    ['DATA-07', 'GEN-01'],
  );
});
test('source citations reject anchor case and refuse an absent old definition', () => {
  const h = load();
  const f = 'apps/api/test/current-astra.ts';
  for (const [id, anchor] of [
    ['DATA-07', 'DATA-07'],
    ['GEN-99', 'gen-99'],
  ]) {
    const c = historicalCitations(`// [${id}](../../../docs/analyst/2026-11-13/specification-v1.4.md#${anchor})`, f, h);
    assert.equal(c.refs.length, 0);
    assert.equal(c.issues.length, 1);
  }
});
test('frozen metadata restores exactly after hostile controls', () => {
  assert.deepEqual(readFileSync(registryPath), rawRegistry);
  const a = scannerArtifact(originalRegistry);
  assert.equal(digest(readFileSync(a.members[0].path)), a.members[0].sha256);
  assert.equal(load().members.size, 474);
});

for (const [name, change] of [
  [
    'complete pre-decorator prefix is not an allowed recipe',
    (f, member) => {
      const before = readFileSync(
        join(f.root, 'legacy-source-before-cutover/apps/api/src/worker/file-scan.job.ts'),
        'utf8',
      );
      const after = readFileSync(join(f.root, f.workerRuntimePath), 'utf8');
      member.transforms = [
        { before: before.split('@Injectable()')[0], after: after.split('@Injectable()')[0], count: 1 },
      ];
    },
  ],
  [
    'queue name cannot change through a repinned dependency binding',
    (f, member) => {
      const binding = member.transforms.find((item) => item.after.includes('const QUEUES ='));
      const before = binding.after;
      binding.after = before.replace("fileScan: 'file-scan'", "fileScan: 'different-queue'");
      const runtime = readFileSync(join(f.root, f.workerRuntimePath), 'utf8');
      assert.equal(runtime.split(before).length - 1, 1);
      f.put(f.workerRuntimePath, runtime.replace(before, binding.after));
      member.sha256 = f.pin(f.workerRuntimePath).sha256;
    },
  ],
  [
    'dependency provider identity is fixed even when runtime and metadata agree',
    (f, member) => {
      const binding = member.transforms.find((item) => item.after.includes("Symbol('legacy-antivirus')"));
      const before = binding.after;
      binding.after = before.replace("Symbol('legacy-antivirus')", "Symbol('different-provider')");
      const runtime = readFileSync(join(f.root, f.workerRuntimePath), 'utf8');
      f.put(f.workerRuntimePath, runtime.replace(before, binding.after));
      member.sha256 = f.pin(f.workerRuntimePath).sha256;
    },
  ],
  [
    'schema dependency cannot be redirected by matching runtime and metadata',
    (f, member) => {
      const binding = member.transforms.find((item) => item.after.includes("from './schema.js'"));
      const before = binding.after;
      binding.after = before.replace("from './schema.js'", "from './different-schema.js'");
      const runtime = readFileSync(join(f.root, f.workerRuntimePath), 'utf8');
      f.put(f.workerRuntimePath, runtime.replace(before, binding.after));
      member.sha256 = f.pin(f.workerRuntimePath).sha256;
    },
  ],
  [
    'an omitted approved binding fails before interpreting the scanner',
    (_f, member) => {
      member.transforms.pop();
    },
  ],
  [
    'a duplicated approved binding fails before interpreting the scanner',
    (_f, member) => {
      member.transforms[1] = { ...member.transforms[0] };
    },
  ],
  [
    'recipe order is fixed for the approved scanner adapter',
    (_f, member) => {
      [member.transforms[0], member.transforms[1]] = [member.transforms[1], member.transforms[0]];
    },
  ],
]) {
  test(name, () => {
    const f = fixture();
    const member = f.registry.artifacts.find((item) => item.kind === 'scanner-runtime').members[0];
    assert.equal(member.transforms.length, 12);
    change(f, member);
    f.save();
    assert.throws(f.load, /scanner transform is not exact approved dependency\/type rebinding/);
  });
}
