const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createProcessCensusTracker, windowsProcessCensusCommand } = require("./process-census.cjs");

const row = (pid, parentPid, creationTime = String(pid)) => ({
  ProcessId: pid,
  ParentProcessId: parentPid,
  CreationTime: creationTime
});
const census = (...rows) => JSON.stringify(rows);
const windowsTree = census(row(30, 20), row(99, 1), row(20, 10), row(10, 1), row(0, 0, null));

for (const platform of ["win32", "darwin", "linux"]) {
  const output =
    platform === "win32" ? windowsTree : " 30 20\r\n 99 1\r\n 20 10\r\n 10 1\r\n 0 0\r\n";
  test(`${platform}: includes root and transitive descendants, not unrelated processes`, () => {
    const tracker = createProcessCensusTracker(platform, 10);
    assert.deepEqual(tracker.observe(output), [10, 20, 30]);
  });
  test(`${platform}: retains an owned orphan despite changed PPID during observation and quit`, () => {
    const tracker = createProcessCensusTracker(platform, 10);
    tracker.observe(output);
    const live = platform === "win32" ? census(row(10, 1), row(30, 99)) : "10 1\n30 99";
    assert.deepEqual(tracker.observe(live), [10, 30]);
    const remaining = platform === "win32" ? census(row(30, 99), row(99, 1)) : "30 99\n99 1";
    assert.deepEqual(
      tracker.remaining(remaining),
      platform === "win32" ? [{ pid: 30, creationTime: "30" }] : [{ pid: 30 }]
    );
    assert.deepEqual(tracker.remaining(platform === "win32" ? census(row(99, 1)) : "99 1"), []);
  });
}

for (const platform of ["darwin", "linux"]) {
  test(`${platform}: keeps numeric PID reuse conservative and missing-root behavior`, () => {
    const tracker = createProcessCensusTracker(platform, 10);
    assert.deepEqual(tracker.observe("30 10"), [10, 30]);
    assert.deepEqual(tracker.remaining("30 1"), [{ pid: 30 }]);
  });
}

test("Windows: accepts a single CIM root object and preserves exact adjacent ticks", () => {
  const tracker = createProcessCensusTracker("win32", 10);
  const time = "638710000000000001";
  assert.deepEqual(tracker.observe(JSON.stringify(row(10, 1, time))), [10]);
  assert.deepEqual(tracker.remaining(census(row(10, 1, time))), [{ pid: 10, creationTime: time }]);
  assert.deepEqual(tracker.remaining(census(row(10, 1, "638710000000000002"))), []);
});

test("Windows: accepts maximum DateTime ticks without rounding adjacent identities", () => {
  const tracker = createProcessCensusTracker("win32", 10);
  const time = "3155378975999999999";
  assert.deepEqual(tracker.observe(census(row(10, 1, time))), [10]);
  assert.deepEqual(tracker.remaining(census(row(10, 1, time))), [{ pid: 10, creationTime: time }]);
  assert.deepEqual(tracker.remaining(census(row(10, 1, "3155378975999999998"))), []);
});

for (const time of ["3155378976000000000", "999999999999999999999999999999"]) {
  test(`Windows: rejects out-of-range root creation time ${time}`, () => {
    const tracker = createProcessCensusTracker("win32", 10);
    assert.throws(() => tracker.observe(census(row(10, 1, time))));
    assert.deepEqual(tracker.snapshot(), []);
  });
  test(`Windows: rejects out-of-range surviving candidate creation time ${time}`, () => {
    const tracker = createProcessCensusTracker("win32", 10);
    tracker.observe(windowsTree);
    const previous = tracker.snapshot();
    assert.throws(() => tracker.remaining(census(row(10, 1, time))));
    assert.deepEqual(tracker.snapshot(), previous);
  });
}

test("Windows: excludes stale PPID children older than the current selected parent", () => {
  const tracker = createProcessCensusTracker("win32", 10);
  assert.deepEqual(
    tracker.observe(census(row(10, 1, "638710000000000002"), row(20, 10, "638710000000000001"))),
    [10]
  );
  assert.deepEqual(tracker.remaining(census(row(20, 10, "638710000000000001"))), []);
});

test("Windows: ancestry age check applies to transitive parents, not only root", () => {
  const tracker = createProcessCensusTracker("win32", 10);
  assert.deepEqual(tracker.observe(census(row(30, 20, "15"), row(20, 10), row(10, 1))), [10, 20]);
});

test("Windows: reused child PID is unrelated unless its new generation has valid ancestry", () => {
  const tracker = createProcessCensusTracker("win32", 10);
  tracker.observe(windowsTree);
  assert.deepEqual(tracker.observe(census(row(10, 1), row(20, 99, "21"))), [10]);
  assert.deepEqual(tracker.remaining(census(row(20, 99, "21"))), []);
  assert.deepEqual(tracker.observe(census(row(10, 1), row(20, 10, "21"))), [10, 20]);
  assert.deepEqual(tracker.remaining(census(row(20, 99, "21"))), [{ pid: 20, creationTime: "21" }]);
  assert.deepEqual(tracker.remaining(census(row(20, 99))), [{ pid: 20, creationTime: "20" }]);
});

test("Windows: retains all observed identities across 100 samples and parent PID reuse", () => {
  const tracker = createProcessCensusTracker("win32", 10);
  tracker.observe(windowsTree);
  for (let sample = 0; sample < 100; sample++) {
    assert.deepEqual(tracker.observe(census(row(10, 1), row(20, 99, "40"), row(30, 20))), [10, 30]);
  }
  assert.deepEqual(tracker.remaining(census(row(30, 20), row(20, 99, "40"))), [
    { pid: 30, creationTime: "30" }
  ]);
  assert.deepEqual(tracker.remaining(census(row(20, 1))), [{ pid: 20, creationTime: "20" }]);
});

test("snapshot returns copies without parent/native fields or mutable tracker state", () => {
  const tracker = createProcessCensusTracker("win32", 10);
  assert.deepEqual(tracker.snapshot(), []);
  tracker.observe(windowsTree);
  const snapshot = tracker.snapshot();
  snapshot[0].creationTime = "1";
  snapshot.push({ pid: 99, creationTime: "99" });
  assert.deepEqual(tracker.snapshot(), [
    { pid: 10, creationTime: "10" },
    { pid: 20, creationTime: "20" },
    { pid: 30, creationTime: "30" }
  ]);
});

test("Windows: fails closed for absent/unknown root, unknown eligible child and surviving candidate", () => {
  const tracker = createProcessCensusTracker("win32", 10);
  assert.throws(() => tracker.remaining(census(row(99, 1))));
  for (const output of [
    census(row(20, 10)),
    census(row(10, 1, null)),
    census(row(10, 1), row(20, 10, null)),
    census(row(10, 1), row(20, 10), row(30, 20, null))
  ]) {
    assert.throws(() => tracker.observe(output));
    assert.deepEqual(tracker.snapshot(), []);
  }
  tracker.observe(windowsTree);
  const previous = tracker.snapshot();
  assert.throws(() => tracker.observe(census(row(10, 1), row(30, 99, null))));
  assert.throws(() => tracker.remaining(census(row(30, 99, null))));
  assert.deepEqual(tracker.snapshot(), previous);
  assert.deepEqual(tracker.remaining(census(row(99, 1, null))), []);
});

test("Windows: root generation must stay present and stable during observation", () => {
  const tracker = createProcessCensusTracker("win32", 10);
  tracker.observe(windowsTree);
  assert.throws(() => tracker.observe(census(row(20, 10))));
  assert.throws(() => tracker.observe(census(row(10, 1, "11"))));
  assert.throws(() => tracker.observe(census(row(10, 1, null))));
  assert.deepEqual(tracker.observe(windowsTree), [10, 20, 30]);
});

test("Windows: malformed native output never appears in parse errors", () => {
  const tracker = createProcessCensusTracker("win32", 10);
  tracker.observe(windowsTree);
  for (const read of [tracker.observe, tracker.remaining]) {
    assert.throws(() => read("private-native-output"), {
      message: "Invalid Windows process census JSON"
    });
  }
});

for (const creationTime of [0, 638710000000000000, "", "0", "-1", "1.5", "01", " 10", "1e10"]) {
  test(`Windows: rejects malformed/non-string creation time ${JSON.stringify(creationTime)}`, () => {
    const tracker = createProcessCensusTracker("win32", 10);
    tracker.observe(windowsTree);
    const output = census(row(99, 1, creationTime));
    assert.throws(() => tracker.observe(output));
    assert.throws(() => tracker.remaining(output));
  });
}

for (const output of [
  "",
  "[]",
  "null",
  "not JSON",
  '[{"pid":20,"ppid":10}]',
  census({ ...row(20, 10), ProcessId: "20" }),
  '[{"ProcessId":20}]',
  census(row(20, null)),
  census(row(-1, 10)),
  census(row(1.5, 10)),
  census({ ...row(20, 10), extra: 1 }),
  census(row(9007199254740992, 10)),
  census({ ProcessId: 20, ParentProcessId: 10 }),
  census(row(10, 1), row(10, 1)),
  census(row(10, 1), row(10, 1, "11"))
]) {
  test(`Windows: rejects invalid or duplicate census ${JSON.stringify(output)}`, () => {
    const tracker = createProcessCensusTracker("win32", 10);
    assert.throws(() => tracker.observe(output));
    tracker.observe(windowsTree);
    assert.throws(() => tracker.remaining(output));
  });
}

for (const output of [
  "",
  "  ",
  "PID PPID",
  "20 x",
  "20",
  "20 10 extra",
  "-20 10",
  "1.5 10",
  "9007199254740992 10",
  "10 1\n10 2"
]) {
  test(`POSIX: rejects invalid or duplicate census ${JSON.stringify(output)}`, () => {
    const tracker = createProcessCensusTracker("linux", 10);
    assert.throws(() => tracker.observe(output));
    tracker.observe("10 1");
    assert.throws(() => tracker.remaining(output));
  });
}

test("rejects an unavailable or invalid root PID", () => {
  for (const pid of [undefined, null, 0, -1, 1.5, "10", Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => createProcessCensusTracker("linux", pid));
});

test("descendant traversal terminates for cyclic parent relationships", () => {
  assert.deepEqual(createProcessCensusTracker("linux", 10).observe("20 10\n10 20"), [10, 20]);
  assert.deepEqual(
    createProcessCensusTracker("win32", 10).observe(census(row(20, 10, "10"), row(10, 20))),
    [10, 20]
  );
});

test("Windows census uses native UTC ticks as strings, without extra native process fields", () => {
  assert.match(windowsProcessCensusCommand, /Get-CimInstance Win32_Process/);
  assert.match(
    windowsProcessCensusCommand,
    /CreationDate\.ToUniversalTime\(\)\.Ticks\.ToString\(\)/
  );
  assert.match(windowsProcessCensusCommand, /Name='CreationTime'/);
  assert.doesNotMatch(windowsProcessCensusCommand, /CommandLine|ExecutablePath|ProcessName/);
});
