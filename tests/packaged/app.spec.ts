import { _electron as electron, expect, test, type Page } from "@playwright/test";
import AdmZip from "adm-zip";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  cleanupE2EContext,
  createE2EContext,
  firstTestWindow,
  standardConfig,
  withTestBubbleCleanup,
  writeLinkaSet,
  type E2EContext
} from "../e2e/helpers";

async function attachImageIpc(
  page: Page | undefined,
  pid: number | undefined,
  phase: "before-close" | "before-final-save" = "before-close"
) {
  const snapshot = page
    ? await page
        .evaluate(() => {
          const probe = Reflect.get(globalThis, "__LINKA_PACKAGED_IMAGE_IPC__");
          return probe
            ? { pendingImages: probe.pendingImages, records: probe.records }
            : { unavailable: true };
        })
        .catch(() => ({ unavailable: true }))
    : { unavailable: true };
  console.info("[DEBUG-ll-image]", JSON.stringify({ phase, ...snapshot }));
  try {
    await test.info().attach(
      phase === "before-close" ? `image-ipc-${pid}.json` : `image-ipc-${pid}-${phase}.json`,
      { body: JSON.stringify({ phase, ...snapshot }), contentType: "application/json" }
    );
  } catch {
    console.warn("[DEBUG-ll-image] IPC diagnostic attachment unavailable");
  }
}

async function launch(context: E2EContext) {
  const executablePath =
    process.env.PACKAGED_EXECUTABLE ||
    (process.platform === "win32"
      ? resolve("dist/win-unpacked/LINKa. смотри.exe")
      : resolve(
          `dist/mac${process.arch === "arm64" ? "-arm64" : ""}/LINKa. смотри.app/Contents/MacOS/LINKa. смотри`
        ));
  const application = await electron.launch({
    executablePath,
    timeout: 20000,
    args: ["-r", resolve("scripts/ci/startup-diagnostics.cjs"), "--remote-debugging-port=9343"],
    env: {
      ...process.env,
      IS_TEST: "1",
      TEST_USER_DATA_DIR: context.userDataDir,
      LINKA_HOME_DIR: context.homeDir,
      LOCALAPPDATA: context.root,
      NODE_ENV: "production",
      VITE_DEV_SERVER_URL: ""
    }
  });
  const app = await withTestBubbleCleanup(application, context);
  const pid = app.process().pid;
  const close = app.close.bind(app);
  let page: Page | undefined;
  app.close = async () => {
    try {
      await attachImageIpc(page, pid);
      try {
        const trace = test.info().outputPath(`electron-${pid}.zip`);
        await app.context().tracing.stop({ path: trace });
        await test.info().attach(`electron-${pid}.zip`, {
          path: trace,
          contentType: "application/zip"
        });
      } catch {
        await test
          .info()
          .attach(`electron-${pid}-unavailable.json`, {
            body: JSON.stringify({ unavailable: true }),
            contentType: "application/json"
          })
          .catch(() => console.warn("[DEBUG-ll-image] Electron trace attachment unavailable"));
      }
    } finally {
      await close();
    }
  };
  try {
    await app.context().tracing.start({ screenshots: true, snapshots: true, sources: true });
  } catch {
    console.warn("[DEBUG-ll-image] Electron tracing unavailable");
  }
  try {
    page = await app.firstWindow();
    await page.evaluate(() => {
      const ipc: import("electron").IpcRenderer = globalThis.require("electron").ipcRenderer;
      const invoke = ipc.invoke.bind(ipc);
      const basename = (value: unknown) =>
        typeof value === "string" && value.trim()
          ? value.split(/[\\/]/).pop()?.slice(0, 100) || null
          : null;
      const probe: {
        pendingImages: number;
        records: Array<{
          kind: "image" | "save";
          id: number;
          startedAt: number;
          settledAt: number | null;
          ok: boolean | null;
          pendingImages: number;
          imageName: string | null;
          errorName?: string;
        }>;
      } = { pendingImages: 0, records: [] };
      Reflect.set(globalThis, "__LINKA_PACKAGED_IMAGE_IPC__", probe);
      ipc.invoke = (channel, ...args) => {
        if (channel !== "storage:createImageFromText" && channel !== "storage:saveSet")
          return invoke(channel, ...args);
        const kind = channel === "storage:createImageFromText" ? "image" : "save";
        if (kind === "image") probe.pendingImages++;
        const record: (typeof probe.records)[number] = {
          kind,
          id: probe.records.length + 1,
          startedAt: performance.now(),
          settledAt: null,
          ok: null,
          // Preserve the count at call start, especially when save overlaps generation.
          pendingImages: probe.pendingImages,
          imageName: kind === "save" ? basename(args[2]?.pages?.[0]?.cards?.[0]?.imagePath) : null
        };
        probe.records.push(record);
        return (async () => {
          try {
            const response: unknown = await invoke(channel, ...args);
            record.ok = true;
            if (kind === "image") record.imageName = basename(response);
            return response;
          } catch (error) {
            record.ok = false;
            record.errorName = error instanceof Error ? error.name.slice(0, 40) : "UnknownError";
            throw error;
          } finally {
            record.settledAt = performance.now();
            if (kind === "image") probe.pendingImages--;
          }
        })();
      };
    });
  } catch {
    console.warn("[DEBUG-ll-image] IPC probe unavailable");
  }
  return app;
}

test("packaged startup, consent persistence, storage save and process reopen", async () => {
  const context = createE2EContext(false);
  const name = "packaged-startup.linka";
  writeLinkaSet(context.homeDir, name, standardConfig([{ id: "new", cardType: 3 }]));
  let app = await launch(context);
  try {
    let page = await firstTestWindow(app);
    await expect(page.getByText("Техническая статистика", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Не отправлять", exact: true }).click();
    const preference = join(context.userDataDir, "telemetry-preference-v3.json");
    await expect
      .poll(() => existsSync(preference) && JSON.parse(readFileSync(preference, "utf8")))
      .toEqual({ schemaVersion: 3, preference: "disabled" });
    const version = await page.evaluate(() =>
      globalThis.require("electron").ipcRenderer.invoke("app_version")
    );
    console.log("packaged-version", version);
    expect(version.isPackaged).toBe(true);
    expect(version.platform).toBe(process.platform);
    await page.evaluate((name) => {
      location.hash = `/edit/§${name}`;
    }, name);
    await page.getByRole("button", { name: "Открыть настройки набора" }).click();
    await page.getByLabel("Количество строк").fill("2");
    await page.keyboard.press("Escape");
    await expect(page.getByLabel("Количество строк")).toBeHidden();
    await page.locator(".v-app-bar button").last().click();
    await page.getByRole("button", { name: /^Сохранить$/ }).click();
    const config = () =>
      JSON.parse(new AdmZip(join(context.homeDir, name)).readAsText("config.json"));
    await expect.poll(() => config().pages[0].rows).toBe(2);
    await app.close();
    app = await launch(context);
    page = await firstTestWindow(app);
    await expect(page.getByText("packaged-startup", { exact: true })).toBeVisible();
    await expect(page.getByText("Техническая статистика", { exact: true })).toHaveCount(0);
    await page.evaluate((name) => {
      location.hash = `/set/§${name}`;
    }, name);
    await expect(page.locator(".grid")).toBeVisible();
    expect(config().pages[0].rows).toBe(2);
  } finally {
    await app.close();
    cleanupE2EContext(context);
  }
});

test("packaged editor generation IPC, cancel, save and reopen preserve existing assets", async () => {
  test.setTimeout(120000);
  const context = createE2EContext();
  const name = "packaged-images.linka";
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    "base64"
  );
  const audio = Buffer.from("existing audio bytes");
  writeLinkaSet(
    context.homeDir,
    name,
    standardConfig([
      {
        id: "target",
        cardType: 0,
        title: "Старая карточка",
        imagePath: "old.png",
        audioPath: "old.mp3",
        audioText: "Старый текст",
        audioVoice: "alena"
      },
      { id: "other", cardType: 0, title: "Другая карточка", imagePath: "old.png" }
    ]),
    { "old.png": png, "old.mp3": audio }
  );
  const file = join(context.homeDir, name);
  const original = readFileSync(file);
  let app = await launch(context);
  try {
    let page = await firstTestWindow(app);
    const edit = async () => {
      await page.evaluate((name) => {
        location.hash = `/edit/§${name}`;
      }, name);
      await page.getByRole("button", { name: "Старая карточка", exact: true }).click();
    };
    await page.waitForLoadState("domcontentloaded");
    await edit();
    const image = () => page.locator(".cards .selected .img");
    const before = await image().getAttribute("style");
    await page.getByRole("button", { name: "Создать из текста", exact: true }).click();
    await page.getByLabel("Текст для картинки").fill("Отменённый текст");
    await page.getByRole("button", { name: "Отмена", exact: true }).click();
    await expect(image()).toHaveAttribute("style", before!);
    for (const text of ["Повтор", "Повтор", "Новая картинка"]) {
      const previous = await image().getAttribute("style");
      await page.getByRole("button", { name: "Создать из текста", exact: true }).click();
      await page.getByLabel("Текст для картинки").fill(text);
      await page.getByRole("button", { name: "Создать", exact: true }).click();
      await expect(image()).not.toHaveAttribute("style", previous!);
    }
    expect(readFileSync(file)).toEqual(original);
    await app.close();
    expect(readFileSync(file)).toEqual(original);
    app = await launch(context);
    page = await firstTestWindow(app);
    await page.waitForLoadState("domcontentloaded");
    await edit();
    const previous = await image().getAttribute("style");
    await page.getByRole("button", { name: "Создать из текста", exact: true }).click();
    await page.getByLabel("Текст для картинки").fill("Сохранённая картинка");
    await page.getByRole("button", { name: "Создать", exact: true }).click();
    await expect(image()).not.toHaveAttribute("style", previous!);
    await attachImageIpc(page, app.process().pid, "before-final-save");
    await page.locator(".v-app-bar button").last().click();
    await page.getByRole("button", { name: /^Сохранить$/ }).click();
    const config = () => JSON.parse(new AdmZip(file).readAsText("config.json"));
    await expect.poll(() => config().pages[0].cards[0].imagePath).not.toBe("old.png");
    const saved = config();
    expect(saved.pages[0].cards[0]).toMatchObject({
      title: "Старая карточка",
      audioPath: "old.mp3",
      audioText: "Старый текст",
      audioVoice: "alena"
    });
    const zip = new AdmZip(file);
    expect(zip.readFile("old.png")).toEqual(png);
    expect(zip.readFile("old.mp3")).toEqual(audio);
    expect(zip.readFile(saved.pages[0].cards[0].imagePath)?.subarray(1, 4).toString()).toBe("PNG");
    await app.close();
    app = await launch(context);
    page = await firstTestWindow(app);
    await page.waitForLoadState("domcontentloaded");
    await page.evaluate((name) => {
      location.hash = `/set/§${name}`;
    }, name);
    await expect(page.getByRole("button", { name: "Старая карточка", exact: true })).toBeVisible();
    expect(config()).toEqual(saved);
  } finally {
    await app.close();
    cleanupE2EContext(context);
  }
});
