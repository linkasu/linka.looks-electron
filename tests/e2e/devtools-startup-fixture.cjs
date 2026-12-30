const { app } = require("electron");
const { mkdirSync, realpathSync, statSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { basename, dirname, join, resolve } = require("node:path");

if (!process.env.TEST_USER_DATA_DIR) throw new Error("DEVTOOLS_PROFILE_INVALID");
const userData = realpathSync(process.env.TEST_USER_DATA_DIR);
const profileRoot =
  basename(userData) === "linka.looks.development" && basename(dirname(userData)) === "appData"
    ? dirname(dirname(userData))
    : dirname(userData);
const allowedRoot = realpathSync(
  process.platform === "win32" && process.env.APPDATA ? process.env.APPDATA : tmpdir()
);
if (
  !statSync(userData).isDirectory() ||
  resolve(process.env.TEST_USER_DATA_DIR) !== userData ||
  ![
    join(profileRoot, "userData"),
    join(profileRoot, "appData", "linka.looks.development")
  ].includes(userData) ||
  realpathSync(profileRoot) !== profileRoot ||
  !basename(profileRoot).startsWith("linka-e2e-") ||
  realpathSync(dirname(profileRoot)) !== allowedRoot
) {
  throw new Error("DEVTOOLS_PROFILE_INVALID");
}
for (const name of ["appData", "Documents"]) {
  const owned = join(profileRoot, name);
  mkdirSync(owned, { recursive: true });
  if (realpathSync(owned) !== owned || !statSync(owned).isDirectory()) {
    throw new Error("DEVTOOLS_PROFILE_INVALID");
  }
  app.setPath(name === "Documents" ? "documents" : name, owned);
}
app.setPath("userData", userData);
module.exports = { profileRoot, userData };

const childProcess = require("node:child_process");
const originalSpawn = childProcess.spawn;
const bubbleFlags = ["--bubble-agent", "--bubble-resume", "--bubble-control", "--bubble-settings"];
globalThis.__LINKA_DEVTOOLS_BUBBLE_CHILDREN__ = 0;
childProcess.spawn = function (command, args, options) {
  if (
    command === process.execPath &&
    Array.isArray(args) &&
    args.some((arg) => bubbleFlags.includes(arg))
  ) {
    const selected = app.getPath("userData");
    if (
      ![
        join(profileRoot, "userData"),
        join(profileRoot, "appData", "linka.looks.development")
      ].includes(selected) ||
      realpathSync(selected) !== selected ||
      !statSync(selected).isDirectory()
    ) {
      throw new Error("DEVTOOLS_PROFILE_INVALID");
    }
    globalThis.__LINKA_DEVTOOLS_BUBBLE_CHILDREN__ += 1;
    return originalSpawn.call(this, command, args, {
      ...options,
      env: {
        ...(options?.env ?? process.env),
        IS_TEST: "1",
        TEST_USER_DATA_DIR: selected
      }
    });
  }
  return originalSpawn.apply(this, arguments);
};
require("node:module").syncBuiltinESMExports();

globalThis.__LINKA_DEVTOOLS_INSTALL_ERRORS__ = 0;
const originalError = console.error;
console.error = function (...args) {
  if (args[0] === "Vue Devtools failed to install:") {
    globalThis.__LINKA_DEVTOOLS_INSTALL_ERRORS__ += 1;
  }
  return originalError.apply(this, args);
};
