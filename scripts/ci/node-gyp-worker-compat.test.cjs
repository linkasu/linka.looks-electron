const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const fs = require("node:fs/promises");
const { createRequire } = require("node:module");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const lock = require("../../package-lock.json");
const root = path.resolve(__dirname, "../..");
const electronBuilderRequire = createRequire(require.resolve("electron-builder"));
const builderRequire = createRequire(electronBuilderRequire.resolve("app-builder-lib"));
const rebuildEntry = builderRequire.resolve("@electron/rebuild");
const rebuildRequire = createRequire(rebuildEntry);
const consumers = [
  ["root", require],
  ["@electron/rebuild", rebuildRequire]
];

for (const [name, consumerRequire] of consumers) {
  test(`${name}: locked node-gyp13 factory, parseArgv, todo and async list`, async () => {
    const packagePath = consumerRequire.resolve("node-gyp/package.json");
    const location = path.relative(root, path.dirname(packagePath)).split(path.sep).join("/");
    assert.equal(consumerRequire("node-gyp/package.json").version, "13.2.0");
    assert.equal(lock.packages[location]?.version, "13.2.0", location);
    assert.ok(consumerRequire.resolve("node-gyp").startsWith(path.dirname(packagePath) + path.sep));
    const gyp = consumerRequire("node-gyp")();
    gyp.parseArgv([process.execPath, "node-gyp", "list"]);
    assert.deepEqual(gyp.todo, [{ name: "list", args: [] }]);
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), "looks-gyp-list-"));
    try {
      gyp.devDir = temp;
      const command = gyp.todo.shift();
      const result = gyp.commands[command.name](command.args);
      assert.equal(typeof result.then, "function");
      assert.deepEqual(await result, []);
      assert.deepEqual(await fs.readdir(temp), []);
    } finally {
      await fs.rm(temp, { recursive: true, force: true });
    }
  });
}

test("actual Electron rebuild forked worker runs safe list with an empty private devDir", async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "looks-gyp-worker-"));
  const worker = path.join(path.dirname(rebuildEntry), "module-type", "node-gyp", "worker.js");
  let child;
  try {
    await new Promise((resolve, reject) => {
      child = fork(worker, [], {
        execArgv: [],
        stdio: ["ignore", "pipe", "pipe", "ipc"]
      });
      let output = "";
      child.stdout.on("data", (chunk) => {
        output += chunk;
      });
      child.stderr.on("data", (chunk) => {
        output += chunk;
      });
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`node-gyp worker timed out: ${output}`));
      }, 10000);
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once("exit", (code, signal) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`node-gyp worker exited ${code}/${signal}: ${output}`));
      });
      child.send({
        nodeGypArgs: [process.execPath, "node-gyp", "list"],
        devDir: temp,
        extraNodeGypArgs: []
      });
    });
    assert.deepEqual(await fs.readdir(temp), []);
  } finally {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      await new Promise((resolve) => {
        child.once("exit", resolve);
        child.kill("SIGKILL");
      });
    }
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test("all installed and locked node-gyp copies are 13; obsolete download/cache closure is absent", () => {
  const locations = Object.keys(lock.packages).filter((location) =>
    location.endsWith("node_modules/node-gyp")
  );
  assert.ok(locations.length);
  for (const location of locations) {
    assert.equal(lock.packages[location].version, "13.2.0", location);
    assert.equal(require(path.join(root, location, "package.json")).version, "13.2.0", location);
  }
  for (const name of ["make-fetch-happen", "cacache"]) {
    assert.equal(
      Object.keys(lock.packages).some((location) => location.endsWith(`node_modules/${name}`)),
      false,
      name
    );
    for (const [, consumerRequire] of consumers) {
      assert.throws(() => consumerRequire.resolve(name), { code: "MODULE_NOT_FOUND" });
    }
  }
});
