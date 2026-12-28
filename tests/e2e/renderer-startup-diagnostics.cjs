const { randomUUID } = require("node:crypto");
const { existsSync, writeFileSync } = require("node:fs");
const { resolve } = require("node:path");

const collectors = new WeakMap();
const count = (value) =>
  Number.isFinite(value) ? Math.min(10000, Math.max(0, Math.floor(value))) : 0;

function attachRendererStartupDiagnostics(app, outputPath, devServerUrl, env = process.env) {
  if (env.E2E_RENDERER_STARTUP_DIAGNOSTICS !== "1") return;
  try {
    const origin = new URL(devServerUrl).origin;
    if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(origin).hostname)) return;
    const filePath = outputPath(`renderer-startup-${randomUUID()}.json`);
    const started = Date.now();
    const state = {
      observerAttachedAfterLaunch: true,
      events: [],
      pending: new Map(),
      droppedEvents: 0,
      droppedPending: 0,
      droppedPages: 0
    };
    const pages = new WeakSet();
    let pageCount = 0;
    let captureTask;
    let finalization;
    let domEvidence = { domCapture: "not-requested" };
    function localPath(raw) {
      if (typeof raw !== "string" || raw.length > 4096) return "local-other";
      let url;
      try {
        url = new URL(raw);
      } catch {
        return null;
      }
      if (url.origin !== origin || !["http:", "https:"].includes(url.protocol)) return null;
      const path = url.pathname;
      if (path.length > 200) return "local-other";
      if (["/", "/index.html", "/@vite/client", "/@vite/env", "/favicon.ico"].includes(path))
        return path;
      if (
        /^\/(?:src|node_modules)\/[a-zA-Z0-9_@./-]+\.(?:[cm]?[jt]sx?|vue|css|scss|sass|json|svg|png|woff2?)$/.test(
          path
        ) &&
        !path.split("/").some((part) => part === "." || part === "..") &&
        existsSync(resolve(__dirname, "../..", `.${path}`))
      )
        return path;
      return "local-other";
    }
    function event(kind, fields = {}) {
      if (state.events.length === 1024) {
        state.droppedEvents = Math.min(1000000, state.droppedEvents + 1);
        return;
      }
      state.events.push({
        kind,
        elapsedMs: Math.min(3600000, Math.max(0, Date.now() - started)),
        ...fields
      });
    }
    function observe(page) {
      if (pages.has(page)) return;
      if (pageCount === 8) {
        state.droppedPages = Math.min(1000000, state.droppedPages + 1);
        return;
      }
      pages.add(page);
      pageCount++;
      const on = (name, handler) =>
        page.on(name, (...args) => {
          try {
            handler(...args);
          } catch {
            event("observer-unavailable");
          }
        });
      on("request", (request) => {
        const path = localPath(request.url());
        if (!path) return;
        event("request", { path });
        if (state.pending.size < 512) state.pending.set(request, { path, status: 0 });
        else state.droppedPending = Math.min(1000000, state.droppedPending + 1);
      });
      on("response", (response) => {
        const request = response.request();
        const path = localPath(request.url());
        if (!path) return;
        const rawStatus = response.status();
        const status =
          Number.isInteger(rawStatus) && rawStatus >= 100 && rawStatus <= 599 ? rawStatus : 0;
        event("response", { path, status });
        if (state.pending.has(request)) state.pending.set(request, { path, status });
      });
      on("requestfinished", (request) => state.pending.delete(request));
      on("requestfailed", (request) => {
        state.pending.delete(request);
        const path = localPath(request.url());
        if (!path) return;
        const errorText = request.failure()?.errorText;
        const category =
          typeof errorText === "string" && errorText.startsWith("net::ERR_CONNECTION_REFUSED")
            ? "connection-refused"
            : typeof errorText === "string" && errorText.startsWith("net::ERR_ABORTED")
              ? "aborted"
              : "request-failed";
        event(category, { path });
      });
      on("pageerror", () => event("renderer-error"));
      on("console", (message) => {
        if (message.type() === "error") event("console-error");
      });
      on("crash", () => event("renderer-crash"));
    }
    const write = (extra) => {
      writeFileSync(
        filePath,
        JSON.stringify(
          {
            ...state,
            pending: [...state.pending.values()],
            ...extra
          },
          null,
          2
        )
      );
    };
    async function capture(page) {
      let timer;
      try {
        const result = await Promise.race([
          Promise.resolve()
            .then(() =>
              page.evaluate(() => ({
                readyState: document.readyState,
                rootCount: document.querySelectorAll(".root").length,
                appCount: document.querySelectorAll("#app").length,
                scriptCount: document.scripts.length,
                stylesheetCount: document.querySelectorAll('link[rel="stylesheet"], style').length
              }))
            )
            .then((dom) => ({
              domCapture: "captured",
              dom: {
                readyState: ["loading", "interactive", "complete"].includes(dom.readyState)
                  ? dom.readyState
                  : "unknown",
                rootCount: count(dom.rootCount),
                appCount: count(dom.appCount),
                scriptCount: count(dom.scriptCount),
                stylesheetCount: count(dom.stylesheetCount)
              }
            }))
            .catch(() => ({ domCapture: "unavailable" })),
          new Promise((resolve) => {
            timer = setTimeout(() => resolve({ domCapture: "timeout" }), 1000);
          })
        ]);
        domEvidence = result;
        write({ ...domEvidence, finalized: false });
      } finally {
        clearTimeout(timer);
      }
    }
    function finalize() {
      return (finalization ??= (async () => {
        await captureTask?.catch(() => {});
        write({ ...domEvidence, finalized: true });
      })().catch(() => {
        // Diagnostics are best effort and must never mask close/test errors.
      }));
    }
    collectors.set(app, {
      capture(page) {
        if (finalization) return finalization;
        return (captureTask ??= capture(page));
      }
    });
    const context = app.context();
    context.on("page", observe);
    context.pages().forEach(observe);
    app.on("close", () => void finalize());
    const close = app.close.bind(app);
    app.close = async (...args) => {
      try {
        return await close(...args);
      } finally {
        await finalize();
      }
    };
  } catch {
    // Diagnostics must not change launch or assertion outcomes.
  }
}

async function captureRendererStartupDiagnostics(app, page) {
  try {
    await collectors.get(app)?.capture(page);
  } catch {
    // Never replace the original startup assertion, including output failures.
  }
}

module.exports = { attachRendererStartupDiagnostics, captureRendererStartupDiagnostics };
