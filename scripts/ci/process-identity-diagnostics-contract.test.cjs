const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const {
  createProcessIdentityDiagnostics,
  WINDOWS_IDENTITY_COMMAND,
  LIMITS
} = require("../../tests/e2e/process-identity-diagnostics.cjs");
const { ownedProcessIds, remainingProcessIds } = require("../../tests/e2e/process-census.cjs");
const typingSource = readFileSync(resolve("tests/e2e/typing-options.spec.ts"), "utf8");
const readCensusSource = typingSource.slice(
  typingSource.indexOf("function readProcessCensus() {"),
  typingSource.indexOf("function recordProcesses() {")
);

const row = (ProcessId, ParentProcessId, CreationTime = "638999999999999991") => ({
  ProcessId,
  ParentProcessId,
  CreationTime
});
const probe = () =>
  createProcessIdentityDiagnostics({ platform: "win32", enabled: "1", observerPid: 999 });
const native = (rows) => JSON.stringify(rows);
function report(diagnostic) {
  let result;
  assert.equal(
    diagnostic.write(
      () => "unused",
      (_path, text) => {
        result = JSON.parse(text);
      }
    ),
    true
  );
  return result;
}

function observeAfterClose(diagnostic, rows, ownedPids) {
  let nativeReads = 0;
  const census = new Function(
    "identityDiagnostics",
    "afterClose",
    "ownedPids",
    "process",
    "execFileSync",
    "remainingProcessIds",
    "WINDOWS_IDENTITY_COMMAND",
    `${readCensusSource.replace(" as const", "")}; return readProcessCensus();`
  )(
    diagnostic,
    true,
    new Set(ownedPids),
    { platform: "win32" },
    (command, args) => {
      nativeReads++;
      assert.equal(command, "powershell.exe");
      assert.deepEqual(args, [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        WINDOWS_IDENTITY_COMMAND
      ]);
      return native(rows);
    },
    remainingProcessIds,
    WINDOWS_IDENTITY_COMMAND
  );
  assert.equal(nativeReads, 1);
  return census;
}

for (const phases of [[], ["functional"], ["after-close"], ["functional", "after-close"]]) {
  test(`final report marks missing expected phases incomplete: ${phases.join(",") || "empty"}`, () => {
    const diagnostic = probe();
    for (const phase of phases) {
      diagnostic.project(native([row(10, 1)]));
      diagnostic.record(phase, phase === "functional" ? [10] : []);
    }
    const output = report(diagnostic);
    const missing = ["functional", "after-close"].filter((phase) => !phases.includes(phase));
    assert.equal(output.incomplete, missing.length > 0);
    assert.deepEqual(output.missingPhases, missing);
  });
}

test("close error survives final report while missing after-close phase is explicitly incomplete", () => {
  const diagnostic = probe();
  diagnostic.project(native([row(10, 1)]));
  diagnostic.record("functional", [10]);
  const original = new Error("SECRET_CLOSE");
  let finalReport;
  assert.throws(
    () => {
      try {
        throw original;
      } finally {
        assert.equal(
          diagnostic.write(
            () => "unused",
            (_path, text) => {
              finalReport = JSON.parse(text);
            }
          ),
          true
        );
      }
    },
    (error) => error === original
  );
  assert.equal(finalReport.incomplete, true);
  assert.deepEqual(finalReport.missingPhases, ["after-close"]);
  assert.doesNotMatch(JSON.stringify(finalReport), /SECRET_CLOSE/);
});

test("actual post-close caller selects only live candidates from the same census after normal shutdown", () => {
  const diagnostic = probe();
  const before = diagnostic.project(native([row(10, 1), row(20, 10)]));
  const owned = ownedProcessIds(before, "win32", 10);
  diagnostic.record("functional", owned);
  const after = observeAfterClose(diagnostic, [row(88, 1)], owned);
  assert.deepEqual(remainingProcessIds(after, "win32", owned), []);
  const output = report(diagnostic);
  assert.deepEqual(output.snapshots[1].rows, []);
  assert.deepEqual(output.snapshots[1].missingPids, []);
  assert.deepEqual(output.missingPhases, []);
  assert.equal(output.incomplete, false);
});

test("default off and non-Windows never create an observer", () => {
  for (const platform of ["win32", "darwin", "linux"]) {
    assert.equal(createProcessIdentityDiagnostics({ platform, observerPid: 999 }), null);
    assert.equal(
      createProcessIdentityDiagnostics({ platform, enabled: "true", observerPid: 999 }),
      null
    );
    if (platform !== "win32")
      assert.equal(
        createProcessIdentityDiagnostics({ platform, enabled: "1", observerPid: 999 }),
        null
      );
  }
});

test("one native read projects exactly the original two numeric fields", () => {
  const diagnostic = probe();
  const rows = [row(30, 20), row(10, 1), row(20, 10), row(999, 1), row(88, 1)];
  const original = native(
    rows.map(({ ProcessId, ParentProcessId }) => ({ ProcessId, ParentProcessId }))
  );
  const projected = diagnostic.project(native(rows));
  assert.equal(projected, original);
  const liveOwned = ownedProcessIds(projected, "win32", 10);
  assert.deepEqual(liveOwned, ownedProcessIds(original, "win32", 10));
  diagnostic.record("functional", liveOwned);
  observeAfterClose(diagnostic, [row(88, 1)], liveOwned);
  const output = report(diagnostic);
  assert.equal(output.observerPid, 999);
  assert.match(
    output.interpretation,
    /observerPid is the Playwright worker PID, not the PowerShell CIM query PID/
  );
  assert.deepEqual(
    output.snapshots[0].rows.map((entry) => entry.ProcessId),
    [30, 10, 20]
  );
  assert.equal(output.snapshots[0].rows[0].CreationTime, "638999999999999991");
  assert.equal(output.incomplete, false);
  assert.equal((WINDOWS_IDENTITY_COMMAND.match(/Get-CimInstance/g) || []).length, 1);
  assert.match(WINDOWS_IDENTITY_COMMAND, /CreationDate/);
  assert.match(WINDOWS_IDENTITY_COMMAND, /Ticks\.ToString/);
  assert.doesNotMatch(WINDOWS_IDENTITY_COMMAND, /CommandLine|ExecutablePath|Name|Environment/i);
});

for (const [creation, classification] of [
  ["638999999999999991", "same-generation"],
  ["638999999999999992", "different-generation"],
  [null, "unknown"],
  [Number("638999999999999991"), "unknown"]
]) {
  test(`old oracle still fails for remaining PID; birthtime alone classifies ${classification} (${creation})`, () => {
    const diagnostic = probe();
    const before = diagnostic.project(native([row(10, 1), row(20, 10)]));
    const owned = ownedProcessIds(before, "win32", 10);
    diagnostic.record("functional", owned);
    // Reparenting must not remove the original child from the candidate set.
    const after = observeAfterClose(diagnostic, [row(20, 1, creation), row(88, 1)], owned);
    const remaining = remainingProcessIds(after, "win32", owned);
    assert.deepEqual(remaining, [20]);
    assert.throws(() => assert.deepEqual(remaining, []), { code: "ERR_ASSERTION" });
    const output = report(diagnostic);
    assert.equal(output.snapshots[1].rows[0].classification, classification);
    assert.equal(output.snapshots[1].rows[0].ParentProcessId, 1);
    assert.deepEqual(output.snapshots[1].missingPids, []);
    assert.deepEqual(output.missingPhases, []);
    assert.equal(output.incomplete, classification === "unknown");
  });
}

test("null, absent and malformed birthtimes stay unknown, never PID exit", () => {
  for (const birth of [null, undefined, "", "secret", "1".repeat(100), {}, -1]) {
    const diagnostic = probe();
    const rows = [{ ProcessId: 10, ParentProcessId: 1, CreationTime: birth }];
    const census = diagnostic.project(native(rows));
    diagnostic.record("functional", [10]);
    const after = observeAfterClose(diagnostic, rows, [10]);
    assert.equal(after, census);
    assert.deepEqual(remainingProcessIds(after, "win32", [10]), [10]);
    const output = report(diagnostic);
    assert.equal(output.incomplete, true);
    assert.equal(output.snapshots[1].rows[0].CreationTime, null);
    assert.equal(output.snapshots[1].rows[0].classification, "unknown");
  }
});

test("malformed numeric census never becomes an empty successful census", () => {
  for (const value of [
    "null",
    "[]",
    "{",
    native([null]),
    native([row("10", 1)]),
    native([row(1, -1)])
  ]) {
    const diagnostic = probe();
    assert.throws(() => diagnostic.project(value));
  }
  assert.throws(() => probe().project(" ".repeat(LIMITS.censusBytes + 1)));
  const single = row(10, 1);
  assert.equal(probe().project(native(single)), native([{ ProcessId: 10, ParentProcessId: 1 }]));
  assert.throws(() =>
    createProcessIdentityDiagnostics({ platform: "win32", enabled: "1", observerPid: "SECRET" })
  );
});

test("malformed observation is incomplete and never persists arbitrary selected fields", () => {
  const diagnostic = probe();
  diagnostic.project(native([row(10, 1)]));
  assert.doesNotThrow(() => diagnostic.record("functional", ["SECRET"]));
  diagnostic.project(native([row(10, 1)]));
  assert.doesNotThrow(() => diagnostic.record("SECRET_PHASE", [10]));
  const output = report(diagnostic);
  assert.equal(output.recordFailures, 2);
  assert.equal(output.incomplete, true);
  assert.doesNotMatch(JSON.stringify(output), /SECRET/);
});

test("same observed process is not proof of ownership when child predates its selected parent", () => {
  const diagnostic = probe();
  const rows = [row(10, 1, "638999999999999992"), row(20, 10, "638999999999999991")];
  const owned = ownedProcessIds(diagnostic.project(native(rows)), "win32", 10);
  diagnostic.record("functional", owned);
  observeAfterClose(diagnostic, [rows[1]], owned);
  const output = report(diagnostic);
  assert.deepEqual(
    output.snapshots[0].rows.map((entry) => entry.ProcessId),
    [10, 20]
  );
  assert.ok(
    BigInt(output.snapshots[0].rows[1].CreationTime) <
      BigInt(output.snapshots[0].rows[0].CreationTime)
  );
  assert.equal(output.snapshots[1].rows[0].classification, "same-generation");
  assert.match(output.interpretation, /ownership and ancestry are unvalidated/);
});

test("privacy allowlist excludes unrelated rows and arbitrary sensitive properties", () => {
  const diagnostic = probe();
  diagnostic.project(
    native([
      { ...row(10, 1), CommandLine: "SECRET_A", ExecutablePath: "SECRET_B", env: "SECRET_C" },
      row(444, 333, "638888888888888888")
    ])
  );
  diagnostic.record("functional", [10, 20]);
  const output = report(diagnostic);
  const text = JSON.stringify(output);
  assert.doesNotMatch(text, /SECRET|CommandLine|ExecutablePath|env|444|333|638888888888888888/);
  assert.deepEqual(Object.keys(output.snapshots[0].rows[0]).sort(), [
    "CreationTime",
    "ParentProcessId",
    "ProcessId",
    "classification"
  ]);
  assert.deepEqual(output.snapshots[0].missingPids, [20]);
  assert.equal(output.incomplete, true);
});

test("snapshots, selected rows, identities and report size are bounded with explicit drops", () => {
  const diagnostic = probe();
  const rows = Array.from({ length: LIMITS.rowsPerSnapshot + 2 }, (_, index) => row(index + 1, 0));
  const selected = rows.map((entry) => entry.ProcessId);
  for (let index = 0; index < LIMITS.snapshots + 2; index++) {
    diagnostic.project(native(rows));
    diagnostic.record("functional", selected);
  }
  const output = report(diagnostic);
  assert.equal(output.incomplete, true);
  assert.ok(output.dropped.snapshots > 0);
  assert.ok(output.dropped.rows > 0);
  assert.ok(output.snapshots.length <= LIMITS.snapshots);
  assert.ok(output.snapshots.every((snapshot) => snapshot.rows.length <= LIMITS.rowsPerSnapshot));
  assert.ok(
    output.snapshots.reduce((count, snapshot) => count + snapshot.rows.length, 0) <=
      LIMITS.totalRows
  );
  assert.ok(Buffer.byteLength(JSON.stringify(output, null, 2)) < LIMITS.reportBytes);
  const generations = probe();
  for (let index = 0; index <= LIMITS.identities; index++) {
    generations.project(native([row(10, 1, String(index + 1))]));
    generations.record("functional", [10]);
  }
  assert.ok(report(generations).dropped.identities > 0);
});

test("failed census and final path/write errors preserve the original error without raw exceptions", () => {
  const diagnostic = probe();
  const original = new Error("SECRET_ORIGINAL");
  diagnostic.censusFailed();
  assert.equal(
    diagnostic.write(() => {
      throw new Error("SECRET_PATH");
    }),
    false
  );
  assert.equal(
    diagnostic.write(
      () => "unused",
      () => {
        throw new Error("SECRET_WRITE");
      }
    ),
    false
  );
  assert.throws(
    () => {
      try {
        throw original;
      } finally {
        diagnostic.write(() => {
          throw new Error("SECRET_FINAL");
        });
      }
    },
    (error) => error === original
  );
  const output = report(diagnostic);
  assert.equal(output.incomplete, true);
  assert.equal(output.censusFailures, 1);
  assert.equal(output.writeFailures, 3);
  assert.doesNotMatch(JSON.stringify(output), /SECRET/);
});

test("hooks preserve original numeric oracle/timeouts and synchronously report before cleanup", () => {
  const source = typingSource;
  assert.match(
    source,
    /const liveOwned = ownedProcessIds\(readProcessCensus\(\), process\.platform, app\.process\(\)\.pid!\);/
  );
  assert.ok(
    source.indexOf('identityDiagnostics?.record("functional", liveOwned)') >
      source.indexOf("const liveOwned =")
  );
  assert.match(
    source,
    /\.poll\(\(\) => remainingProcessIds\(readProcessCensus\(\), process\.platform, \[\.\.\.ownedPids\]\), \{\s*timeout: 10000\s*\}\)\s*\.toEqual\(\[\]\);/
  );
  assert.match(source, /test\.setTimeout\(240000\)/);
  assert.ok(
    source.indexOf("identityDiagnostics?.write(") < source.indexOf("cleanupE2EContext(context);")
  );
  assert.match(source, /LINKA_PROCESS_IDENTITY_DIAGNOSTICS/);
});

test("manual job is appended without changing existing jobs and uses a single bounded selector", () => {
  const workflow = readFileSync(resolve(".github/workflows/ci.yml"), "utf8");
  const job = workflow.split(/\r?\n {2}process-identity-diagnostics:\r?\n/)[1];
  assert.ok(job);
  assert.match(job, /if: github\.event_name == 'workflow_dispatch'/);
  assert.match(job, /native: "true"/);
  assert.match(job, /npm run electron:build -- --win --x64 --dir -p never/);
  assert.match(job, /'typing-options\\\.spec\\\.ts\$'/);
  assert.match(job, /reenter \\\(50 cycles\\\)\$/);
  assert.match(job, /'--repeat-each=10', '--max-failures=1', '--retries=0', '--workers=1'/);
  assert.match(job, /--list/);
  assert.match(job, /timeout-minutes: 30/);
  assert.match(job, /retention-days: 3/);
  assert.match(job, /LINKA_PROCESS_IDENTITY_DIAGNOSTICS: "1"/);
  assert.match(job, /if: always\(\)/);
  assert.doesNotMatch(job, /E2E_ALLOW_VISIBLE_DESKTOP|continue-on-error|workflow_dispatch:/);
});
