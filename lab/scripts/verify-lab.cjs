// Fails the lab build if the packaged app could touch the installed «LINKa. смотри»:
// wrong app identity, an update feed, the product tobii pipe, or the real updater.
const assert = require("node:assert/strict");
const { existsSync, readdirSync } = require("node:fs");
const { join, resolve } = require("node:path");
const asar = require("@electron/asar");

const release = resolve(process.env.LAB_OUTPUT || resolve(__dirname, "../dist/release"));
const unpacked = readdirSync(release).find((name) => /^win.*-unpacked$/.test(name));
assert(unpacked, `win-unpacked is missing in ${release}`);
const resources = join(release, unpacked, "resources");
const archive = join(resources, "app.asar");

const pkg = JSON.parse(asar.extractFile(archive, "package.json").toString("utf8"));
assert.equal(pkg.name, "linka.looks.lab", "packaged name must be the lab name");
assert.equal(pkg.main, "lab/dist-electron/main.js", "packaged entry must be the lab entry");
assert.match(pkg.version, /-lab$/, "lab version must be marked -lab");
assert(!existsSync(join(resources, "app-update.yml")), "lab must not contain an update feed");

const bundle = asar
  .listPackage(archive)
  .filter((file) => /[\\/]lab[\\/]dist-electron[\\/][^\\/]+\.js$/.test(file))
  .map((file) => asar.extractFile(archive, file.replace(/^[\\/]/, "")).toString("utf8"))
  .join("\n");
assert(bundle.includes("linka.looks.lab"), "lab profile name is missing from the main bundle");
assert(bundle.includes("su.linka.looks.lab.tobiifree"), "lab tobii pipe patch was not applied");
assert(!bundle.includes('"su.linka.looks.tobiifree"'), "product tobii pipe leaked into the lab");
assert(!/require\(["']electron-updater["']\)/.test(bundle), "real electron-updater is loaded");
assert(bundle.includes("127.0.0.1:9"), "telemetry is not redirected");
assert(
  existsSync(join(resources, "extraResources", "lab-control", "LabControl.exe")),
  "computer control helper is missing"
);
for (const page of ["overlay", "panel", "keyboard", "favorites"])
  asar.extractFile(archive, join("lab", "dist", "lab", "control", `${page}.html`));
const html = asar.extractFile(archive, join("lab", "dist", "index.html")).toString("utf8");
assert(html.includes("<title>LINKa Лаборатория</title>"), "lab window title is missing");

console.log(`Lab package verified: ${pkg.name} ${pkg.version} (${unpacked})`);
