const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const vm = require("node:vm");
const { createHash } = require("node:crypto");
const { createRequire } = require("node:module");
const { gunzipSync } = require("node:zlib");

const builderRequire = createRequire(require.resolve("electron-builder"));
const blockmapModule = "app-builder-lib/out/targets/blockmap/blockmap";
const { buildBlockMap } = builderRequire(blockmapModule);
const { Packager } = builderRequire("app-builder-lib/out/packager");
const { AsyncEventEmitter } = builderRequire("app-builder-lib/out/util/asyncEventEmitter");
const credentials = {
  APPLE_ID: "fixture",
  APPLE_APP_SPECIFIC_PASSWORD: "fixture-password",
  APPLE_TEAM_ID: "fixture-team"
};
const sha512 = (bytes) => createHash("sha512").update(bytes).digest("base64");

function load(notarize, env = credentials) {
  const module = { exports: {} };
  const restrictedRequire = (name) => {
    if (name === "node:module")
      return {
        createRequire: () => (dependency) => {
          if (dependency === "@electron/notarize") return { notarize };
          if (dependency === blockmapModule) return { buildBlockMap };
          throw new Error("Unexpected builder dependency");
        }
      };
    assert(["node:assert/strict", "node:fs/promises", "node:path"].includes(name));
    return require(name);
  };
  restrictedRequire.resolve = require.resolve;
  vm.runInNewContext(readFileSync(path.join(__dirname, "macos-dmg-notarize.cjs"), "utf8"), {
    module,
    require: restrictedRequire,
    process: { env }
  });
  return module.exports;
}

async function fixture(t, arch = "arm64") {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "macos-dmg-hook-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "dist"));
  const file = path.join(root, "dist", `linka.looks-4.5.0-mac-${arch}.dmg`);
  const zip = file.replace(/\.dmg$/, ".zip");
  await fs.writeFile(file, "synthetic signed DMG");
  await fs.writeFile(zip, "immutable application ZIP");
  const updateInfo = await buildBlockMap(file, "gzip", `${file}.blockmap`);
  return {
    file,
    zip,
    event: {
      file,
      arch: arch === "arm64" ? 3 : 1,
      target: { name: "dmg", options: { sign: true } },
      packager: {
        projectDir: root,
        platform: { nodeName: "darwin" },
        appInfo: { version: "4.5.0" }
      },
      isWriteUpdateInfo: true,
      updateInfo
    }
  };
}

function dispatch(hook, event, created) {
  const receiver = {
    eventEmitter: new AsyncEventEmitter(),
    emitArtifactCreated: Packager.prototype.emitArtifactCreated
  };
  receiver.eventEmitter.on("artifactBuildCompleted", hook, "user");
  Packager.prototype.onArtifactCreated.call(receiver, created);
  return Packager.prototype.emitArtifactBuildCompleted.call(receiver, event);
}

for (const arch of ["arm64", "x64"]) {
  test(`${arch}: DMG notarization and blockmap precede metadata`, async (t) => {
    const { file, zip, event } = await fixture(t, arch);
    const originalZip = await fs.readFile(zip);
    const oldMap = await fs.readFile(`${file}.blockmap`);
    const originalInfo = event.updateInfo;
    let start;
    const started = new Promise((resolve) => {
      start = resolve;
    });
    let release;
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    let created = false;
    const hook = load(async (options) => {
      assert.equal(options.appPath, file);
      assert.equal(options.appleId, credentials.APPLE_ID);
      assert.equal(options.appleIdPassword, credentials.APPLE_APP_SPECIFIC_PASSWORD);
      assert.equal(options.teamId, credentials.APPLE_TEAM_ID);
      start();
      await pending;
      await fs.appendFile(file, " synthetic stapled ticket");
    });
    const completed = dispatch(hook, event, async (value) => {
      const final = await fs.readFile(file);
      assert.equal(value.updateInfo.size, final.length);
      assert.equal(value.updateInfo.sha512, sha512(final));
      const bytes = await fs.readFile(`${file}.blockmap`);
      assert.notDeepEqual(bytes, oldMap);
      const map = JSON.parse(gunzipSync(bytes));
      assert.equal(
        map.files[0].sizes.reduce((sum, size) => sum + size, 0),
        final.length
      );
      created = true;
    });
    await Promise.race([started, completed]);
    assert.equal(created, false);
    assert.equal(event.updateInfo, originalInfo);
    release();
    await completed;
    assert.equal(created, true);
    assert.deepEqual(await fs.readFile(zip), originalZip);
  });
}

test("ZIPs, applications and blockmap notifications never submit notarization", async () => {
  const hook = load(async () => assert.fail("unexpected Apple request"));
  for (const file of ["/fixture/app.zip", "/fixture/app.app", "/fixture/app.dmg.blockmap"])
    await hook({ file });
});

test("notary failure prevents metadata and preserves the old map", async (t) => {
  const { file, event } = await fixture(t);
  const before = await fs.readFile(`${file}.blockmap`);
  const originalInfo = event.updateInfo;
  const hook = load(async () => {
    throw new Error("synthetic notary rejection");
  });
  await assert.rejects(
    dispatch(hook, event, () => assert.fail("unqualified artifact event")),
    /synthetic notary rejection/
  );
  assert.equal(event.updateInfo, originalInfo);
  assert.deepEqual(await fs.readFile(`${file}.blockmap`), before);
});

test("blockmap failure prevents metadata after successful notarization", async (t) => {
  const { file, event } = await fixture(t);
  const originalInfo = event.updateInfo;
  let created = false;
  const hook = load(async () => {
    await fs.unlink(`${file}.blockmap`);
    await fs.mkdir(`${file}.blockmap`);
  });
  await assert.rejects(
    dispatch(hook, event, () => {
      created = true;
    })
  );
  assert.equal((await fs.lstat(`${file}.blockmap`)).isDirectory(), true);
  assert.equal(created, false);
  assert.equal(event.updateInfo, originalInfo);
});

test("invalid DMG events fail before Apple", async (t) => {
  for (const mutate of [
    (event) => {
      event.file = path.join(path.dirname(event.file), "foreign.dmg");
    },
    (event) => {
      event.arch = 4;
    },
    (event) => {
      event.target.name = "zip";
    },
    (event) => {
      event.target.options.sign = false;
    },
    (event) => {
      event.packager.platform.nodeName = "win32";
    },
    (event) => {
      event.packager.appInfo.version = "../4.5.0";
    },
    (event) => {
      event.isWriteUpdateInfo = false;
    }
  ]) {
    const { event } = await fixture(t);
    mutate(event);
    let requests = 0;
    const hook = load(async () => {
      requests++;
    });
    await assert.rejects(hook(event));
    assert.equal(requests, 0);
  }
});

test("symlink inputs and missing credentials fail before Apple", async (t) => {
  const { file, event } = await fixture(t);
  let requests = 0;
  const request = async () => {
    requests++;
  };
  const hook = load(request);
  await fs.rename(file, `${file}.original`);
  await fs.symlink(`${file}.original`, file);
  await assert.rejects(hook(event));
  await fs.unlink(file);
  await fs.rename(`${file}.original`, file);
  for (const key of Object.keys(credentials)) {
    const env = { ...credentials };
    delete env[key];
    await assert.rejects(load(request, env)(event));
  }
  assert.equal(requests, 0);
});
