const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { mkdtempSync, readFileSync, readdirSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const {
  attachRendererStartupDiagnostics,
  captureRendererStartupDiagnostics
} = require("../../tests/e2e/renderer-startup-diagnostics.cjs");

const devServerUrl = "http://127.0.0.1:5174";
const secret = "PRIVATE_SENTINEL_TOKEN";

function fixture(t, env = { E2E_RENDERER_STARTUP_DIAGNOSTICS: "1" }) {
  const dir = mkdtempSync(join(tmpdir(), "renderer-contract-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const page = new EventEmitter();
  page.evaluate = async () => ({
    readyState: "interactive",
    rootCount: 0,
    appCount: 1,
    scriptCount: 3,
    stylesheetCount: 2,
    text: secret
  });
  const context = new EventEmitter();
  context.pages = () => [page];
  const app = new EventEmitter();
  app.context = () => context;
  attachRendererStartupDiagnostics(app, (name) => join(dir, name), devServerUrl, env);
  return {
    app,
    page,
    context,
    dir,
    files: () => readdirSync(dir),
    reports: () => readdirSync(dir).map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")))
  };
}

function request(path) {
  return {
    url: () => (path.startsWith("/") ? `${devServerUrl}${path}` : path),
    failure: () => ({ errorText: `net::ERR_CONNECTION_REFUSED ${secret}` })
  };
}

test("disabled by default and for all non-exact opt-ins", async (t) => {
  for (const env of [{}, { E2E_RENDERER_STARTUP_DIAGNOSTICS: "true" }]) {
    const f = fixture(t, env);
    assert.equal(f.context.listenerCount("page"), 0);
    assert.equal(f.page.eventNames().length, 0);
    await captureRendererStartupDiagnostics(f.app, f.page);
    assert.deepEqual(f.files(), []);
  }
});

test("only bounded local allowlisted paths and fixed error categories reach artifacts", async (t) => {
  const f = fixture(t);
  const paths = [
    `${devServerUrl}/src/frontend/main.ts?token=${secret}#${secret}`,
    `http://user:${secret}@127.0.0.1:5174/node_modules/vue/dist/vue.runtime.esm-bundler.js?${secret}`,
    "/@vite/client",
    "/index.html",
    "/",
    `/private/${secret}.json`,
    `/@fs/Users/${secret}/main.ts`,
    `/src/%50${secret}.ts`,
    `/src/${secret}.ts`,
    `/node_modules/${secret}.js`,
    `/src/../${secret}.ts`,
    `https://external.invalid/${secret}`,
    `http://127.0.0.1:51740/${secret}`,
    `data:text/plain,${secret}`,
    `file:///Users/${secret}/main.ts`,
    `blob:https://external.invalid/${secret}`
  ];
  for (const path of paths) {
    const req = request(path);
    f.page.emit("request", req);
    f.page.emit("response", { request: () => req, status: () => 503 });
    f.page.emit("requestfailed", req);
  }
  f.page.emit("pageerror", new Error(secret));
  f.page.emit("console", { type: () => "error", text: () => secret });
  f.page.emit("crash");
  await captureRendererStartupDiagnostics(f.app, f.page);
  const [report] = f.reports();
  const text = JSON.stringify(report);
  assert.equal(report.observerAttachedAfterLaunch, true);
  assert.ok(text.includes("/src/frontend/main.ts"));
  assert.ok(text.includes("/node_modules/vue/dist/vue.runtime.esm-bundler.js"));
  assert.ok(text.includes("/@vite/client"));
  assert.ok(text.includes("503"));
  assert.ok(text.includes("connection-refused"));
  assert.ok(text.includes("local-other"));
  assert.ok(text.includes("renderer-error"));
  assert.ok(text.includes("console-error"));
  assert.ok(text.includes("renderer-crash"));
  for (const forbidden of [secret, "user:", "external.invalid", "/private/", "/@fs/", "stack"]) {
    assert.equal(text.includes(forbidden), false, forbidden);
  }
  assert.deepEqual(report.dom, {
    readyState: "interactive",
    rootCount: 0,
    appCount: 1,
    scriptCount: 3,
    stylesheetCount: 2
  });
});

test("pending requests, statuses, buffers, pages and strings stay bounded", async (t) => {
  const f = fixture(t);
  const done = request("/src/done.ts");
  f.page.emit("request", done);
  f.page.emit("response", { request: () => done, status: () => 200 });
  f.page.emit("requestfinished", done);
  for (let i = 0; i < 2000; i++) {
    f.page.emit("request", request(`/src/pending${i}.ts`));
    f.page.emit("pageerror", new Error(secret.repeat(100)));
  }
  f.page.emit("request", request(`/src/${secret.repeat(1000)}.ts`));
  for (let i = 0; i < 100; i++) {
    const page = new EventEmitter();
    f.context.emit("page", page);
  }
  await captureRendererStartupDiagnostics(f.app, f.page);
  const [report] = f.reports();
  assert.ok(report.events.length <= 160);
  assert.ok(report.pending.length <= 80);
  assert.ok(report.droppedEvents > 0);
  assert.ok(report.droppedPending > 0);
  assert.ok(report.droppedPages > 0);
  assert.ok(report.events.some((event) => event.status === 200));
  assert.equal(
    report.pending.some((event) => event.path === "/src/done.ts"),
    false
  );
  assert.ok(JSON.stringify(report).length < 60000);
  function boundedStrings(value) {
    if (typeof value === "string") assert.ok(value.length <= 200);
    else if (value && typeof value === "object") Object.values(value).forEach(boundedStrings);
  }
  boundedStrings(report);
  assert.equal(JSON.stringify(report).includes(secret), false);
});

test("each launch has a distinct outputPath filename, including shared output directories", async (t) => {
  const f = fixture(t);
  const filenames = [];
  const dir = mkdtempSync(join(tmpdir(), "renderer-launches-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const apps = [new EventEmitter(), new EventEmitter()];
  for (const app of apps) {
    app.context = () => f.context;
    attachRendererStartupDiagnostics(
      app,
      (name) => {
        filenames.push(name);
        return join(dir, name);
      },
      devServerUrl,
      { E2E_RENDERER_STARTUP_DIAGNOSTICS: "1" }
    );
    await captureRendererStartupDiagnostics(app, f.page);
  }
  assert.equal(readdirSync(dir).length, 2);
  assert.equal(new Set(filenames).size, filenames.length);
  for (const name of filenames) assert.match(name, /^renderer-startup-[a-f0-9-]+\.json$/);
});

test("close retains successful-launch events and never overwrites a captured failure", async (t) => {
  const f = fixture(t);
  f.page.emit("pageerror", new Error(secret));
  f.app.emit("close");
  assert.equal(f.reports()[0].domCapture, "not-requested");
  assert.equal(f.reports()[0].events[0].kind, "renderer-error");
  await captureRendererStartupDiagnostics(f.app, f.page);
  const captured = f.reports();
  f.app.emit("close");
  assert.deepEqual(f.reports(), captured);
});

test("DOM values are structural, projected and capped, not trusted strings or arbitrary fields", async (t) => {
  const f = fixture(t);
  f.page.evaluate = async () => ({
    readyState: secret,
    rootCount: secret,
    appCount: 1e20,
    scriptCount: -1,
    stylesheetCount: NaN,
    html: secret,
    location: secret
  });
  await captureRendererStartupDiagnostics(f.app, f.page);
  const [report] = f.reports();
  assert.equal(JSON.stringify(report).includes(secret), false);
  assert.deepEqual(report.dom, {
    readyState: "unknown",
    rootCount: 0,
    appCount: 10000,
    scriptCount: 0,
    stylesheetCount: 0
  });
});

test("capture errors and hung evaluation preserve the original assertion error", async (t) => {
  for (const kind of ["throw", "timeout", "write"]) {
    const f = fixture(t);
    f.page.evaluate =
      kind === "timeout"
        ? () => new Promise(() => {})
        : async () => {
            throw new Error(secret);
          };
    if (kind === "write") {
      const app = new EventEmitter();
      app.context = () => f.context;
      attachRendererStartupDiagnostics(app, () => f.dir, devServerUrl, {
        E2E_RENDERER_STARTUP_DIAGNOSTICS: "1"
      });
      f.app = app;
    }
    const original = new Error("original assertion");
    const start = Date.now();
    const operation = async () => {
      try {
        throw original;
      } catch (error) {
        await captureRendererStartupDiagnostics(f.app, f.page);
        throw error;
      }
    };
    await assert.rejects(operation, (error) => error === original);
    assert.ok(Date.now() - start < 2500);
    assert.equal(JSON.stringify(f.reports()).includes(secret), false);
    if (kind !== "write") {
      assert.equal(f.reports()[0].domCapture, kind === "timeout" ? "timeout" : "unavailable");
    }
  }
});

test("helper hooks precede legacy screenshot; original waits and manual workflow stay exact", () => {
  const helper = readFileSync(join(__dirname, "../../tests/e2e/helpers.ts"), "utf8");
  assert.ok(
    helper.search(/attachRendererStartupDiagnostics\(\s*app,/) >
      helper.indexOf("const app = await electron.launch(")
  );
  const capture = helper.indexOf("await captureRendererStartupDiagnostics(electronApp, window)");
  assert.ok(
    capture >
      helper.indexOf("} catch (error) {", helper.indexOf("export async function firstTestWindow"))
  );
  assert.ok(capture < helper.indexOf("await window.screenshot("));
  assert.ok(helper.includes('waitFor({ state: "visible", timeout: 20000 })'));
  assert.ok(helper.includes("waitForURL(/#\\/(?:%C2%A7|§)$/, { timeout: 20000 })"));
  const command =
    "npx --no-install playwright test 'functional-parity\\.spec\\.ts$' --grep 'functional parity: settings restart and input preserve hidden$' --repeat-each=10 --max-failures=1 --workers=1 --retries=0 --reporter=list --trace=retain-on-failure";
  for (const newline of ["\n", "\r\n"]) {
    const workflow = readFileSync(join(__dirname, "../../.github/workflows/ci.yml"), "utf8")
      .replace(/\r?\n/g, newline)
      .split(/\r?\n {2}renderer-startup-diagnostic:\r?\n/)[1];
    assert.ok(workflow, "separate diagnostic job");
    for (const text of [
      "if: github.event_name == 'workflow_dispatch'",
      "persist-credentials: false",
      "windows-2022",
      'native: "true"',
      "npm run build",
      'E2E_RENDERER_STARTUP_DIAGNOSTICS: "1"',
      "if: always()",
      "retention-days: 3",
      "path: test-results/",
      "node --test scripts/ci/renderer-startup-diagnostics-contract.test.cjs",
      command
    ])
      assert.ok(workflow.includes(text), text);
    const discovery = `${command} --list | tee test-results/renderer-startup-discovery.txt`;
    assert.ok(workflow.includes(discovery));
    assert.ok(
      workflow.indexOf(discovery) <
        workflow.indexOf("Original hidden-mode restart scenario (diagnostic evidence only)")
    );
    assert.ok(workflow.includes("set -euo pipefail"));
    assert.ok(workflow.includes("a.equal(tests.length,10)"));
    assert.ok(
      workflow.includes(
        "/^functional-parity\\.spec\\.ts:139:7 › functional parity: settings restart and input preserve hidden$/"
      )
    );
    assert.ok(workflow.includes('a.ok(lines.includes("Total: 10 tests in 1 file"))'));
    assert.doesNotMatch(workflow, /continue-on-error|GITHUB_ACTIONS:|E2E_ALLOW_VISIBLE_DESKTOP/);
  }
});
