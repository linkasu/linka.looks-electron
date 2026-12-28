const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const {
  attachRendererStartupDiagnostics,
  captureRendererStartupDiagnostics
} = require("../../tests/e2e/renderer-startup-diagnostics.cjs");

const devServerUrl = "http://127.0.0.1:5174";
const secret = "PRIVATE_SENTINEL_TOKEN";

function fixture(
  t,
  env = { E2E_RENDERER_STARTUP_DIAGNOSTICS: "1" },
  originalClose = async () => {}
) {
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
  app.close = originalClose;
  attachRendererStartupDiagnostics(app, (name) => join(dir, name), devServerUrl, env);
  return {
    app,
    originalClose,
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
    assert.equal(f.app.close, f.originalClose);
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
  assert.equal(report.events.length, 1024);
  assert.equal(report.pending.length, 512);
  assert.ok(report.droppedEvents > 0);
  assert.ok(report.droppedPending > 0);
  assert.ok(report.droppedPages > 0);
  assert.ok(report.events.some((event) => event.status === 200));
  assert.equal(
    report.pending.some((event) => event.path === "/src/done.ts"),
    false
  );
  assert.ok(JSON.stringify(report).length < 200000);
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
    app.close = async () => {};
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

test("awaited close finalizes without a close event and composes with outer cleanup", async (t) => {
  let releaseClose;
  const f = fixture(t, undefined, async () => {
    await new Promise((resolve) => {
      releaseClose = resolve;
    });
    f.page.emit("pageerror", new Error(secret));
  });
  const close = f.app.close.bind(f.app);
  let cleaned = false;
  f.app.close = async () => {
    try {
      cleaned = true;
    } finally {
      await close();
    }
  };
  const closing = f.app.close();
  assert.deepEqual(f.files(), []);
  releaseClose();
  await closing;
  assert.equal(cleaned, true);
  assert.equal(f.reports().length, 1);
  assert.equal(f.reports()[0].finalized, true);
  assert.equal(f.reports()[0].domCapture, "not-requested");
  assert.equal(f.reports()[0].events[0].kind, "renderer-error");
});

test("close retains successful-launch events and never overwrites a captured failure", async (t) => {
  const f = fixture(t);
  f.page.emit("pageerror", new Error(secret));
  await captureRendererStartupDiagnostics(f.app, f.page);
  const { dom, domCapture } = f.reports()[0];
  f.app.emit("close");
  await f.app.close();
  assert.equal(f.reports()[0].finalized, true);
  assert.equal(f.reports()[0].events[0].kind, "renderer-error");
  assert.deepEqual(f.reports()[0].dom, dom);
  assert.equal(f.reports()[0].domCapture, domCapture);
  const captured = f.reports();
  f.app.emit("close");
  await f.app.close();
  assert.deepEqual(f.reports(), captured);
});

test("unexpected close finalizes and waits for an in-flight failure capture", async (t) => {
  const f = fixture(t);
  let release;
  f.page.evaluate = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  const capture = captureRendererStartupDiagnostics(f.app, f.page);
  await Promise.resolve();
  f.app.emit("close");
  release({ readyState: "interactive", rootCount: 0, appCount: 1 });
  await capture;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.reports()[0].finalized, true);
  assert.equal(f.reports()[0].domCapture, "captured");
  assert.equal(f.reports()[0].dom.rootCount, 0);
});

test("close preserves its rejection and return value even when evidence output fails", async (t) => {
  for (const failWrite of [false, true]) {
    const f = fixture(t);
    const original = new Error("original close");
    const app = new EventEmitter();
    app.context = () => f.context;
    app.close = async () => {
      await Promise.resolve();
      throw original;
    };
    attachRendererStartupDiagnostics(
      app,
      () => (failWrite ? f.dir : join(f.dir, "close.json")),
      devServerUrl,
      {
        E2E_RENDERER_STARTUP_DIAGNOSTICS: "1"
      }
    );
    await assert.rejects(app.close(), (error) => error === original);
    if (!failWrite) assert.equal(f.reports()[0].finalized, true);
  }
  const f = fixture(t);
  const app = new EventEmitter();
  app.context = () => f.context;
  app.close = async () => "original return";
  attachRendererStartupDiagnostics(app, () => f.dir, devServerUrl, {
    E2E_RENDERER_STARTUP_DIAGNOSTICS: "1"
  });
  assert.equal(await app.close(), "original return");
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
      app.close = async () => {};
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

const listing =
  "Listing tests:\n" +
  Array(100)
    .fill(
      "  functional-parity.spec.ts:139:7 › functional parity: settings restart and input preserve hidden"
    )
    .join("\n") +
  "\nTotal: 100 tests in 1 file\n";

test("evidence checker requires 200 finalized zero-drop reports and retains preflight after cleanup", async (t) => {
  const { checkRendererStartupEvidence } = require("./check-renderer-startup-evidence.cjs");
  const f = fixture(t);
  await f.app.close();
  const report = f.reports()[0];
  const output = join(f.dir, "results");
  mkdirSync(output);
  const preflight = join(f.dir, "preflight.txt");
  for (const newline of ["\n", "\r\n"]) {
    writeFileSync(preflight, listing.replace(/\n/g, newline));
    rmSync(output, { recursive: true });
    mkdirSync(output);
    for (let i = 0; i < 200; i++) {
      writeFileSync(join(output, `renderer-startup-${randomUUID()}.json`), JSON.stringify(report));
    }
    const result = checkRendererStartupEvidence(preflight, output, "success");
    assert.equal(result.complete, true);
    assert.equal(result.verdict, "complete");
    assert.equal(result.reports, 200);
    assert.equal(result.finalizedReports, 200);
    assert.equal(readFileSync(join(output, "renderer-startup-discovery.txt"), "utf8"), listing);
    assert.deepEqual(
      JSON.parse(readFileSync(join(output, "renderer-startup-evidence.json"), "utf8")),
      result
    );
    const cli = spawnSync(
      process.execPath,
      [join(__dirname, "check-renderer-startup-evidence.cjs"), preflight, output, "success"],
      { encoding: "utf8" }
    );
    assert.equal(cli.status, 0, cli.stderr);
    assert.equal(JSON.parse(cli.stdout).complete, true);
    const name = readdirSync(output).find((name) =>
      /^renderer-startup-[a-f0-9-]+\.json$/.test(name)
    );
    for (const change of [
      { finalized: false },
      { droppedEvents: 1 },
      { droppedPending: 1 },
      { droppedPages: 1 },
      { events: undefined }
    ]) {
      writeFileSync(join(output, name), JSON.stringify({ ...report, ...change }));
      assert.equal(checkRendererStartupEvidence(preflight, output, "success").complete, false);
    }
    writeFileSync(join(output, name), JSON.stringify(report).slice(0, -1));
    assert.equal(checkRendererStartupEvidence(preflight, output, "success").invalidReports, 1);
    rmSync(join(output, name));
    assert.equal(checkRendererStartupEvidence(preflight, output, "success").complete, false);
    const partial = checkRendererStartupEvidence(preflight, output, "failure");
    assert.equal(partial.verdict, "partial-incomplete");
    assert.equal(partial.reports, 199);
    assert.equal(partial.finalizedReports, 199);
    assert.equal(partial.complete, false);
    const failed = spawnSync(
      process.execPath,
      [join(__dirname, "check-renderer-startup-evidence.cjs"), preflight, output, "failure"],
      { encoding: "utf8" }
    );
    assert.equal(failed.status, 1);
    assert.equal(JSON.parse(failed.stdout).verdict, "partial-incomplete");
  }
});

test("evidence checker rejects absent, unbounded, symlinked and invalid evidence without exposing bodies", async (t) => {
  const { checkRendererStartupEvidence } = require("./check-renderer-startup-evidence.cjs");
  const f = fixture(t);
  const output = join(f.dir, "results");
  mkdirSync(output);
  const preflight = join(f.dir, "preflight.txt");
  writeFileSync(preflight, listing);
  assert.equal(checkRendererStartupEvidence(preflight, output, "success").complete, false);
  for (const contents of [secret, "x".repeat(1024 * 1024 + 1), "{}"]) {
    const path = join(output, `renderer-startup-${randomUUID()}.json`);
    writeFileSync(path, contents);
    const result = checkRendererStartupEvidence(preflight, output, "success");
    assert.equal(result.complete, false);
    assert.equal(result.invalidReports, 1);
    assert.equal(JSON.stringify(result).includes(secret), false);
    rmSync(path);
  }
  // Windows symlink creation may require privileges; junctions still exercise no-follow walking.
  symlinkSync(f.dir, join(output, "linked"), process.platform === "win32" ? "junction" : "dir");
  assert.equal(checkRendererStartupEvidence(preflight, output, "success").scanComplete, false);
  rmSync(join(output, "linked"));
  for (const invalid of ["", listing.replace("100 tests", "99 tests"), listing + secret]) {
    writeFileSync(preflight, invalid);
    assert.equal(
      checkRendererStartupEvidence(preflight, output, "success").discoveryRetained,
      false
    );
  }
  rmSync(preflight);
  assert.equal(checkRendererStartupEvidence(preflight, output, "skipped").complete, false);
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
    "npx --no-install playwright test 'functional-parity\\.spec\\.ts$' --grep 'functional parity: settings restart and input preserve hidden$' --repeat-each=100 --max-failures=1 --workers=1 --retries=0 --reporter=list --trace=retain-on-failure";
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
    const discovery = `${command} --list | tee renderer-startup-discovery.txt`;
    assert.ok(workflow.includes(discovery));
    assert.ok(
      workflow.indexOf(discovery) <
        workflow.indexOf("Original hidden-mode restart scenario (diagnostic evidence only)")
    );
    assert.ok(workflow.includes("set -euo pipefail"));
    assert.ok(workflow.includes("a.equal(tests.length,100)"));
    assert.ok(
      workflow.includes(
        "/^functional-parity\\.spec\\.ts:139:7 › functional parity: settings restart and input preserve hidden$/"
      )
    );
    assert.ok(workflow.includes('a.ok(lines.includes("Total: 100 tests in 1 file"))'));
    assert.ok(workflow.includes("timeout-minutes: 30"));
    const scenario = workflow.indexOf("id: renderer-scenario");
    const checker = workflow.indexOf(
      'node scripts/ci/check-renderer-startup-evidence.cjs renderer-startup-discovery.txt test-results "${{ steps.renderer-scenario.outcome }}"'
    );
    assert.ok(scenario > workflow.indexOf(discovery));
    assert.ok(checker > scenario);
    assert.ok(/if: always\(\)/.test(workflow.slice(scenario, checker)));
    assert.ok(checker < workflow.indexOf("uses: actions/upload-artifact@v4"));
    assert.doesNotMatch(workflow, /continue-on-error|GITHUB_ACTIONS:|E2E_ALLOW_VISIBLE_DESKTOP/);
  }
});
