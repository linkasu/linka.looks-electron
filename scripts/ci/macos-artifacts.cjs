// Build-only Mac updater metadata. Never copies, reconstructs or publishes application bytes.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const yaml = require("yaml");

const MiB = 1024 ** 2;
const METADATA = "latest-mac.yml";
const nameFor = (version, arch, extension) => `linka.looks-${version}-mac-${arch}.${extension}`;
function regular(file, maximum) {
  const stat = fs.lstatSync(file);
  assert(
    stat.isFile() && stat.size > 0 && stat.size <= maximum,
    "bounded regular Mac artifact required"
  );
  return stat;
}
function record(directory, name, maximum) {
  const file = path.join(directory, name);
  const stat = regular(file, maximum);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  const sha256 = createHash("sha256");
  const sha512 = createHash("sha512");
  const buffer = Buffer.alloc(64 * 1024);
  let size = 0;
  try {
    const opened = fs.fstatSync(fd);
    assert(opened.isFile() && opened.ino === stat.ino && opened.dev === stat.dev);
    for (let count; (count = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0;) {
      size += count;
      assert(size <= maximum, "Mac artifact exceeds bound");
      sha256.update(buffer.subarray(0, count));
      sha512.update(buffer.subarray(0, count));
    }
    assert.equal(size, stat.size, "Mac artifact changed while hashing");
  } finally {
    fs.closeSync(fd);
  }
  return { name, size, sha256: sha256.digest("hex"), sha512: sha512.digest("base64") };
}
function keys(value, allowed) {
  assert(value && typeof value === "object" && !Array.isArray(value));
  assert(
    Object.keys(value).every((key) => allowed.includes(key)),
    "unsupported Mac metadata field"
  );
}
function verifyMacMetadata(directory, version, arches) {
  assert(
    typeof version === "string" && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version),
    "stable numeric Mac version required"
  );
  assert.notEqual(version, "3.3.1", "legacy Mac carry-forward is not a new candidate");
  assert(
    Array.isArray(arches) &&
      arches.length > 0 &&
      arches.length <= 2 &&
      new Set(arches).size === arches.length &&
      arches.every((arch) => arch === "arm64" || arch === "x64"),
    "one or both unique native Mac architectures required"
  );
  assert(fs.lstatSync(directory).isDirectory(), "regular artifact directory required");
  const expected = [...arches]
    .sort()
    .flatMap((arch) => [nameFor(version, arch, "zip"), nameFor(version, arch, "dmg")]);
  regular(path.join(directory, METADATA), 64 * 1024);
  const metadata = yaml.parse(fs.readFileSync(path.join(directory, METADATA), "utf8"), {
    maxAliasCount: 0,
    uniqueKeys: true
  });
  keys(metadata, [
    "version",
    "files",
    "path",
    "sha512",
    "size",
    "releaseDate",
    "minimumSystemVersion"
  ]);
  assert.equal(metadata.version, version, "Mac updater version mismatch");
  assert.equal(metadata.minimumSystemVersion, "12.0", "Mac updater OS floor mismatch");
  assert(
    typeof metadata.releaseDate === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(metadata.releaseDate) &&
      Number.isFinite(Date.parse(metadata.releaseDate)) &&
      new Date(metadata.releaseDate).toISOString() === metadata.releaseDate,
    "canonical source ISO releaseDate required"
  );
  assert(Array.isArray(metadata.files) && metadata.files.length === expected.length);
  assert.deepEqual(
    metadata.files.map((file) => file?.url).sort(),
    [...expected].sort(),
    "Mac updater URLs must name every expected ZIP and DMG exactly once"
  );
  const assets = [];
  for (const name of expected) assets.push(record(directory, name, 512 * MiB));
  for (const arch of [...arches].sort()) {
    assets.push(record(directory, nameFor(version, arch, "dmg.blockmap"), 16 * MiB));
    const optional = nameFor(version, arch, "zip.blockmap");
    try {
      assets.push(record(directory, optional, 16 * MiB));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  const accepted = new Set([...assets.map((asset) => asset.name), METADATA]);
  for (const name of fs.readdirSync(directory)) {
    if (
      /\.(?:zip|dmg|exe|msi|appx|nupkg|appimage|deb|rpm|blockmap)$/i.test(name) ||
      /^latest.*\.ya?ml$/i.test(name)
    ) {
      assert(accepted.has(name), "foreign, legacy or unexpected release artifact");
    }
  }
  for (const file of metadata.files) {
    keys(file, ["url", "sha512", "size", "blockMapSize"]);
    const actual = assets.find((asset) => asset.name === file.url);
    assert.equal(file.sha512, actual.sha512, "Mac updater sha512 mismatch");
    assert.equal(file.size, actual.size, "Mac updater size mismatch");
    if (file.blockMapSize !== undefined) {
      assert(
        Number.isSafeInteger(file.blockMapSize) &&
          file.blockMapSize > 0 &&
          file.blockMapSize <= actual.size &&
          file.blockMapSize <= 16 * MiB,
        "invalid embedded blockMapSize"
      );
    }
  }
  assert(
    expected.includes(metadata.path) && metadata.path.endsWith(".zip"),
    "Mac legacy primary must be an expected ZIP"
  );
  const primary = metadata.files.find((file) => file.url === metadata.path);
  assert.equal(metadata.sha512, primary.sha512, "Mac legacy primary sha512 mismatch");
  // electron-builder normally omits legacy top-level size; validate it whenever present.
  if (metadata.size !== undefined) {
    assert.equal(metadata.size, primary.size, "Mac legacy primary size mismatch");
  }
  assets.push(record(directory, METADATA, 64 * 1024));
  return { metadata, assets };
}
function mergeMacMetadata(arm64Dir, x64Dir, outputDir, version) {
  const arm = verifyMacMetadata(arm64Dir, version, ["arm64"]).metadata;
  const intel = verifyMacMetadata(x64Dir, version, ["x64"]).metadata;
  assert(fs.lstatSync(outputDir).isDirectory(), "caller-created output directory required");
  const files = ["zip", "dmg"].flatMap((extension) =>
    [intel, arm].map((source) => {
      const entry = source.files.find((file) => file.url.endsWith(`.${extension}`));
      const result = { url: entry.url, sha512: entry.sha512, size: entry.size };
      if (entry.blockMapSize !== undefined) result.blockMapSize = entry.blockMapSize;
      return result;
    })
  );
  const primary = files[0];
  const merged = {
    version,
    files,
    path: primary.url,
    sha512: primary.sha512,
    size: primary.size,
    releaseDate: arm.releaseDate > intel.releaseDate ? arm.releaseDate : intel.releaseDate,
    minimumSystemVersion: "12.0"
  };
  fs.writeFileSync(path.join(outputDir, METADATA), yaml.stringify(merged), {
    flag: "wx",
    mode: 0o600
  });
  return merged;
}
module.exports = { verifyMacMetadata, mergeMacMetadata };
