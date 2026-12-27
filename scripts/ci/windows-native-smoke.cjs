const { spawnSync } = require("node:child_process");
const path = require("node:path");

function runNativeSmoke(executablePath, resourcesPath) {
  const receipt = "[native-smoke] USB_LOAD_OK\n";
  for (const [phase, relativeTarget] of [
    ["app-usb", "app.asar/node_modules/usb"],
    ["helper-usb", "extraResources/bin/node_modules/usb"]
  ]) {
    const target = path.resolve(resourcesPath, relativeTarget);
    const result = spawnSync(
      executablePath,
      [
        "-e",
        `const assert=require("node:assert/strict"); assert.equal(typeof require(${JSON.stringify(target)}).getDeviceList,"function"); process.stdout.write(${JSON.stringify(receipt)});`
      ],
      {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        encoding: "utf8",
        timeout: 30000,
        maxBuffer: 64 * 1024
      }
    );
    if (result.error || result.signal || result.status !== 0 || result.stdout !== receipt)
      throw new Error(`[native-smoke] ${phase} FAIL`);
    console.log(`[native-smoke] ${phase} PASS`);
  }
}

if (require.main === module) {
  try {
    runNativeSmoke(
      path.resolve("dist/win-unpacked/LINKa. смотри.exe"),
      path.resolve("dist/win-unpacked/resources")
    );
  } catch {
    console.error("[native-smoke] FAIL");
    process.exitCode = 1;
  }
}

module.exports = { runNativeSmoke };
