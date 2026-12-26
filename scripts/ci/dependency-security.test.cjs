const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const test = require("node:test");
const lock = require("../../package-lock.json");
const advisories = require("./fixtures/dependency-advisories.json");
const electronBuilderRequire = createRequire(require.resolve("electron-builder"));
const builderRequire = createRequire(electronBuilderRequire.resolve("app-builder-lib"));
const semver = builderRequire("semver");

function copies(packages, name) {
  return Object.entries(packages).filter(([location]) => location.endsWith(`node_modules/${name}`));
}

function vulnerableCopies(packages, advisory) {
  const range = advisory.vulnerableRange.replaceAll(",", " ");
  assert.ok(semver.validRange(range), `Invalid range: ${advisory.vulnerableRange}`);
  return copies(packages, advisory.package).filter(([, entry]) => {
    assert.ok(semver.valid(entry.version), `Invalid version: ${entry.version}`);
    return semver.satisfies(entry.version, range);
  });
}

test("advisories contain exactly the 28 reviewed records, as data only", () => {
  assert.equal(advisories.length, 28);
  assert.equal(new Set(advisories.map(({ number }) => number)).size, 28);
  for (const advisory of advisories) {
    assert.deepEqual(Object.keys(advisory).sort(), [
      "ghsa",
      "number",
      "package",
      "vulnerableRange"
    ]);
    assert.ok(Number.isInteger(advisory.number));
    assert.match(advisory.package, /^(?:@[a-z0-9-]+\/)?[a-z0-9-]+$/);
    assert.match(advisory.ghsa, /^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/);
    assert.equal(typeof advisory.vulnerableRange, "string");
  }
});

test("negative control finds a vulnerable nested copy even when the root is safe", () => {
  const packages = {
    "node_modules/tar": { version: "8.2.1" },
    "node_modules/parent/node_modules/tar": { version: "7.5.24" }
  };
  assert.deepEqual(
    vulnerableCopies(packages, { package: "tar", vulnerableRange: "< 8.0.2" }).map(([p]) => p),
    ["node_modules/parent/node_modules/tar"]
  );
});

for (const advisory of advisories) {
  test(`#${advisory.number} ${advisory.package} ${advisory.ghsa}`, () => {
    assert.ok(copies(lock.packages, advisory.package).length, "Reviewed package missing from lock");
    assert.deepEqual(
      vulnerableCopies(lock.packages, advisory).map(([location, { version }]) => ({
        location,
        version
      })),
      [],
      `Vulnerable copies of ${advisory.package} (${advisory.vulnerableRange})`
    );
  });
}
