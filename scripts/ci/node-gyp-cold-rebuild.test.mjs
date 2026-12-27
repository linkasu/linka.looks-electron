import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { runChild, withTemp } from "./node-gyp-cold-rebuild.mjs";

test("successful real child finishes before its private fixture is removed", async () => {
  let directory;
  await withTemp(async (temp) => {
    directory = temp;
    const result = await runChild(process.execPath, ["-e", 'console.log("child-ok")'], {
      cwd: temp,
      timeoutMs: 5000
    });
    assert.match(result.stdout, /child-ok/);
    await access(temp);
  });
  await assert.rejects(access(directory), { code: "ENOENT" });
});

test("nonzero real child fails; cleans a confirmed group or retains an unconfirmed Windows tree", async () => {
  let directory;
  let failure;
  await assert.rejects(
    withTemp(async (temp) => {
      directory = temp;
      await runChild(
        process.execPath,
        [
          "-e",
          'require("node:fs").writeFileSync("pid",String(process.pid));console.error("expected-failure");process.exit(7)'
        ],
        {
          cwd: temp,
          timeoutMs: 5000
        }
      );
    }),
    (error) => {
      failure = error;
      assert.match(error.message, /exited 7.*expected-failure/s);
      return true;
    }
  );
  if (process.platform === "win32") {
    assert.equal(failure.cleanupUnsafe, true);
    assert.equal(failure.retainedFixture, directory);
    await access(directory);
    const pid = Number(await readFile(path.join(directory, "pid"), "utf8"));
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    // This test's direct child is known to spawn no descendants.
    await rm(directory, { recursive: true, force: true });
  } else {
    assert.notEqual(failure.cleanupUnsafe, true);
    await assert.rejects(access(directory), { code: "ENOENT" });
  }
});

test("timeout stops the real child before private fixture cleanup", async (t) => {
  let directory;
  await assert.rejects(
    withTemp(async (temp) => {
      directory = temp;
      try {
        await runChild(
          process.execPath,
          [
            "-e",
            'require("node:fs").writeFileSync("pid",String(process.pid));setInterval(()=>{},1000)'
          ],
          { cwd: temp, timeoutMs: 2000 }
        );
      } finally {
        const pid = Number(await readFile(path.join(temp, "pid"), "utf8"));
        assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
      }
    }),
    (error) => {
      t.diagnostic(
        `timeout-cleanup ${JSON.stringify({
          message: error.message,
          cleanupUnsafe: error.cleanupUnsafe === true,
          retainedFixture: error.retainedFixture ?? null
        })}`
      );
      assert.match(error.message, /timed out/);
      return true;
    }
  );
  await assert.rejects(access(directory), { code: "ENOENT" });
});

test("spawn failure rejects and still cleans the private fixture", async () => {
  let directory;
  await assert.rejects(
    withTemp(async (temp) => {
      directory = temp;
      await runChild(path.join(temp, "missing-executable"), [], { cwd: temp, timeoutMs: 1000 });
    }),
    { code: "ENOENT" }
  );
  await assert.rejects(access(directory), { code: "ENOENT" });
});

test("nonzero parent cannot delete its fixture while an owned grandchild PID remains", async (t) => {
  const control = await mkdtemp(path.join(os.tmpdir(), "looks-cold-gyp-regression-"));
  const record = path.join(control, "pids.json");
  let directory;
  let pids;
  const present = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      if (error.code === "ESRCH") return false;
      throw error;
    }
  };
  try {
    let failure;
    try {
      await withTemp(async (temp) => {
        directory = temp;
        await runChild(
          process.execPath,
          [
            "-e",
            `const fs=require("node:fs"),{spawn}=require("node:child_process");
             const record=process.argv[1];
             fs.writeFileSync(record,JSON.stringify({parent:process.pid}));
             const child=spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"});
             fs.writeFileSync(record,JSON.stringify({parent:process.pid,grandchild:child.pid}));
             child.unref();
             process.exit(7);`,
            record
          ],
          { cwd: temp, timeoutMs: 5000 }
        );
      });
    } catch (error) {
      failure = error;
    }
    pids = JSON.parse(await readFile(record, "utf8"));
    assert.ok(pids.grandchild, "the real grandchild was spawned");
    assert.match(failure?.message || "", /exited 7/);
    if (failure.cleanupUnsafe) {
      assert.equal(failure.cleanupUnsafe, true);
      assert.equal(failure.retainedFixture, directory);
      await access(directory);
    } else {
      assert.equal(present(pids.grandchild), false, "remaining grandchild PID requires retention");
      await assert.rejects(access(directory), { code: "ENOENT" });
    }
  } finally {
    pids ||= JSON.parse(await readFile(record, "utf8"));
    // Test cleanup also runs on RED: kill only this fixture's recorded processes/group.
    for (const pid of process.platform === "win32"
      ? [pids.grandchild, pids.parent].filter(Boolean)
      : pids.parent
        ? [-pids.parent]
        : []) {
      try {
        process.kill(pid, "SIGKILL");
      } catch (error) {
        assert.equal(error.code, "ESRCH", "failed to terminate recorded test process");
      }
    }
    const deadline = performance.now() + 5000;
    const recorded = [pids.parent, pids.grandchild].filter(Boolean);
    while (recorded.some(present) && performance.now() < deadline) await delay(25);
    if (recorded.some(present)) {
      t.diagnostic(
        `PID disappearance unconfirmed after test SIGKILL; retained ${control}, ${directory}`
      );
    } else {
      if (directory) await rm(directory, { recursive: true, force: true });
      await rm(control, { recursive: true, force: true });
    }
  }
});

test("SIGTERM handler fails the child and cleans its confirmed private fixture", async () => {
  let directory;
  const listeners = process.listenerCount("SIGTERM");
  await assert.rejects(
    withTemp(async (temp) => {
      directory = temp;
      const running = runChild(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
        cwd: temp,
        timeoutMs: 5000
      });
      process.emit("SIGTERM");
      await running;
    }),
    /child interrupted/
  );
  assert.equal(process.listenerCount("SIGTERM"), listeners);
  await assert.rejects(access(directory), { code: "ENOENT" });
});

for (const persistent of [false, true]) {
  const name = `group-probe EPERM is ${persistent ? "persistent: retain" : "transient: await ESRCH"}`;
  test(name, { timeout: 15000 }, async (t) => {
    const realKill = process.kill.bind(process);
    let directory;
    let ownedGroup;
    let probes = 0;
    let firstProbeAt;
    let confirmedAbsent = false;
    let childGone = false;
    const kill = t.mock.method(process, "kill", (pid, signal) => {
      if (pid < 0 && signal === "SIGKILL") ownedGroup = pid;
      if (pid === ownedGroup && signal === 0) {
        firstProbeAt ??= performance.now();
        probes++;
        if (persistent || probes <= 3) {
          throw Object.assign(new Error("synthetic owned-group probe EPERM"), { code: "EPERM" });
        }
        try {
          return realKill(pid, signal);
        } catch (error) {
          if (error.code === "ESRCH") confirmedAbsent = true;
          throw error;
        }
      }
      return realKill(pid, signal);
    });
    try {
      let failure;
      await assert.rejects(
        withTemp(async (temp) => {
          directory = temp;
          try {
            await runChild(
              process.execPath,
              [
                "-e",
                'require("node:fs").writeFileSync("pid",String(process.pid));setInterval(()=>{},1000)'
              ],
              { cwd: temp, timeoutMs: 2000 }
            );
          } finally {
            kill.mock.restore();
            const pid = Number(await readFile(path.join(temp, "pid"), "utf8"));
            if (process.platform !== "win32") assert.equal(ownedGroup, -pid);
            assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
            childGone = true;
          }
        }),
        (error) => {
          failure = error;
          assert.match(error.message, /timed out/);
          return true;
        }
      );
      if (process.platform === "win32") {
        assert.equal(probes, 0, "native Windows timeout path must not use POSIX group probes");
        assert.notEqual(failure.cleanupUnsafe, true);
        await assert.rejects(access(directory), { code: "ENOENT" });
      } else if (persistent) {
        assert.equal(failure.cleanupUnsafe, true);
        assert.equal(failure.retainedFixture, directory);
        await access(directory);
        assert.ok(probes > 1, "uncertain EPERM must be retried");
        assert.ok(performance.now() - firstProbeAt >= 4900, "poll until the cleanup deadline");
        assert.equal(confirmedAbsent, false);
      } else {
        assert.ok(probes >= 4, "retry transient EPERM before the real group probe");
        assert.equal(confirmedAbsent, true, "only real ESRCH confirms group disappearance");
        assert.notEqual(failure.cleanupUnsafe, true);
        await assert.rejects(access(directory), { code: "ENOENT" });
      }
    } finally {
      kill.mock.restore();
      // This real direct child spawns no descendants; its ESRCH was checked without the mock.
      if (childGone) await rm(directory, { recursive: true, force: true });
      else if (directory) t.diagnostic(`test child termination unconfirmed; retained ${directory}`);
    }
  });
}
