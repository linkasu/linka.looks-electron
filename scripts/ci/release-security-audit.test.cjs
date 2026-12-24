const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createHash } = require("node:crypto");
const { verify } = require("./release-security-audit.cjs");

function fixture() {
  const lock = Buffer.from(
    JSON.stringify({
      packages: {
        "": { version: "4.0.0" },
        "node_modules/vue": { version: "3.5.44" },
        "node_modules/@vue/server-renderer": { version: "3.5.44" },
        "node_modules/@linkasu/tobii-electron": {
          version: "0.2.20",
          resolved:
            "https://github.com/linkasu/linka-tobii-electron/releases/download/v0.2.20/linkasu-tobii-electron-0.2.20.tgz",
          integrity:
            "sha512-yufRSOOczxIdcYAornz3TytKRfCQf+FbD8ZuqrS9qj02sPJrr1xs8hy2pMtUphwP9s+gVqLXEXoDxACmGbeg0w=="
        },
        "node_modules/readdir-glob/node_modules/minimatch": { version: "11.0.13" },
        "node_modules/archiver": { version: "8.0.0" },
        "node_modules/readdir-glob": { version: "4.0.0" },
        "node_modules/zip-stream": { version: "7.0.5" },
        "node_modules/electron-updater": { version: "6.8.11" },
        "node_modules/electron-updater/node_modules/semver": { version: "7.8.6" },
        "node_modules/node-gyp": { version: "11.5.0", dev: true }
      }
    })
  );
  const installer = { name: "linka.looks-4.0.0-win-x64.exe", sha256: "c".repeat(64) };
  const inventory = {
    schema: 1,
    builder: "26.16.1",
    app: "a".repeat(40),
    tooling: "b".repeat(40),
    lockSha256: createHash("sha256").update(lock).digest("hex"),
    pins: Object.entries(JSON.parse(lock).packages).map(([path, pkg]) => ({ path, ...pkg })),
    installers: [installer],
    packaged: [
      {
        target: "dist/win-unpacked/resources",
        asarSha256: "d".repeat(64),
        packages: [
          { path: "package.json", name: "linka.looks", version: "4.0.0" },
          {
            path: "node_modules/readdir-glob/node_modules/minimatch/package.json",
            name: "minimatch",
            version: "11.0.13"
          },
          {
            path: "node_modules/@linkasu/tobii-electron/native/tobiifree-native/package.json",
            name: "@linka/tobiifree-native",
            version: "0.0.1"
          },
          {
            path: "node_modules/@linkasu/tobii-electron/package.json",
            name: "@linkasu/tobii-electron",
            version: "0.2.20"
          }
        ]
      }
    ]
  };
  const provenance = {
    schema: 1,
    version: "4.0.0",
    platform: "windows",
    run: "123",
    app: inventory.app,
    tooling: inventory.tooling,
    files: [installer]
  };
  const audit = {
    auditReportVersion: 2,
    metadata: { vulnerabilities: { total: 0 } },
    vulnerabilities: {}
  };
  return { inventory, provenance, audit, lock };
}

test("binds a clean audit to inventory, exact lock and provenance without accepting release risk", () => {
  const f = fixture();
  const result = verify(f);
  assert.equal(result.status, "REVIEWED_SOURCE_ONLY");
  assert.equal(result.remainingFindings, 0);
  assert.equal(result.sourceSubpackages[0].classification, "SOURCE_SUBPACKAGE");
  assert.equal(
    result.sourceSubpackages[0].parentArchiveSha256,
    "998f0e7c2e4653f3a089ba6b9987d0b13bf167a295837c010703c706a955c337"
  );
});

function changeLock(f, mutate) {
  const lock = JSON.parse(f.lock);
  mutate(lock.packages);
  f.lock = Buffer.from(JSON.stringify(lock));
  f.inventory.lockSha256 = createHash("sha256").update(f.lock).digest("hex");
  f.inventory.pins = Object.entries(lock.packages).map(([path, pkg]) => ({ path, ...pkg }));
}

for (const name of ["archiver", "archiver-utils", "glob", "minimatch", "semver", "other"])
  test(`rejects any production finding: ${name}`, () => {
    const f = fixture();
    f.audit.vulnerabilities[name] = {
      name,
      severity: "moderate",
      nodes: [`node_modules/${name}`],
      via: ["minimatch"]
    };
    f.audit.metadata.vulnerabilities.total = 1;
    assert.throws(() => verify(f), /production vulnerabilities must be fixed/);
  });

test("root application version is generic but exact across lock, ASAR and installer", () => {
  const f = fixture();
  f.provenance.version = "4.2.1";
  changeLock(f, (packages) => {
    packages[""].version = "4.2.1";
  });
  f.inventory.packaged[0].packages[0].version = "4.2.1";
  f.inventory.installers[0].name = "linka.looks-4.2.1-win-x64.exe";
  assert.equal(verify(f).remainingFindings, 0);
  f.inventory.packaged[0].packages[0].version = "4.0.0";
  assert.throws(() => verify(f));
  f.inventory.packaged[0].packages[0].version = "4.2.1";
  changeLock(f, (packages) => {
    packages[""].version = "4.0.0";
  });
  assert.throws(() => verify(f));
});

for (const [name, mutate] of [
  [
    "previously reviewed but superseded Tobii archive",
    (f) =>
      changeLock(f, (packages) => {
        packages["node_modules/@linkasu/tobii-electron"] = {
          version: "0.2.17",
          resolved:
            "https://github.com/linkasu/linka-tobii-electron/releases/download/v0.2.17/linkasu-tobii-electron-0.2.17.tgz",
          integrity:
            "sha512-LqhUCB90euN/QR/aGY9A+mP7j7Wq8no2qrxN682JvrxV7oP8IQx/9/VxU6u3cAe6DFHbi39J3R+N0swgLrjmgQ=="
        };
      })
  ],
  [
    "source subpackage without packaged parent",
    (f) => {
      f.inventory.packaged[0].packages.pop();
    }
  ],
  [
    "different Tobii archive",
    (f) =>
      changeLock(f, (packages) => {
        packages["node_modules/@linkasu/tobii-electron"].integrity = "sha512-replaced";
      })
  ],
  [
    "different Tobii URL",
    (f) =>
      changeLock(f, (packages) => {
        packages["node_modules/@linkasu/tobii-electron"].resolved =
          "https://example.com/repacked.tgz";
      })
  ],
  [
    "installed optional native module",
    (f) =>
      changeLock(f, (packages) => {
        packages["node_modules/@linka/tobiifree-native"] = { version: "0.0.1", optional: true };
      })
  ],
  [
    "shipped installed native module",
    (f) => {
      f.inventory.packaged[0].packages[2].path =
        "node_modules/@linka/tobiifree-native/package.json";
    }
  ],
  [
    "changed source subpackage version",
    (f) => {
      f.inventory.packaged[0].packages[2].version = "0.0.2";
    }
  ],
  [
    "returned production node-gyp chain",
    (f) =>
      changeLock(f, (packages) => {
        packages["node_modules/node-gyp"].dev = false;
      })
  ],
  [
    "shipped dev node-gyp",
    (f) => {
      f.inventory.packaged[0].packages.push({
        path: "node_modules/node-gyp/package.json",
        name: "node-gyp",
        version: "11.5.0"
      });
    }
  ],
  [
    "returned production glob chain",
    (f) =>
      changeLock(f, (packages) => {
        packages["node_modules/glob"] = { version: "7.2.3" };
      })
  ],
  [
    "vulnerable updater semver even with an empty audit",
    (f) =>
      changeLock(f, (packages) => {
        packages["node_modules/electron-updater/node_modules/semver"].version = "7.7.4";
      })
  ],
  [
    "unreviewed archive matcher even with an empty audit",
    (f) =>
      changeLock(f, (packages) => {
        packages["node_modules/readdir-glob/node_modules/minimatch"].version = "10.2.6";
      })
  ],
  [
    "new packaged version",
    (f) => {
      f.inventory.packaged[0].packages[1].version = "11.0.12";
    }
  ],
  [
    "stale lock",
    (f) => {
      f.lock = Buffer.from("{}");
    }
  ],
  [
    "stale pin",
    (f) => {
      f.inventory.pins.find((pin) => pin.path === "node_modules/vue").version = "3.5.34";
    }
  ],
  [
    "different source",
    (f) => {
      f.provenance.app = "e".repeat(40);
    }
  ],
  [
    "different installer",
    (f) => {
      f.provenance.files[0] = { ...f.provenance.files[0], sha256: "f".repeat(64) };
    }
  ],
  [
    "incomplete audit",
    (f) => {
      f.audit.metadata.vulnerabilities.total = 1;
    }
  ]
]) {
  test(`rejects ${name}`, () => {
    const f = fixture();
    mutate(f);
    assert.throws(() => verify(f));
  });
}

test("archiver directory preserves literal glob-looking filenames", async () => {
  const fs = require("node:fs/promises");
  const { tmpdir } = require("node:os");
  const path = require("node:path");
  const { ZipArchive } = await import("archiver");
  const AdmZip = require("adm-zip");
  const root = await fs.mkdtemp(path.join(tmpdir(), "linka-a02-"));
  try {
    const filename = "{glob,parts}[x].txt";
    await fs.writeFile(path.join(root, filename), "content");
    const archive = new ZipArchive({ zlib: { level: 9 } });
    const chunks = [];
    const complete = new Promise((resolve, reject) => {
      archive.on("data", (chunk) => chunks.push(chunk));
      archive.once("end", resolve);
      archive.once("error", reject);
    });
    archive.directory(root, false);
    await archive.finalize();
    await complete;
    assert.deepEqual(
      new AdmZip(Buffer.concat(chunks)).getEntries().map((entry) => entry.entryName),
      [filename]
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("missing runtime node-gyp-build binding throws without spawning a compiler", async () => {
  const fs = require("node:fs/promises");
  const { tmpdir } = require("node:os");
  const { join } = require("node:path");
  const childProcess = require("node:child_process");
  const { createRequire } = require("node:module");
  const trackerRequire = createRequire(require.resolve("@linkasu/tobii-electron/main"));
  const usbRequire = createRequire(trackerRequire.resolve("usb"));
  const root = await fs.mkdtemp(join(tmpdir(), "linka-a02-empty-native-"));
  const methods = ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"];
  const original = methods.map((name) => childProcess[name]);
  let calls = 0;
  try {
    for (const name of methods)
      childProcess[name] = () => {
        calls++;
        throw new Error("unexpected runtime compiler process");
      };
    assert.throws(
      () => usbRequire("node-gyp-build/node-gyp-build.js")(root),
      /No native build was found/
    );
    assert.equal(calls, 0);
  } finally {
    methods.forEach((name, index) => {
      childProcess[name] = original[index];
    });
    await fs.rm(root, { recursive: true, force: true });
  }
});
