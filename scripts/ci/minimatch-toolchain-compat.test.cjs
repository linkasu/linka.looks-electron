const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const manifest = require("../../package.json");
const lock = require("../../package-lock.json");
const root = path.resolve(__dirname, "../..");

function consumerMatcher(consumerRequire) {
  const packagePath = consumerRequire.resolve("minimatch/package.json");
  const location = path.relative(root, path.dirname(packagePath)).split(path.sep).join("/");
  assert.equal(
    consumerRequire("minimatch/package.json").version,
    lock.packages[location]?.version,
    location
  );
  assert.ok(consumerRequire.resolve("minimatch").startsWith(path.dirname(packagePath) + path.sep));
  return consumerRequire("minimatch");
}

const electronBuilderRequire = createRequire(require.resolve("electron-builder"));
const builderRequire = createRequire(electronBuilderRequire.resolve("app-builder-lib"));
const { Minimatch } = consumerMatcher(builderRequire);
const { hasMagic, createFilter } = builderRequire("./util/filter.js");
const { FileMatcher } = builderRequire("./fileMatcher.js");
const source = path.resolve("contract-resources");
const stat = (directory = false) => ({ isDirectory: () => directory });

test("app-builder-lib actual filter preserves set, negate, partial and ordered re-inclusion", () => {
  assert.equal(hasMagic(new Minimatch("model.lpk", { dot: true })), false);
  assert.equal(hasMagic(new Minimatch("**/*.node", { dot: true })), true);
  assert.equal(hasMagic(new Minimatch("{model,other}.lpk", { dot: true })), true);
  const patterns = ["**/*", "!build/**/*", "build/Release/*.node"].map(
    (pattern) => new Minimatch(pattern, { dot: true })
  );
  assert.deepEqual(
    patterns.map((pattern) => pattern.negate),
    [false, true, false]
  );
  const filter = createFilter(source, patterns);
  const accepts = (file, directory) =>
    filter(path.join(source, ...file.split("/")), stat(directory));
  assert.equal(accepts("build/Release/usb.node"), true);
  assert.equal(accepts("build/Debug/usb.node"), false);
  assert.equal(accepts("build/Release/usb.pdb"), false);
  assert.equal(accepts(".config"), true);
  assert.equal(accepts("目录/Клавиатура.linka"), true);
  assert.equal(accepts("node_modules", true), false);
  const partial = createFilter(source, [new Minimatch("build/Release/*.node", { dot: true })]);
  assert.equal(partial(path.join(source, "build"), stat(true)), true);
  assert.equal(partial(path.join(source, "build", "Release"), stat(true)), true);
  assert.equal(partial(path.join(source, "build", "Debug"), stat(true)), false);
  assert.equal(partial(path.join(source, "build"), stat(false)), false);
});

test("actual FileMatcher applies current extraResources filters and normalized Windows paths", () => {
  const filterFor = (from) => {
    const config = manifest.build.extraResources.find((entry) => entry.from === from);
    assert.ok(config, `Missing resource config: ${from}`);
    return new FileMatcher(source, source, (value) => value, config.filter).createFilter();
  };
  const resources = filterFor("./extraResources/");
  for (const [file, expected] of [
    ["media/привет.mp3", true],
    [".hidden", true],
    ["bubble-backend", false],
    ["bubble-backend/Linka.TobiiBackend.exe", false],
    ["defaultSets/Клавиатура.linka", true],
    ["defaultSets/Крупная клавиатура/набор.linka", true],
    ["defaultSets/цифры знаки.linka", true],
    ["defaultSets/other.linka", false]
  ]) {
    assert.equal(resources(path.join(source, ...file.split("/")), stat()), expected, file);
  }
  const predictor = filterFor("./predictor-resources/");
  assert.equal(predictor(path.join(source, "model.lpk"), stat()), true);
  assert.equal(predictor(path.join(source, "unapproved.bin"), stat()), false);
  const windowsMatcher = new FileMatcher(source, source, (value) => value, [
    "**\\*",
    "!build\\**\\*",
    "build\\Release\\*.node"
  ]).createFilter();
  assert.equal(windowsMatcher(path.join(source, "build", "Release", "usb.node"), stat()), true);
  assert.equal(windowsMatcher(path.join(source, "build", "Debug", "usb.node"), stat()), false);
  const usb = filterFor("./node_modules/usb/");
  assert.equal(usb(path.join(source, "build", "Release", "usb.node"), stat()), true);
  assert.equal(usb(path.join(source, "build", "Debug", "usb.node"), stat()), false);
});

test("universal named minimatch preserves nested matchBase for native modules", () => {
  const { minimatch } = consumerMatcher(
    createRequire(builderRequire.resolve("@electron/universal"))
  );
  assert.equal(minimatch("nested/目录/addon.node", "*.node", { matchBase: true }), true);
  assert.equal(minimatch("nested/目录/addon.dll", "*.node", { matchBase: true }), false);
});

for (const consumer of ["editorconfig", "eslint", "@eslint/config-array"]) {
  test(`${consumer}: consumer-resolved named matcher APIs`, () => {
    const { Minimatch: ConsumerMinimatch, minimatch } = consumerMatcher(
      createRequire(require.resolve(consumer))
    );
    assert.equal(minimatch("目录/.config", "**/*", { dot: true }), true);
    assert.equal(minimatch("build/Debug/a.node", "!build/Debug/**"), false);
    const matcher = new ConsumerMinimatch("目录/**/*.node", { dot: true });
    assert.equal(matcher.match("目录", true), true);
    assert.equal(matcher.match("目录/вложенный/a.node"), true);
    assert.equal(matcher.match("目录/вложенный/a.dll"), false);
  });
}

test("obsolete cacache/glob10 closure is absent; safe minimatch3/5 remain unchanged and callable", () => {
  for (const name of ["cacache", "make-fetch-happen"]) {
    assert.equal(
      Object.keys(lock.packages).some((location) => location.endsWith(`node_modules/${name}`)),
      false,
      name
    );
    assert.throws(() => require.resolve(name), { code: "MODULE_NOT_FOUND" });
  }
  assert.equal(
    Object.entries(lock.packages).some(
      ([location, entry]) =>
        location.endsWith("node_modules/glob") && entry.version.startsWith("10.")
    ),
    false
  );
  const safe = {
    "node_modules/minimatch": "3.1.5",
    "node_modules/filelist/node_modules/minimatch": "5.1.9",
    "node_modules/js-beautify/node_modules/minimatch": "5.1.9"
  };
  for (const [location, version] of Object.entries(safe)) {
    assert.equal(lock.packages[location]?.version, version, location);
  }
  for (const consumer of ["glob", "filelist", "js-beautify"]) {
    const minimatch = consumerMatcher(createRequire(require.resolve(consumer)));
    assert.equal(typeof minimatch, "function", consumer);
    assert.equal(minimatch("目录/a.node", "**/*.node"), true);
    assert.equal(minimatch("目录/a.dll", "**/*.node"), false);
  }
});

test("every locked minimatch copy is installed at the matching path and version", () => {
  const locations = Object.keys(lock.packages).filter((location) =>
    location.endsWith("node_modules/minimatch")
  );
  assert.ok(locations.length);
  for (const location of locations) {
    assert.equal(
      require(path.join(root, location, "package.json")).version,
      lock.packages[location].version,
      location
    );
    consumerMatcher(createRequire(path.join(root, location, "package.json")));
  }
});
