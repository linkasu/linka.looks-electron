// Production resources only. Synthetic unit-test resources are never a fallback.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const https = require("node:https");
const { createHash } = require("node:crypto");
const { Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { architecture } = require("./verify-predictor-resources.cjs");

const limits = {
  "model.lpk": 128 * 1024 * 1024,
  "lp-electron.exe": 16 * 1024 * 1024,
  LICENSE: 1024 * 1024,
  "MODEL_NOTICE.md": 1024 * 1024
};
const hex = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

function regular(file, maximum) {
  const stat = fs.lstatSync(file);
  assert(stat.isFile() && stat.size > 0 && stat.size <= maximum, `invalid regular file: ${file}`);
  return stat;
}

function approval(file, target) {
  const darwin = target !== "win32-x64";
  regular(file, 1024 * 1024);
  const value = JSON.parse(fs.readFileSync(file, "utf8"));
  assert(
    value && /^base-ru-v[0-9]+(?:[.-][a-zA-Z0-9]+)*$/.test(value.releaseTag),
    "approved releaseTag required"
  );
  assert(
    hex(value.modelSha256) && hex(value.binaries?.[target]),
    "approved model and target hashes required"
  );
  const downloadLimits = { ...limits };
  if (darwin) {
    assert.equal(value.releaseTag, "base-ru-v1", "Darwin requires base-ru-v1");
    assert.deepEqual(Object.keys(value.binaries), [target], "one explicit Darwin target required");
    assert(
      Number.isSafeInteger(value.runtimeBytes) &&
        value.runtimeBytes > 0 &&
        value.runtimeBytes <= limits["lp-electron.exe"],
      "invalid approved runtime size"
    );
    delete downloadLimits["lp-electron.exe"];
  } else {
    assert.equal(value.runtimeBytes, undefined, "Windows approval cannot contain offline runtime");
  }
  assert.deepEqual(
    Object.keys(value.downloads || {}).sort(),
    Object.keys(downloadLimits).sort(),
    "exact approved downloads required"
  );
  for (const [name, maximum] of Object.entries(downloadLimits)) {
    const entry = value.downloads[name];
    assert(
      entry &&
        hex(entry.sha256) &&
        Number.isSafeInteger(entry.bytes) &&
        entry.bytes > 0 &&
        entry.bytes <= maximum,
      `invalid approved hash/size: ${name}`
    );
    assert.equal(
      entry.url,
      `https://github.com/linkasu/linka.predictor-rust/releases/download/${value.releaseTag}/${name}`,
      `invalid approved URL: ${name}`
    );
  }
  assert.equal(
    value.downloads["model.lpk"].sha256,
    value.modelSha256,
    "model approval disagreement"
  );
  if (!darwin)
    assert.equal(
      value.downloads["lp-electron.exe"].sha256,
      value.binaries["win32-x64"],
      "binary approval disagreement"
    );
  return value;
}

function response(url, redirects = 0) {
  const parsed = new URL(url);
  assert(
    parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.port,
    "HTTPS without credentials required"
  );
  assert(
    [
      "github.com",
      "release-assets.githubusercontent.com",
      "objects.githubusercontent.com",
      "github-releases.githubusercontent.com"
    ].includes(parsed.hostname),
    "untrusted redirect host"
  );
  assert(redirects <= 5, "too many redirects");
  return new Promise((resolve, reject) => {
    const request = https.get(
      parsed,
      { headers: { "User-Agent": "linka-approved-predictor", "Accept-Encoding": "identity" } },
      (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
          res.destroy();
          try {
            assert(typeof res.headers.location === "string", "missing redirect location");
            resolve(response(new URL(res.headers.location, parsed), redirects + 1));
          } catch (error) {
            reject(error);
          }
        } else if (
          res.statusCode !== 200 ||
          (res.headers["content-encoding"] && res.headers["content-encoding"] !== "identity")
        ) {
          res.destroy();
          reject(new Error("unexpected download response"));
        } else resolve(res);
      }
    );
    request.once("error", reject);
    request.setTimeout(30000, () => request.destroy(new Error("download timeout")));
  });
}

async function download(entry, file) {
  const res = await response(entry.url);
  let bytes = 0;
  const hash = createHash("sha256");
  const meter = new Transform({
    transform(chunk, encoding, callback) {
      bytes += chunk.length;
      if (bytes > entry.bytes) return callback(new Error("download exceeds approved size"));
      hash.update(chunk);
      callback(null, chunk);
    }
  });
  const deadline = setTimeout(() => res.destroy(new Error("download deadline exceeded")), 120000);
  try {
    await pipeline(res, meter, fs.createWriteStream(file, { flags: "wx", mode: 0o600 }));
    assert.equal(bytes, entry.bytes, "download size mismatch");
    assert.equal(hash.digest("hex"), entry.sha256, "download hash mismatch");
  } finally {
    clearTimeout(deadline);
  }
}

async function verifyFile(file, entry, maximum) {
  assert.equal(regular(file, maximum).size, entry.bytes, `resource size mismatch: ${file}`);
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  assert.equal(hash.digest("hex"), entry.sha256, `resource hash mismatch: ${file}`);
}

function outside(file, directory) {
  const relative = path.relative(directory, fs.realpathSync(file));
  assert(
    relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative),
    "trusted approval and runtime input must be outside packaged resources"
  );
}

async function validate(root, manifest, target) {
  const directory = path.join(root, "predictor-resources");
  const darwin = target !== "win32-x64";
  const entries = { ...manifest.downloads };
  if (darwin)
    entries["lp-electron"] = { bytes: manifest.runtimeBytes, sha256: manifest.binaries[target] };
  assert(fs.lstatSync(directory).isDirectory(), "predictor-resources must not be a symlink");
  assert.deepEqual(
    fs.readdirSync(directory).sort(),
    Object.keys(entries).sort(),
    "unexpected or missing resources; refusing to overwrite local files"
  );
  for (const [name, entry] of Object.entries(entries)) {
    const file = path.join(directory, name);
    await verifyFile(file, entry, limits[name] || limits["lp-electron.exe"]);
  }
  const binary = path.join(directory, darwin ? "lp-electron" : "lp-electron.exe");
  if (darwin) assert(fs.statSync(binary).mode & 0o111, "missing macOS executable bit");
  architecture(binary, ...target.split("-"));
}

async function stage(root, approvalPath, target = "win32-x64", runtimeFile) {
  assert(
    ["win32-x64", "darwin-arm64", "darwin-x64"].includes(target),
    `unsupported predictor target: ${target}`
  );
  const darwin = target !== "win32-x64";
  if (darwin) {
    assert(
      typeof approvalPath === "string" && typeof runtimeFile === "string",
      "Darwin requires explicit approval and offline runtime input"
    );
  } else {
    assert.equal(runtimeFile, undefined, "Windows cannot use offline runtime input");
  }
  root = fs.realpathSync(root);
  approvalPath = path.resolve(approvalPath ?? path.join(root, "build/predictor-approval.json"));
  const manifest = approval(approvalPath, target); // Validate every approval field before network or staging.
  const destination = path.join(root, "predictor-resources");
  const canonicalDestination = fs.existsSync(destination)
    ? fs.realpathSync(destination)
    : destination;
  outside(approvalPath, canonicalDestination);
  if (darwin) {
    // The caller must qualify artifact origin before issuing this trusted approval.
    outside(runtimeFile, canonicalDestination);
    await verifyFile(
      runtimeFile,
      { bytes: manifest.runtimeBytes, sha256: manifest.binaries[target] },
      limits["lp-electron.exe"]
    );
    architecture(runtimeFile, ...target.split("-"));
  }
  try {
    fs.lstatSync(destination);
    await validate(root, manifest, target);
    return;
  } catch (error) {
    if (error.code !== "ENOENT" || fs.existsSync(destination)) throw error;
  }
  const owned = fs.mkdtempSync(path.join(root, ".predictor-stage-"));
  const prepared = path.join(owned, "predictor-resources");
  let reserved = false;
  try {
    fs.mkdirSync(prepared);
    for (const [name, entry] of Object.entries(manifest.downloads))
      await download(entry, path.join(prepared, name));
    if (darwin) {
      const binary = path.join(prepared, "lp-electron");
      fs.copyFileSync(runtimeFile, binary, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(binary, 0o755);
    }
    await validate(owned, manifest, target);
    // POSIX rename replaces empty directories; Windows directory rename refuses existing targets.
    if (process.platform !== "win32") {
      fs.mkdirSync(destination);
      reserved = true;
    }
    fs.renameSync(prepared, destination);
    reserved = false;
  } finally {
    if (reserved) fs.rmdirSync(destination);
    fs.rmSync(owned, { recursive: true, force: true });
  }
}

if (require.main === module) {
  Promise.resolve()
    .then(() => {
      const args = process.argv.slice(2);
      const root = path.resolve(__dirname, "../..");
      if (args.length) {
        const usage =
          "usage: --target darwin-arm64|darwin-x64 --approval ABS_PATH --runtime ABS_PATH";
        assert.equal(args.length, 6, usage);
        const options = {};
        for (let i = 0; i < args.length; i += 2) {
          assert(["--target", "--approval", "--runtime"].includes(args[i]), usage);
          assert(!Object.hasOwn(options, args[i]), usage);
          options[args[i]] = args[i + 1];
        }
        assert(["darwin-arm64", "darwin-x64"].includes(options["--target"]), usage);
        assert(
          path.isAbsolute(options["--approval"]) && path.isAbsolute(options["--runtime"]),
          "explicit approval/runtime paths must be absolute"
        );
        return stage(root, options["--approval"], options["--target"], options["--runtime"]);
      }
      assert(
        process.platform === "win32" && process.arch === "x64",
        "4.x packaging supports only Windows x64; macOS remains frozen at 3.3.1"
      );
      return stage(root);
    })
    .catch((error) => {
      console.error(`Approved predictor staging BLOCKED: ${error.message}`);
      process.exitCode = 1;
    });
}
module.exports = { stage };
