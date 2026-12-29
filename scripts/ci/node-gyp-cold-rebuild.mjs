import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const outputLimit = 128 * 1024;

export async function withTemp(action) {
  const temp = await mkdtemp(path.join(os.tmpdir(), "looks-cold-gyp-"));
  let cleanupSafe = true;
  try {
    return await action(temp);
  } catch (error) {
    // Never delete a fixture if termination of its own process tree could not be confirmed.
    if (error.cleanupUnsafe) {
      cleanupSafe = false;
      error.retainedFixture = temp;
      error.message += `; retained private fixture: ${temp}`;
      throw error;
    }
    throw error;
  } finally {
    if (cleanupSafe) await rm(temp, { recursive: true, force: true });
  }
}

export async function runChild(command, args, { cwd, env = process.env, timeoutMs, message } = {}) {
  assert.ok(Number.isFinite(timeoutMs) && timeoutMs > 0, "child timeout is required");
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      shell: false,
      detached: process.platform !== "win32",
      stdio: message ? ["ignore", "pipe", "pipe", "ipc"] : ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let failure;
    let killDeadline;
    let settled = false;
    let stopping = false;
    let treeCheck = Promise.resolve();
    child.stdout.on("data", (chunk) => {
      stdout = (stdout + chunk).slice(-outputLimit);
    });
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-outputLimit);
    });
    const finish = async (code, signal) => {
      await treeCheck;
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killDeadline);
      process.removeListener("SIGINT", interrupt);
      process.removeListener("SIGTERM", interrupt);
      if (failure || code !== 0) {
        const error = failure || new Error(`child exited ${code}/${signal}`);
        error.stdout = stdout;
        error.stderr = stderr;
        error.message += `\n${stdout}\n${stderr}`;
        reject(error);
      } else {
        resolve({ stdout, stderr });
      }
    };
    const stop = (error) => {
      if (stopping || settled) return;
      stopping = true;
      failure ||= error;
      clearTimeout(timer);
      treeCheck = (async () => {
        try {
          if (!child.pid) return;
          if (process.platform === "win32") {
            if (child.exitCode !== null || child.signalCode !== null) {
              throw new Error("owned parent already exited; Windows tree termination unconfirmed");
            }
            const killed = spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
              shell: false,
              timeout: 10000,
              windowsHide: true,
              stdio: "ignore"
            });
            if (killed.error || killed.status !== 0)
              throw new Error("owned process-tree kill failed");
          } else {
            try {
              process.kill(-child.pid, "SIGKILL");
            } catch (killError) {
              if (killError.code !== "EPERM") throw killError;
            }
            const deadline = performance.now() + 5000;
            while (true) {
              let probeError;
              try {
                process.kill(-child.pid, 0);
              } catch (error) {
                if (error.code === "ESRCH") throw error;
                probeError = error;
              }
              const remaining = deadline - performance.now();
              if (remaining <= 0) {
                throw probeError || new Error("owned process group termination unconfirmed");
              }
              await delay(Math.min(25, remaining));
            }
          }
        } catch (killError) {
          if (process.platform === "win32" || killError.code !== "ESRCH") {
            failure.cleanupUnsafe = true;
            failure.message += `; ${killError.message}`;
          }
        }
      })();
      killDeadline = setTimeout(() => {
        failure.cleanupUnsafe = true;
        child.stdout.destroy();
        child.stderr.destroy();
        if (child.connected) child.disconnect();
        child.unref();
        void finish(null, "termination-unconfirmed");
      }, 5000);
    };
    const timer = setTimeout(() => stop(new Error("child timed out")), timeoutMs);
    const interrupt = () => stop(new Error("child interrupted"));
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", interrupt);
    child.once("error", (error) => {
      if (child.pid) stop(error);
      else failure ||= error;
    });
    child.once("exit", (code, signal) => {
      if (code !== 0) stop(new Error(`child exited ${code}/${signal}`));
    });
    child.once("close", (code, signal) => {
      void finish(code, signal);
    });
    if (message) {
      child.once("spawn", () => {
        child.send(message, (error) => {
          if (error) stop(error);
        });
      });
    }
  });
}

async function fixture(temp) {
  await writeFile(
    path.join(temp, "binding.gyp"),
    JSON.stringify({ targets: [{ target_name: "cold", sources: ["cold.cc"] }] })
  );
  await writeFile(
    path.join(temp, "cold.cc"),
    `#include <node_api.h>
static napi_value Init(napi_env env, napi_value exports) {
  napi_value value;
  if (napi_get_boolean(env, true, &value) != napi_ok) return nullptr;
  if (napi_set_named_property(env, exports, "ok", value) != napi_ok) return nullptr;
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
`
  );
  const devDir = path.join(temp, "headers");
  await mkdir(devDir);
  return devDir;
}

async function main() {
  const evidenceDir = path.join(root, "test-results", "dependency-toolchain");
  await mkdir(evidenceDir, { recursive: true });
  const report = {
    status: "running",
    checkoutSha: null,
    eventSha: process.env.GITHUB_SHA || null,
    eventHeadSha: process.env.DEPENDENCY_EVENT_HEAD_SHA || null,
    lockSha256: null,
    os: process.platform,
    arch: process.arch,
    node: process.versions.node,
    scenarios: []
  };
  try {
    assert.equal(process.argv.length, 2, "this script accepts no CLI arguments");
    assert.equal(process.versions.node, "22.22.2");
    assert.equal(process.versions.electron, undefined, "orchestrate with Node, not Electron");
    assert.notEqual(process.env.NODE_TLS_REJECT_UNAUTHORIZED, "0", "TLS verification is required");
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          !/^(npm_config_|npm_package_config_node_gyp_)/i.test(key) &&
          !/^(NODE_OPTIONS|NODE_PATH|ELECTRON_OVERRIDE_DIST_PATH)$/i.test(key)
      )
    );
    const source = await runChild("git", ["rev-parse", "HEAD"], {
      cwd: root,
      env,
      timeoutMs: 10000
    });
    report.checkoutSha = source.stdout.trim();
    assert.match(report.checkoutSha, /^[a-f0-9]{40}$/);
    const lockBytes = await readFile(path.join(root, "package-lock.json"));
    report.lockSha256 = createHash("sha256").update(lockBytes).digest("hex");
    const lock = JSON.parse(lockBytes);
    const require = createRequire(import.meta.url);
    const electronBuilderRequire = createRequire(require.resolve("electron-builder"));
    const builderRequire = createRequire(electronBuilderRequire.resolve("app-builder-lib"));
    const rebuildEntry = builderRequire.resolve("@electron/rebuild");
    const rebuildRequire = createRequire(rebuildEntry);
    const lockedPackage = (location) => {
      const version = require(location).version;
      const lockPath = path.relative(root, path.dirname(location)).split(path.sep).join("/");
      assert.equal(lock.packages[lockPath]?.version, version, lockPath);
      return { version, lockPath };
    };
    report.rebuild = lockedPackage(path.resolve(path.dirname(rebuildEntry), "../package.json"));
    report.electron = lockedPackage(require.resolve("electron/package.json"));
    const electronDir = path.dirname(require.resolve("electron/package.json"));
    const relativeBinary = {
      linux: "electron",
      win32: "electron.exe",
      darwin: "Electron.app/Contents/MacOS/Electron"
    }[process.platform];
    assert.ok(relativeBinary, "unsupported native OS");
    assert.equal(
      (await readFile(path.join(electronDir, "path.txt"), "utf8")).trim(),
      relativeBinary
    );
    const electronBinary = path.join(electronDir, "dist", relativeBinary);
    assert.equal(await realpath(electronBinary), electronBinary, "use the installed vendor binary");
    await access(electronBinary);
    assert.equal(
      (await readFile(path.join(electronDir, "dist", "version"), "utf8")).trim().replace(/^v/, ""),
      report.electron.version
    );
    for (const [name, consumer, target, headerURL] of [
      ["node", require, process.versions.node, "https://nodejs.org/dist"],
      ["electron", rebuildRequire, report.electron.version, "https://www.electronjs.org/headers"]
    ]) {
      const gyp = lockedPackage(consumer.resolve("node-gyp/package.json"));
      assert.equal(gyp.version, "13.2.0");
      const scenario = {
        consumer: name === "node" ? "root node-gyp CLI" : "@electron/rebuild actual IPC worker",
        target,
        headerURL,
        nodeGyp: gyp,
        coldHeaders: true,
        build: "pending",
        load: "pending"
      };
      report.scenarios.push(scenario);
      await withTemp(async (temp) => {
        const devDir = await fixture(temp);
        const flags = [
          "rebuild",
          `--target=${target}`,
          `--arch=${process.arch}`,
          `--dist-url=${headerURL}`,
          "--build-from-source",
          "--verbose"
        ];
        const buildArgs =
          name === "node"
            ? [
                path.join(
                  path.dirname(consumer.resolve("node-gyp/package.json")),
                  "bin",
                  "node-gyp.js"
                ),
                ...flags,
                `--devdir=${devDir}`
              ]
            : [path.join(path.dirname(rebuildEntry), "module-type", "node-gyp", "worker.js")];
        const message =
          name === "electron"
            ? {
                moduleName: "looks-cold-gyp",
                nodeGypArgs: [process.execPath, "node-gyp", ...flags, "--runtime=electron"],
                devDir,
                extraNodeGypArgs: []
              }
            : undefined;
        for (const phase of ["build", "load"]) {
          let output = "";
          try {
            const result = await runChild(
              phase === "build" || name === "node" ? process.execPath : electronBinary,
              phase === "build"
                ? buildArgs
                : [
                    "-e",
                    `const a=require("node:assert/strict");` +
                      `a.equal(process.versions.${name === "node" ? "node" : "electron"},${JSON.stringify(target)});` +
                      `a.equal(process.arch,${JSON.stringify(process.arch)});` +
                      `a.equal(require(${JSON.stringify(path.join(temp, "build", "Release", "cold.node"))}).ok,true);` +
                      `console.log("compiled-addon-ok:${name}:${target}");`
                  ],
              {
                cwd: temp,
                env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
                timeoutMs: phase === "build" ? 240000 : 30000,
                message: phase === "build" ? message : undefined
              }
            );
            output = result.stdout + result.stderr;
            if (phase === "build") {
              const headers = path.join(devDir, target);
              await access(path.join(headers, "include", "node", "node.h"));
              const config = JSON.parse(
                (await readFile(path.join(temp, "build", "config.gypi"), "utf8")).replace(
                  /^#.*$/gm,
                  ""
                )
              );
              assert.equal(
                config.variables.nodedir,
                headers,
                "compile against private cold headers"
              );
              assert.equal(config.variables.target_arch, process.arch);
            }
            scenario[phase] = "passed";
            await writeFile(path.join(evidenceDir, `${name}-${phase}.log`), output);
            console.log(
              `${scenario.consumer} ${phase} PASS: target=${target}, gyp=${gyp.version}, ${process.platform}/${process.arch}`
            );
          } catch (error) {
            scenario[phase] = "failed";
            try {
              await writeFile(
                path.join(evidenceDir, `${name}-${phase}.log`),
                `${output}\n${error.message}\n`.slice(-outputLimit * 2)
              );
            } catch {
              error.message += "; failure-log write failed";
            }
            throw error;
          }
        }
      });
    }
    report.status = "passed";
  } catch (error) {
    report.status = "failed";
    report.cleanupUnsafe = error.cleanupUnsafe === true;
    report.retainedFixture = error.retainedFixture || null;
    report.error = error.message.slice(-outputLimit * 2);
    throw error;
  } finally {
    await writeFile(path.join(evidenceDir, "result.json"), JSON.stringify(report, null, 2) + "\n");
    console.log(
      `cold native ${report.status}: checkout=${report.checkoutSha}, eventHead=${report.eventHeadSha}, lock=${report.lockSha256}`
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
