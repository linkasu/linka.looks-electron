const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const { createRequire } = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { Readable, Transform } = require("node:stream");
const { finished, pipeline } = require("node:stream/promises");
const test = require("node:test");
const lock = require("../../package-lock.json");
const root = path.resolve(__dirname, "../..");

function consumerTar(consumerRequire) {
  const packagePath = consumerRequire.resolve("tar/package.json");
  const location = path.relative(root, path.dirname(packagePath)).split(path.sep).join("/");
  assert.equal(consumerRequire("tar/package.json").version, "8.2.1");
  assert.equal(
    consumerRequire("tar/package.json").version,
    lock.packages[location]?.version,
    location
  );
  assert.ok(consumerRequire.resolve("tar").startsWith(path.dirname(packagePath) + path.sep));
  return consumerRequire("tar");
}

const electronBuilderRequire = createRequire(require.resolve("electron-builder"));
const builderRequire = createRequire(electronBuilderRequire.resolve("app-builder-lib"));
const rebuildRequire = createRequire(builderRequire.resolve("@electron/rebuild"));
const consumers = [
  ["node-gyp", createRequire(require.resolve("node-gyp"))],
  ["@electron/rebuild/node-gyp", createRequire(rebuildRequire.resolve("node-gyp"))],
  ["app-builder-lib", builderRequire]
];

async function extractDownload(tar, body, options, onChunk = () => {}, afterExtract = () => {}) {
  await pipeline(
    body,
    new Transform({
      highWaterMark: 16384,
      transform(chunk, encoding, callback) {
        onChunk(chunk);
        callback(null, chunk);
      }
    }),
    async (source) => {
      await tar.extract({
        ...options,
        input: source.iterator({ destroyOnReturn: false })
      });
      afterExtract();
      // node-gyp13 hashes the entire response, including bytes after the tar EOF.
      await finished(source.resume());
    }
  );
}

for (const [name, consumerRequire] of consumers) {
  test(`${name}: actual tar8 file/input APIs, filtering, full download and cleanup`, async () => {
    if (name !== "app-builder-lib") {
      assert.equal(consumerRequire("./../package.json").version, "13.2.0");
      const install = await fs.readFile(consumerRequire.resolve("./install.js"), "utf8");
      assert.match(install, /input:\s*source\.iterator\(\{\s*destroyOnReturn:\s*false\s*\}\)/);
      assert.match(install, /await finished\(source\.resume\(\)\)/);
    }
    const tar = consumerTar(consumerRequire);
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), "looks-tar-contract-"));
    try {
      const source = path.join(temp, "source");
      await fs.mkdir(path.join(source, "include", "目录"), { recursive: true });
      const bytes = Buffer.from("Заголовок\0header\n", "utf8");
      await fs.writeFile(path.join(source, "include", "目录", "node.h"), bytes);
      await fs.writeFile(path.join(source, "include", "skip.txt"), "not a header");
      const archive = path.join(temp, "headers.tar.gz");
      await tar.create(
        { file: archive, gzip: true, portable: true, cwd: source, prefix: "node-headers" },
        ["include"]
      );
      const plainArchive = path.join(temp, "headers.tar");
      await tar.create(
        { file: plainArchive, portable: true, cwd: source, prefix: "node-headers" },
        ["include"]
      );
      const body = Buffer.concat([await fs.readFile(plainArchive), Buffer.alloc(2 * 1024 * 1024)]);
      for (const mode of name === "app-builder-lib" ? ["file"] : ["file", "input"]) {
        const cwd = path.join(temp, mode);
        await fs.mkdir(cwd);
        const warnings = [];
        const seen = [];
        const options = {
          cwd,
          strip: 1,
          filter(entryPath, entry) {
            seen.push(entryPath);
            return entry.type === "Directory" || entryPath.endsWith(".h");
          },
          onwarn: (...warning) => warnings.push(warning)
        };
        if (mode === "file") {
          const extraction = tar.extract({ ...options, file: archive });
          assert.equal(typeof extraction.then, "function");
          await extraction;
        } else {
          const hash = createHash("sha256");
          let consumed = 0;
          const response = Readable.from(
            (async function* () {
              for (let offset = 0; offset < body.length; offset += 32768) {
                yield body.subarray(offset, offset + 32768);
              }
            })(),
            { highWaterMark: 16384, objectMode: false }
          );
          await extractDownload(
            tar,
            response,
            options,
            (chunk) => {
              consumed += chunk.length;
              hash.update(chunk);
            },
            () => {
              assert.ok(consumed < body.length, "Fixture must leave post-EOF data for final drain");
            }
          );
          assert.equal(consumed, body.length);
          assert.equal(hash.digest("hex"), createHash("sha256").update(body).digest("hex"));
        }
        assert.deepEqual(await fs.readFile(path.join(cwd, "include", "目录", "node.h")), bytes);
        assert.ok((await fs.stat(path.join(cwd, "include", "目录"))).isDirectory());
        await assert.rejects(fs.access(path.join(cwd, "include", "skip.txt")), { code: "ENOENT" });
        assert.ok(seen.some((entry) => entry.endsWith("skip.txt")));
        assert.deepEqual(warnings, []);
      }

      const bundle = "LINKa. смотри.app";
      await fs.mkdir(path.join(source, bundle, "Contents"), { recursive: true });
      await fs.writeFile(path.join(source, bundle, "Contents", "Info.plist"), bytes);
      const appArchive = path.join(temp, "app.tar");
      await tar.create({ file: appArchive, portable: true, cwd: source }, [bundle]);
      const appOut = path.join(temp, "app");
      await fs.mkdir(appOut);
      await tar.extract({ file: appArchive, cwd: appOut });
      assert.deepEqual(
        await fs.readFile(path.join(appOut, bundle, "Contents", "Info.plist")),
        bytes
      );

      await assert.rejects(tar.extract({ file: path.join(temp, "missing.tar"), cwd: appOut }), {
        code: "ENOENT"
      });
      if (name !== "app-builder-lib") {
        const brokenSource = Readable.from(
          (async function* () {
            yield Buffer.alloc(10);
            throw new Error("contract stream cancelled");
          })()
        );
        await assert.rejects(
          extractDownload(tar, brokenSource, { cwd: appOut, strip: 1 }),
          /contract stream cancelled/
        );
        assert.equal(brokenSource.destroyed, true);
      }
    } finally {
      await fs.rm(temp, { recursive: true, force: true });
    }
    await assert.rejects(fs.access(temp), { code: "ENOENT" });
  });
}

test("every locked tar copy is installed at the matching path and version", () => {
  const locations = Object.keys(lock.packages).filter((location) =>
    location.endsWith("node_modules/tar")
  );
  assert.ok(locations.length);
  for (const location of locations) {
    assert.equal(
      require(path.join(root, location, "package.json")).version,
      lock.packages[location].version,
      location
    );
    consumerTar(createRequire(path.join(root, location, "package.json")));
  }
});
