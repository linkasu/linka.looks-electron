const fs = require("node:fs");
const { fileURLToPath } = require("node:url");
const { isAbsolute, join, relative, resolve, sep } = require("node:path");
const electron = require("electron");
const channel = "development-profile-fixture";
const isRenderer = process.type === "renderer";
let roots;
let record;

if (isRenderer) {
  roots = electron.ipcRenderer.sendSync(`${channel}:roots`);
  let recorded = 0;
  record = (operation, path) => {
    if (recorded++ < 64) {
      electron.ipcRenderer.sendSync(`${channel}:content`, { operation, path });
    }
  };
} else {
  const { profileRoot, userData } = require("./devtools-startup-fixture.cjs");
  const home = join(profileRoot, "LINKa");
  if (
    userData !== join(profileRoot, "userData") ||
    process.env.LINKA_HOME_DIR !== home ||
    fs.realpathSync(home) !== home ||
    !fs.statSync(home).isDirectory()
  ) {
    throw new Error("DEVELOPMENT_FIXTURE_ROOT_INVALID");
  }
  roots = [userData, home];
  const state = { fixtureReady: false, rendererReady: false, content: [], network: [] };
  globalThis.__LINKA_DEVELOPMENT_FIXTURE__ = state;
  record = (operation, path) => {
    if (state.content.length < 64) state.content.push({ operation, path, source: "main" });
  };
  electron.ipcMain.on(`${channel}:roots`, (event) => {
    event.returnValue = roots;
  });
  electron.ipcMain.on(`${channel}:renderer-ready`, (event) => {
    state.rendererReady = true;
    event.returnValue = true;
  });
  electron.ipcMain.on(`${channel}:content`, (event, entry) => {
    const valid = Boolean(
      entry &&
      typeof entry.operation === "string" &&
      entry.operation.length <= 64 &&
      /^(fs|original-fs|promises):[a-zA-Z]+$/.test(entry.operation) &&
      typeof entry.path === "string" &&
      /^(userData|LINKa)(\/|$)/.test(entry.path) &&
      entry.path.length <= 512
    );
    if (valid) {
      if (state.content.length < 64) {
        state.content.push({ operation: entry.operation, path: entry.path, source: "renderer" });
      }
    }
    event.returnValue = valid;
  });
  function forbidden(input) {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    return (
      ["api.identity.linka.su", "metrics.nkolinka.ru", "metric.linka.su"].includes(url.hostname) ||
      [process.env.LINKA_IDENTITY_URL, process.env.LINKA_METRICS_URL]
        .filter(Boolean)
        .some((base) => new URL(base).origin === url.origin)
    );
  }
  function attempt(operation) {
    if (state.network.length < 64) state.network.push({ operation });
  }
  const fetch = globalThis.fetch;
  globalThis.fetch = function (input, ...args) {
    if (forbidden(input)) {
      attempt("fetch");
      return Promise.reject(new Error("DEVELOPMENT_FIXTURE_NETWORK_BLOCKED"));
    }
    return fetch.call(this, input, ...args);
  };
  electron.app.whenReady().then(() => {
    electron.session.defaultSession.setPreloads([
      ...electron.session.defaultSession.getPreloads(),
      __filename
    ]);
    electron.session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      const cancel = forbidden(details.url);
      if (cancel) attempt("webRequest");
      callback({ cancel });
    });
    state.fixtureReady = true;
  });
}

// Observe fake production contents only; metadata admission remains available to the real bootstrap.
function contentPath(input) {
  if (input instanceof URL) input = fileURLToPath(input);
  if (Buffer.isBuffer(input)) input = input.toString();
  if (typeof input !== "string") return;
  const absolute = resolve(input);
  for (const [index, root] of roots.entries()) {
    const child = relative(root, absolute);
    if (child === "" || (child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child))) {
      return `${index === 0 ? "userData" : "LINKa"}${child ? `/${child.split(sep).join("/")}` : ""}`.slice(
        0,
        512
      );
    }
  }
}
const patched = new Set();
function instrument(api, label) {
  if (patched.has(api)) return;
  patched.add(api);
  for (const name of [
    "readFile",
    "readFileSync",
    "writeFile",
    "writeFileSync",
    "appendFile",
    "appendFileSync",
    "open",
    "openSync",
    "createReadStream",
    "createWriteStream",
    "readdir",
    "readdirSync",
    "opendir",
    "opendirSync",
    "mkdir",
    "mkdirSync",
    "rm",
    "rmSync",
    "rmdir",
    "rmdirSync",
    "unlink",
    "unlinkSync",
    "rename",
    "renameSync",
    "copyFile",
    "copyFileSync",
    "cp",
    "cpSync",
    "truncate",
    "truncateSync"
  ]) {
    const original = api[name];
    if (typeof original !== "function") continue;
    api[name] = function (...args) {
      for (const input of args.slice(0, /^(rename|copyFile|cp)/.test(name) ? 2 : 1)) {
        const path = contentPath(input);
        if (path !== undefined) record(`${label}:${name}`, path);
      }
      return original.apply(this, args);
    };
  }
}
instrument(fs, "fs");
instrument(fs.promises, "promises");
const originalFs = require("original-fs");
instrument(originalFs, "original-fs");
instrument(originalFs.promises, "promises");
require("node:module").syncBuiltinESMExports();
if (isRenderer) electron.ipcRenderer.sendSync(`${channel}:renderer-ready`);
