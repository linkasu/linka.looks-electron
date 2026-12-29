const { app } = require("electron");
const { realpathSync, statSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { basename, dirname } = require("node:path");

if (!process.env.TEST_USER_DATA_DIR) throw new Error("DEVTOOLS_PROFILE_INVALID");
const userData = realpathSync(process.env.TEST_USER_DATA_DIR);
const profileRoot = dirname(userData);
const allowedRoot = realpathSync(
  process.platform === "win32" && process.env.APPDATA ? process.env.APPDATA : tmpdir()
);
if (
  !statSync(userData).isDirectory() ||
  basename(userData) !== "userData" ||
  !basename(profileRoot).startsWith("linka-e2e-") ||
  realpathSync(dirname(profileRoot)) !== allowedRoot
) {
  throw new Error("DEVTOOLS_PROFILE_INVALID");
}
app.setPath("userData", userData);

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
    globalThis.__LINKA_DEVTOOLS_BUBBLE_CHILDREN__ += 1;
    return originalSpawn.call(this, command, args, {
      ...options,
      env: {
        ...(options?.env ?? process.env),
        IS_TEST: "1",
        TEST_USER_DATA_DIR: userData
      }
    });
  }
  return originalSpawn.apply(this, arguments);
};
require("node:module").syncBuiltinESMExports();

globalThis.__LINKA_DEVTOOLS_INSTALL_ERRORS__ = 0;
globalThis.__LINKA_DEVTOOLS_INSTALL_ERROR__ = null;
const originalError = console.error;
console.error = function (...args) {
  if (args[0] === "Vue Devtools failed to install:") {
    globalThis.__LINKA_DEVTOOLS_INSTALL_ERRORS__ += 1;
    globalThis.__LINKA_DEVTOOLS_INSTALL_ERROR__ =
      typeof args[1] === "string" ? args[1].slice(0, 2000) : "<non-string installer error>";
  }
  return originalError.apply(this, args);
};
