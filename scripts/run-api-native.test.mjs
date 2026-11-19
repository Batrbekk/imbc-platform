import test from "node:test";
import assert from "node:assert/strict";
import {
  readFileSync,
  cpSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  validateSuiteManifest,
  verifyFixtureBundle,
  runNative,
  runNativeChild,
} from "./run-api-native.mjs";
test("optional NFR-07 seed modes require a separate, verified plan before Docker is touched", { skip: !/^v26\./.test(process.version) }, async () => {
  await assert.rejects(runNative({ nfr07SeedPilot: "/not/opened", phase: "unit_only" }), /must run alone/);
  await assert.rejects(runNative({ pilotCount: "10" }), /requires a private canonical plan/);
  await assert.rejects(runNative({ nfr07SeedPilot: "/not/opened", pilotCount: "2000" }), /10 to 20 profiles/);
  await assert.rejects(runNative({ nfr07SeedPilot: "/not/opened" }), /Invalid canonical synthetic/);
  await assert.rejects(runNative({ phase: "nfr07_seed_pilot" }), /Unknown native phase/);
  await assert.rejects(runNative({ phase: "nfr07_seed_full" }), /Unknown native phase/);
  await assert.rejects(runNative({ nfr07SeedFull: "/not/opened", pilotCount: "20" }), /must run alone/);
  await assert.rejects(runNative({ nfr07SeedFull: "/not/opened", nfr07SeedPilot: "/also/not/opened" }), /must run alone/);
  await assert.rejects(runNative({ nfr07SeedFull: "/not/opened", plan: "/not/opened" }), /must run alone/);
  await assert.rejects(runNative({ nfr07SeedFull: "/not/opened" }), /Invalid canonical synthetic/);
});
test("partition rejects omitted, duplicate and unknown tests", () => {
  assert.deepEqual(
    validateSuiteManifest(
      { version: 1, groups: { unit: ["test/a.test.ts"] } },
      ["test/a.test.ts"],
    ),
    ["test/a.test.ts"],
  );
  for (const groups of [
    { a: ["test/a.test.ts"], b: ["test/a.test.ts"] },
    { a: [] },
    { a: ["test/unknown.test.ts"] },
  ])
    assert.throws(() =>
      validateSuiteManifest({ version: 1, groups }, ["test/a.test.ts"]),
    );
});
test("immutable repo fixtures are available without any external owner path", () => {
  const manifest = verifyFixtureBundle();
  assert.equal(manifest.files.length, 175);
  assert.equal(manifest.transitiveSourceCount, 141);
});
test("corrupt vector refuses before any native resource/reset can be created", () => {
  const root = mkdtempSync(join(tmpdir(), "imbc-fixture-provenance-unit-"));
  try {
    cpSync(
      new URL("../apps/api/test/fixtures/", import.meta.url),
      join(root, "apps/api/test/fixtures"),
      { recursive: true },
    );
    const p = join(
      root,
      "apps/api/test/fixtures/file-cutover-2026-11-16/file33-proof.json",
    );
    const bytes = readFileSync(p);
    bytes[50] ^= 1;
    writeFileSync(p, bytes);
    assert.throws(() => verifyFixtureBundle(root));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a passing phase cannot conceal a later compilation failure without JSON", async () => {
  const root = mkdtempSync(join(tmpdir(), "imbc-native-phase-causal-"));
  try {
    const passingReport = join(root, "passing.json"),
      failedReport = join(root, "compile-failure.json");
    const passing = join(root, "passing.mjs"),
      broken = join(root, "broken.mjs");
    const reportBytes = JSON.stringify({
      success: true,
      numPassedTests: 1,
      numFailedTests: 0,
      numPendingTests: 0,
      numTodoTests: 0,
      testResults: [{}],
    });
    writeFileSync(
      passing,
      `import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(passingReport)},${JSON.stringify(reportBytes)});`,
    );
    writeFileSync(broken, "const = ;");
    const first = await runNativeChild({
      phaseId: "passing",
      args: [passing],
      cwd: root,
      env: { PATH: process.env.PATH },
      log: join(root, "passing.log"),
      report: passingReport,
    });
    assert.equal(first.success, true);
    await assert.rejects(
      runNativeChild({
        phaseId: "compile_failure",
        args: [broken],
        cwd: root,
        env: { PATH: process.env.PATH },
        log: join(root, "compile-failure.log"),
        report: failedReport,
      }),
    );
    const failure = JSON.parse(
      readFileSync(join(root, "compile-failure.log.failure.json")),
    );
    assert.equal(failure.phaseId, "compile_failure");
    assert.deepEqual(failure.command, [process.execPath, broken]);
    assert.equal(failure.reportPath, failedReport);
    assert.equal(failure.reportAvailable, false);
    assert.equal(failure.reportSummary, null);
    assert.equal(failure.child.exitCode, 1);
    assert.equal(failure.child.signal, null);
    assert.equal(readFileSync(passingReport, "utf8"), reportBytes);
    assert.equal(
      JSON.parse(readFileSync(join(root, "passing.log.lifecycle.json")))
        .exitCode,
      0,
    );
    assert.match(
      readFileSync(join(root, "compile-failure.log"), "utf8"),
      /SyntaxError/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
