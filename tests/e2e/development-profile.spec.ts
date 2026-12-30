import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page
} from "@playwright/test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { assertElectronDesktopAllowed } from "../../scripts/ci/electron-test-permission.cjs";
import {
  cleanupE2EContext,
  createE2EContext,
  devServerUrl,
  standardConfig,
  withTestBubbleCleanup,
  writeLinkaSet,
  type E2EContext
} from "./helpers";

function prepare() {
  const context = createE2EContext();
  const config = join(context.userDataDir, "config.json");
  writeFileSync(
    config,
    JSON.stringify({
      ...JSON.parse(readFileSync(config, "utf8")),
      pcHash: "unknow",
      button_pageTurnMode: "development-production-sentinel",
      eyeTypingDraftV1: { text: "production-only-draft", caret: 3 }
    })
  );
  writeLinkaSet(
    context.homeDir,
    "production.linka",
    standardConfig([{ id: "production-only-card", cardType: 3 }])
  );
  return {
    context,
    userData: join(realpathSync(context.root), "appData", "linka.looks.development"),
    sets: join(realpathSync(context.root), "Documents", "LINKa Development"),
    production: productionSnapshot(context)
  };
}

function productionSnapshot(context: E2EContext) {
  const hash = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
  return {
    config: hash(join(context.userDataDir, "config.json")),
    preference: hash(join(context.userDataDir, "telemetry-preference-v3.json")),
    profile: readdirSync(context.userDataDir).sort(),
    library: readdirSync(context.homeDir).sort(),
    set: hash(join(context.homeDir, "production.linka"))
  };
}

async function launch(context: E2EContext) {
  assertElectronDesktopAllowed();
  const port = process.env.E2E_TEST_ELECTRON_REMOTE_DEBUGGING_PORT || "0";
  const application = await electron.launch({
    timeout: 20000,
    args: [
      "-r",
      resolve("tests/e2e/development-profile-fixture.cjs"),
      "-r",
      resolve("scripts/ci/startup-diagnostics.cjs"),
      "-r",
      resolve("tests/e2e/typing-tracker-fixture.cjs"),
      `--remote-debugging-port=${port}`,
      "dist-electron/main.js"
    ],
    env: {
      ...process.env,
      ELECTRON_REMOTE_DEBUGGING_PORT: port,
      IS_TEST: "",
      TEST_USER_DATA_DIR: context.userDataDir,
      LINKA_HOME_DIR: context.homeDir,
      LOCALAPPDATA: context.root,
      NODE_ENV: "production",
      NO_PROXY: [process.env.NO_PROXY, "localhost", "127.0.0.1", "::1"].filter(Boolean).join(","),
      TOBIIFREE_SERVICE_SOCKET: join(context.root, "tracker.sock"),
      TOBIIFREE_HELPER_COMMAND: process.execPath,
      VITE_DEV_SERVER_URL: devServerUrl
    }
  });
  let wrapped = application;
  try {
    const selected = await application.evaluate(({ app }) => app.getPath("userData"));
    const root = realpathSync(context.root);
    if (
      ![join(root, "userData"), join(root, "appData", "linka.looks.development")].includes(
        selected
      ) ||
      realpathSync(selected) !== selected
    ) {
      throw new Error("DEVELOPMENT_CLEANUP_PROFILE_INVALID");
    }
    wrapped = await withTestBubbleCleanup(application, { ...context, userDataDir: selected });
    expect(
      await wrapped.evaluate(({ app }) => ({
        appData: app.getPath("appData"),
        documents: app.getPath("documents")
      }))
    ).toEqual({ appData: join(root, "appData"), documents: join(root, "Documents") });
    await expect
      .poll(() =>
        wrapped.evaluate(() => ({
          fixture: Reflect.get(globalThis, "__LINKA_DEVELOPMENT_FIXTURE__")?.fixtureReady,
          renderer: Reflect.get(globalThis, "__LINKA_DEVELOPMENT_FIXTURE__")?.rendererReady,
          tracker: Reflect.get(globalThis, "__LINKA_TRACKER_FIXTURE_READY__")
        }))
      )
      .toEqual({ fixture: true, renderer: true, tracker: true });
    return wrapped;
  } catch (error) {
    await closeWithFixtureStats(wrapped, true);
    throw error;
  }
}

async function closeWithFixtureStats(
  app: ElectronApplication | undefined,
  suppressCloseError = false
) {
  if (!app) return;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  try {
    const stats = await Promise.race([
      app.evaluate(() => {
        const state = Reflect.get(globalThis, "__LINKA_DEVELOPMENT_FIXTURE__");
        if (!state) return { status: "unavailable" };
        return {
          fixtureReady: state.fixtureReady,
          rendererReady: state.rendererReady,
          content: state.content
            .slice(0, 64)
            .map(
              ({
                operation,
                path,
                source
              }: {
                operation: string;
                path: string;
                source: string;
              }) => ({
                operation,
                path,
                source
              })
            ),
          network: state.network.slice(0, 64).map(({ operation }: { operation: string }) => ({
            operation
          }))
        };
      }),
      new Promise<{ status: string }>((resolve) => {
        watchdog = setTimeout(() => resolve({ status: "unavailable" }), 2000);
      })
    ]);
    console.log("DEV26_FIXTURE_STATS", JSON.stringify(stats));
  } catch {
    console.log("DEV26_FIXTURE_STATS", '{"status":"unavailable"}');
  } finally {
    if (watchdog !== undefined) clearTimeout(watchdog);
  }
  try {
    await app.close();
  } catch (error) {
    if (!suppressCloseError) throw error;
  }
}

async function ready(app: ElectronApplication) {
  const page = await app.firstWindow();
  const email = page.getByRole("textbox", { name: "Электронная почта", exact: true });
  const marker = page.getByRole("status", { name: "Разработка: отдельный профиль", exact: true });
  await expect.poll(async () => (await email.isVisible()) || (await marker.isVisible())).toBe(true);
  return { page, email, marker };
}

async function assertDevelopment(
  app: ElectronApplication,
  page: Page,
  prepared: ReturnType<typeof prepare>
) {
  expect(
    await page.evaluate(() =>
      globalThis.require("electron").ipcRenderer.invoke("app:runtimeProfile")
    )
  ).toEqual({ kind: "development", setsPath: prepared.sets, syntheticIdentity: true });
  expect(await app.evaluate(({ app }) => app.getPath("userData"))).toBe(prepared.userData);
  expect(realpathSync(prepared.userData)).toBe(prepared.userData);
  expect(realpathSync(prepared.sets)).toBe(prepared.sets);
  expect(existsSync(join(prepared.sets, "production.linka"))).toBe(false);
}

async function assertIsolated(app: ElectronApplication, prepared: ReturnType<typeof prepare>) {
  expect(
    await app.evaluate(() => {
      const state = Reflect.get(globalThis, "__LINKA_DEVELOPMENT_FIXTURE__");
      return { rendererReady: state.rendererReady, content: state.content, network: state.network };
    })
  ).toEqual({ rendererReady: true, content: [], network: [] });
  expect(productionSnapshot(prepared.context)).toEqual(prepared.production);
  expect(existsSync(join(prepared.userData, "telemetry-v3", "installation-v2.json"))).toBe(false);
  expect(
    existsSync(join(prepared.context.userDataDir, "telemetry-v3", "installation-v2.json"))
  ).toBe(false);
}

test("development sessions bypass registration without touching production data and preserve their own draft and settings", async () => {
  // Two real launches and public settings/caret actions share one bounded test budget.
  test.setTimeout(90000);
  const prepared = prepare();
  const { context } = prepared;
  let app: ElectronApplication | undefined;
  let failed = false;
  try {
    expect(existsSync(prepared.userData)).toBe(false);
    expect(existsSync(prepared.sets)).toBe(false);
    app = await launch(context);
    const initial = await ready(app);
    expect(await initial.email.count(), "development must not require registration").toBe(0);
    await expect(initial.marker).toBeVisible();
    await assertDevelopment(app, initial.page, prepared);
    let page = initial.page;
    await expect(page).toHaveURL(/#\/calibration$/);
    await page.getByRole("button", { name: "Готово", exact: true }).click();
    await expect(page).toHaveURL(/#\/(?:%C2%A7|§)$/);
    await expect(page.locator(".root")).toBeVisible();
    const config = () => JSON.parse(readFileSync(join(prepared.userData, "config.json"), "utf8"));
    await expect.poll(() => config().first_calibrate).toBe(true);
    expect(config().eyeTypingDraftV1?.text).not.toBe("production-only-draft");
    await page.goto(`${devServerUrl}/#/settings`);
    await page.getByText("Перелистывание и выход из набора", { exact: true }).click();
    await page.getByRole("combobox", { name: "Способ перелистывания" }).press("Enter");
    await page.getByRole("option", { name: "Стрелки скрыты", exact: true }).click();
    await expect.poll(() => config().button_pageTurnMode).toBe("hidden");
    await page.goto(`${devServerUrl}/#/§`);
    await page.getByRole("button", { name: "Печать глазами", exact: true }).click();
    await expect(page).toHaveURL(/#\/eye-typing$/);
    await expect(page.getByRole("textbox", { name: "Черновик" })).toHaveText("");
    for (const name of ["а", "в", "Курсор", "В начало", "Символ вправо", "Буквы", "б"]) {
      await page.getByRole("button", { name, exact: true }).click();
    }
    await expect(page.getByRole("textbox", { name: "Черновик" })).toHaveText("абв");
    await expect(page.locator(".draft > span").first()).toHaveText("аб");
    await expect.poll(() => config().eyeTypingDraftV1).toEqual({ text: "абв", caret: 2 });
    await assertIsolated(app, prepared);
    await closeWithFixtureStats(app);
    app = undefined;
    expect(productionSnapshot(context)).toEqual(prepared.production);
    app = await launch(context);
    const reopened = await ready(app);
    await expect(reopened.email).toHaveCount(0);
    await expect(reopened.marker).toBeVisible();
    await assertDevelopment(app, reopened.page, prepared);
    page = reopened.page;
    await expect(page.locator(".root")).toBeVisible();
    await page.goto(`${devServerUrl}/#/settings`);
    await page.getByText("Перелистывание и выход из набора", { exact: true }).click();
    await expect(page.getByRole("combobox", { name: "Способ перелистывания" })).toHaveValue(
      "Стрелки скрыты"
    );
    await page.goto(`${devServerUrl}/#/§`);
    await page.getByRole("button", { name: "Печать глазами", exact: true }).click();
    await expect(page).toHaveURL(/#\/eye-typing$/);
    await expect(page.getByRole("textbox", { name: "Черновик" })).toHaveText("абв");
    await expect(page.locator(".draft > span").first()).toHaveText("аб");
    expect(config().eyeTypingDraftV1).toEqual({ text: "абв", caret: 2 });
    expect(config().button_pageTurnMode).toBe("hidden");
    await assertIsolated(app, prepared);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      await closeWithFixtureStats(app, failed);
    } finally {
      cleanupE2EContext(context);
    }
  }
});

test("development telemetry remains disabled after explicit opt-in", async () => {
  const prepared = prepare();
  let app: ElectronApplication | undefined;
  let failed = false;
  try {
    app = await launch(prepared.context);
    const { page, marker } = await ready(app);
    const accepted = await page.evaluate(async () => {
      const { ipcRenderer } = globalThis.require("electron");
      await ipcRenderer.invoke("telemetry:preference:set", "enabled");
      return ipcRenderer.invoke("telemetry:product", { kind: "openSettings" });
    });
    expect(accepted, "development must not create a telemetry sender after opt-in").toBe(false);
    await expect(marker).toBeVisible();
    await assertDevelopment(app, page, prepared);
    await assertIsolated(app, prepared);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      await closeWithFixtureStats(app, failed);
    } finally {
      cleanupE2EContext(prepared.context);
    }
  }
});
