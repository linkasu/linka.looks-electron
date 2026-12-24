const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const yaml = require("yaml");
const { verifyMacMetadata, mergeMacMetadata } = require("./macos-artifacts.cjs");

const version = "4.5.1";
const assetName = (arch, extension) => `linka.looks-${version}-mac-${arch}.${extension}`;
function fixture(t, arches = ["arm64"]) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "macos-artifacts-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const files = [];
  for (const arch of arches) {
    for (const extension of ["zip", "dmg"]) {
      const url = assetName(arch, extension);
      const bytes = Buffer.from(`signed fixture ${url}`);
      fs.writeFileSync(path.join(directory, url), bytes);
      files.push({
        url,
        sha512: createHash("sha512").update(bytes).digest("base64"),
        size: bytes.length,
        blockMapSize: 2
      });
    }
    fs.writeFileSync(path.join(directory, assetName(arch, "dmg.blockmap")), "map");
  }
  const primary = files[0];
  const metadata = {
    version,
    files,
    path: primary.url,
    sha512: primary.sha512,
    minimumSystemVersion: "12.0",
    releaseDate: "2026-12-24T10:00:00.000Z"
  };
  const save = () =>
    fs.writeFileSync(path.join(directory, "latest-mac.yml"), yaml.stringify(metadata));
  save();
  return { directory, metadata, save };
}
for (const arches of [["arm64"], ["x64"], ["arm64", "x64"], ["x64", "arm64"]]) {
  test(`verifies exact native metadata ${arches.join("+")}`, (t) => {
    const f = fixture(t, arches);
    const result = verifyMacMetadata(f.directory, version, arches);
    assert.deepEqual(result.metadata, f.metadata);
    assert.equal(result.assets.length, arches.length * 3 + 1);
    assert(result.assets.every((asset) => asset.size > 0 && /^[a-f0-9]{64}$/.test(asset.sha256)));
  });
}
test("optional ZIP blockmap is accepted only when present and never required by metadata", (t) => {
  const f = fixture(t);
  assert(
    !verifyMacMetadata(f.directory, version, ["arm64"]).assets.some((asset) =>
      asset.name.endsWith(".zip.blockmap")
    )
  );
  fs.writeFileSync(path.join(f.directory, assetName("arm64", "zip.blockmap")), "zip map");
  assert(
    verifyMacMetadata(f.directory, version, ["arm64"]).assets.some((asset) =>
      asset.name.endsWith(".zip.blockmap")
    )
  );
  f.metadata.files[0].blockMapFile = assetName("arm64", "zip.blockmap");
  f.save();
  assert.throws(() => verifyMacMetadata(f.directory, version, ["arm64"]));
});
for (const [label, change] of [
  [
    "wrong version",
    (f) => {
      f.metadata.version = "3.3.1";
    }
  ],
  [
    "wrong architecture",
    (f) => {
      f.metadata.files[0].url = assetName("x64", "zip");
    }
  ],
  [
    "wrong hash",
    (f) => {
      f.metadata.files[0].sha512 = "x".repeat(88);
    }
  ],
  [
    "wrong size",
    (f) => {
      f.metadata.files[0].size++;
    }
  ],
  [
    "duplicate URL",
    (f) => {
      f.metadata.files[1] = { ...f.metadata.files[0] };
    }
  ],
  [
    "relative path",
    (f) => {
      f.metadata.files[0].url = `../${f.metadata.files[0].url}`;
    }
  ],
  [
    "absolute URL",
    (f) => {
      f.metadata.files[0].url = `https://example.com/${f.metadata.files[0].url}`;
    }
  ],
  [
    "query",
    (f) => {
      f.metadata.files[0].url += "?download=1";
    }
  ],
  [
    "wrong OS floor",
    (f) => {
      f.metadata.minimumSystemVersion = "11.0";
    }
  ],
  [
    "numeric OS floor",
    (f) => {
      f.metadata.minimumSystemVersion = 12;
    }
  ],
  [
    "missing OS floor",
    (f) => {
      delete f.metadata.minimumSystemVersion;
    }
  ],
  [
    "DMG primary",
    (f) => {
      f.metadata.path = assetName("arm64", "dmg");
    }
  ],
  [
    "wrong primary hash",
    (f) => {
      f.metadata.sha512 = "bad";
    }
  ],
  [
    "wrong primary size",
    (f) => {
      f.metadata.size = 1;
    }
  ],
  [
    "invalid date",
    (f) => {
      f.metadata.releaseDate = "2026-02-30T00:00:00.000Z";
    }
  ],
  [
    "unbounded block map",
    (f) => {
      f.metadata.files[0].blockMapSize = 2 ** 30;
    }
  ],
  [
    "nonpositive block map",
    (f) => {
      f.metadata.files[0].blockMapSize = 0;
    }
  ]
]) {
  test(`rejects ${label}`, (t) => {
    const f = fixture(t);
    change(f);
    f.save();
    assert.throws(() => verifyMacMetadata(f.directory, version, ["arm64"]));
  });
}
for (const extension of ["zip", "dmg", "dmg.blockmap"]) {
  test(`rejects missing ${extension}`, (t) => {
    const f = fixture(t);
    fs.unlinkSync(path.join(f.directory, assetName("arm64", extension)));
    assert.throws(() => verifyMacMetadata(f.directory, version, ["arm64"]));
  });
}
test("rejects foreign, Windows and legacy assets even if metadata omits them", (t) => {
  const f = fixture(t);
  for (const extra of [
    assetName("x64", "zip"),
    "linka.looks-3.3.1-mac-arm64.zip",
    "linka.looks-4.5.1-win-x64.exe",
    "latest.yml"
  ]) {
    fs.writeFileSync(path.join(f.directory, extra), "unaccepted");
    assert.throws(() => verifyMacMetadata(f.directory, version, ["arm64"]), extra);
    fs.unlinkSync(path.join(f.directory, extra));
  }
});
test("rejects symlinks, oversized assets, oversized YAML and duplicate YAML keys", (t) => {
  const f = fixture(t);
  const binary = path.join(f.directory, assetName("arm64", "zip"));
  fs.renameSync(binary, binary + ".original");
  fs.symlinkSync(binary + ".original", binary);
  assert.throws(() => verifyMacMetadata(f.directory, version, ["arm64"]));
  fs.unlinkSync(binary);
  fs.renameSync(binary + ".original", binary);
  fs.truncateSync(binary, 512 * 1024 ** 2 + 1);
  assert.throws(() => verifyMacMetadata(f.directory, version, ["arm64"]));
  const metadata = path.join(f.directory, "latest-mac.yml");
  fs.writeFileSync(metadata, "x".repeat(65537));
  assert.throws(() => verifyMacMetadata(f.directory, version, ["arm64"]));
  fs.writeFileSync(metadata, "version: 4.5.1\nversion: 4.5.1\n");
  assert.throws(() => verifyMacMetadata(f.directory, version, ["arm64"]));
});
test("only stable numeric versions and unique native architectures are accepted", (t) => {
  const f = fixture(t);
  for (const bad of ["v4.5.1", "4.5.1-beta.1", "04.5.1", "3.3.1"]) {
    assert.throws(() => verifyMacMetadata(f.directory, bad, ["arm64"]));
  }
  for (const bad of [[], ["arm64", "arm64"], ["universal"], ["x64", "arm64", "x64"]]) {
    assert.throws(() => verifyMacMetadata(f.directory, version, bad));
  }
});
test("merges only metadata, preserves block maps and uses x64 ZIP legacy fallback", (t) => {
  const arm = fixture(t);
  const intel = fixture(t, ["x64"]);
  intel.metadata.releaseDate = "2026-12-24T11:00:00.000Z";
  intel.metadata.size = intel.metadata.files[0].size;
  intel.save();
  const output = fs.mkdtempSync(path.join(os.tmpdir(), "macos-merged-test-"));
  t.after(() => fs.rmSync(output, { recursive: true, force: true }));
  mergeMacMetadata(arm.directory, intel.directory, output, version);
  assert.deepEqual(fs.readdirSync(output), ["latest-mac.yml"]);
  const bytes = fs.readFileSync(path.join(output, "latest-mac.yml"));
  const metadata = yaml.parse(bytes.toString());
  assert.equal(metadata.path, assetName("x64", "zip"));
  assert.equal(metadata.sha512, intel.metadata.files[0].sha512);
  assert.equal(metadata.size, intel.metadata.files[0].size);
  assert.equal(metadata.minimumSystemVersion, "12.0");
  assert.equal(metadata.releaseDate, intel.metadata.releaseDate);
  assert(metadata.files.every((file) => file.blockMapSize === 2));
  assert.throws(() => mergeMacMetadata(arm.directory, intel.directory, output, version));
  assert.deepEqual(fs.readFileSync(path.join(output, "latest-mac.yml")), bytes);
  for (const f of [arm, intel]) {
    for (const asset of verifyMacMetadata(f.directory, version, f === arm ? ["arm64"] : ["x64"])
      .assets) {
      if (asset.name !== "latest-mac.yml") {
        fs.copyFileSync(path.join(f.directory, asset.name), path.join(output, asset.name));
      }
    }
  }
  verifyMacMetadata(output, version, ["arm64", "x64"]);
  const second = fs.mkdtempSync(path.join(os.tmpdir(), "macos-merged-test-"));
  t.after(() => fs.rmSync(second, { recursive: true, force: true }));
  mergeMacMetadata(arm.directory, intel.directory, second, version);
  assert.deepEqual(fs.readFileSync(path.join(second, "latest-mac.yml")), bytes);
});
