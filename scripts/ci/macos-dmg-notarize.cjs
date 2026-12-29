const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createRequire } = require("node:module");

const builderRequire = createRequire(require.resolve("electron-builder"));

module.exports = async function notarizeDmg(event) {
  if (!event.file?.endsWith(".dmg")) return;
  assert.equal(event.target?.name, "dmg");
  assert.equal(event.target.options.sign, true);
  assert.equal(event.packager?.platform?.nodeName, "darwin");
  const arch = { 1: "x64", 3: "arm64" }[event.arch];
  const version = event.packager.appInfo.version;
  assert(arch && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version));
  assert.equal(
    path.resolve(event.file),
    path.resolve(event.packager.projectDir, "dist", `linka.looks-${version}-mac-${arch}.dmg`)
  );
  assert.equal(event.isWriteUpdateInfo, true);
  for (const [file, maximum] of [
    [event.file, 512 * 1024 ** 2],
    [`${event.file}.blockmap`, 16 * 1024 ** 2]
  ]) {
    const stat = await fs.lstat(file);
    assert(stat.isFile() && stat.size > 0 && stat.size <= maximum);
  }
  for (const key of ["APPLE_ID", "APPLE_APP_SPECIFIC_PASSWORD", "APPLE_TEAM_ID"])
    assert(process.env[key], "DMG_NOTARIZATION_CONFIGURATION_MISSING");
  await builderRequire("@electron/notarize").notarize({
    appPath: path.resolve(event.file),
    appleId: process.env.APPLE_ID,
    appleIdPassword: process.env.APPLE_APP_SPECIFIC_PASSWORD,
    teamId: process.env.APPLE_TEAM_ID
  });
  // Stapling changes the DMG; regenerate both before builder writes updater metadata.
  const { buildBlockMap } = builderRequire("app-builder-lib/out/targets/blockmap/blockmap");
  event.updateInfo = await buildBlockMap(event.file, "gzip", `${event.file}.blockmap`);
};
