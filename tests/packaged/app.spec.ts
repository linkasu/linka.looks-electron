import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator
} from "@playwright/test";
import AdmZip from "adm-zip";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { assertElectronDesktopAllowed } from "../../scripts/ci/electron-test-permission.cjs";
import {
  CardType,
  CURRENT_SET_VERSION,
  type ConfigFile
} from "../../src/common/interfaces/ConfigFile";
import {
  cleanupE2EContext,
  createE2EContext,
  firstTestWindow,
  standardConfig,
  withTestBubbleCleanup,
  writeLinkaSet,
  type E2EContext
} from "../e2e/helpers";

async function launch(context: E2EContext, developmentOverrides = false) {
  assertElectronDesktopAllowed();
  const tmp = join(realpathSync(context.root), "tmp");
  mkdirSync(tmp, { recursive: true });
  const tempDir = realpathSync(tmp);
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
    args: [
      "-r",
      resolve("scripts/ci/startup-diagnostics.cjs"),
      "--remote-debugging-port=9343",
      ...(developmentOverrides ? ["--development", "--dev-profile"] : [])
    ],
    env: {
      ...process.env,
      IS_TEST: "1",
      TEST_USER_DATA_DIR: context.userDataDir,
      LINKA_HOME_DIR: context.homeDir,
      LOCALAPPDATA: context.root,
      NODE_ENV: "production",
      ...(developmentOverrides
        ? { NODE_ENV: "development", LINKA_DEVELOPMENT: "1", __LINKA_DEVELOPMENT__: "true" }
        : {}),
      TMPDIR: tempDir,
      TEMP: tempDir,
      TMP: tempDir,
      VITE_DEV_SERVER_URL: ""
    }
  });
  return withTestBubbleCleanup(application, context);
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
    await page.getByRole("button", { name: /^Сохранить$/ }).click();
    await expect(page.getByText("Набор сохранён", { exact: true })).toBeVisible();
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

test("creates a default set with the external delay dependency", async () => {
  const context = createE2EContext();
  const name = "delay-default.linka";
  const sentinelName = "delay-sentinel.linka";
  const sentinel = join(context.homeDir, sentinelName);
  const destination = join(context.homeDir, name);
  const settings = join(context.userDataDir, "config.json");
  let app: ElectronApplication | undefined;
  try {
    writeLinkaSet(
      context.homeDir,
      sentinelName,
      standardConfig([{ id: "sentinel", cardType: CardType.EmptyCard }])
    );
    const originalSentinel = readFileSync(sentinel);
    app = await launch(context);
    let page = await firstTestWindow(app);
    await page.waitForLoadState("domcontentloaded");
    await expect(page.locator("#app")).not.toBeEmpty();
    const libraryNames = readdirSync(context.homeDir).sort();
    const sentinelBytes = readFileSync(sentinel);
    const settingsBytes = readFileSync(settings);
    expect(sentinelBytes).toEqual(originalSentinel);
    expect(existsSync(destination)).toBe(false);

    const temp: string = await page.evaluate((name) => {
      return globalThis.require("electron").ipcRenderer.invoke("storage:defaultToTemp", name);
    }, name);
    const canonicalTemp = realpathSync(temp);
    expect(dirname(dirname(canonicalTemp))).toBe(realpathSync(join(context.root, "tmp")));
    expect(basename(dirname(canonicalTemp))).toMatch(/^linka-set-/);
    expect(existsSync(destination)).toBe(false);
    expect(readdirSync(context.homeDir).sort()).toEqual(libraryNames);
    expect(readFileSync(sentinel)).toEqual(sentinelBytes);
    expect(readFileSync(settings)).toEqual(settingsBytes);

    const config: ConfigFile = JSON.parse(new AdmZip(canonicalTemp).readAsText("config.json"));
    expect(config).toEqual({
      version: CURRENT_SET_VERSION,
      withoutSpace: false,
      directSet: false,
      quizAutoNext: true,
      quizReadQuestion: false,
      pages: [
        {
          id: expect.stringMatching(/\S+/),
          mode: "standard",
          columns: 3,
          rows: 3,
          cards: Array.from({ length: 9 }, () => ({
            id: expect.stringMatching(/\S+/),
            cardType: CardType.NewCard
          }))
        }
      ]
    });
    expect(new Set(config.pages![0].cards.map((card) => card.id)).size).toBe(9);
    const tempConfig = await page.evaluate((temp) => {
      return globalThis.require("electron").ipcRenderer.invoke("storage:getConfigFile", temp);
    }, temp);
    expect(tempConfig).toEqual(config);

    await page.evaluate(
      ({ temp, name, config }) =>
        globalThis
          .require("electron")
          .ipcRenderer.invoke("storage:saveSet", temp, name, config, true),
      { temp, name, config }
    );
    expect(existsSync(destination)).toBe(true);
    expect(readdirSync(context.homeDir).sort()).toEqual([...libraryNames, name].sort());
    const saved: ConfigFile = JSON.parse(new AdmZip(destination).readAsText("config.json"));
    expect(saved).toEqual({
      ...config,
      pages: [
        {
          ...config.pages![0],
          cards: Array.from({ length: 9 }, () => ({
            id: expect.stringMatching(/\S+/),
            cardType: CardType.EmptyCard
          }))
        }
      ]
    });
    expect(new Set(saved.pages![0].cards.map((card) => card.id)).size).toBe(9);
    expect(readFileSync(sentinel)).toEqual(sentinelBytes);
    await app.close();
    app = undefined;
    expect(readFileSync(sentinel)).toEqual(sentinelBytes);
    app = await launch(context);
    page = await firstTestWindow(app);
    await page.waitForLoadState("domcontentloaded");
    await expect(page.locator("#app")).not.toBeEmpty();
    const reopened = await page.evaluate((name) => {
      return globalThis.require("electron").ipcRenderer.invoke("storage:getConfigFile", name);
    }, name);
    expect(reopened).toEqual(saved);
    expect(JSON.parse(new AdmZip(destination).readAsText("config.json"))).toEqual(saved);
    expect(readdirSync(context.homeDir).sort()).toEqual([...libraryNames, name].sort());
    expect(readFileSync(sentinel)).toEqual(sentinelBytes);
  } finally {
    try {
      await app?.close();
    } finally {
      cleanupE2EContext(context);
    }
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
    // The app closes the unsaved editor itself; Playwright must not answer the same question.
    page.on("dialog", () => {});
    const edit = async () => {
      await page.evaluate((name) => {
        location.hash = `/edit/§${name}`;
      }, name);
      await page.getByRole("button", { name: "Старая карточка", exact: true }).click();
    };
    await page.waitForLoadState("domcontentloaded");
    await edit();
    const image = () => page.locator(".cards .selected .img");
    const createText = () => page.getByRole("button", { name: "Создать из текста", exact: true });
    await expect(image()).toHaveAttribute("style", /blob:/);
    const before = await image().getAttribute("style");
    await createText().click();
    await page.getByLabel("Текст для картинки").fill("Отменённый текст");
    await page.getByRole("button", { name: "Отмена", exact: true }).click();
    await expect(image()).toHaveAttribute("style", before!);
    for (const text of ["Повтор", "Повтор", "Новая картинка"]) {
      const previous = await image().getAttribute("style");
      await createText().click();
      await page.getByLabel("Текст для картинки").fill(text);
      await page.getByRole("button", { name: "Создать", exact: true }).click();
      // Old-image loading can change CSS; wait for the activator before trusting a new image.
      await expect(createText()).toBeEnabled();
      await expect(image()).not.toHaveAttribute("style", previous!);
    }
    expect(readFileSync(file)).toEqual(original);
    await app.close();
    expect(readFileSync(file)).toEqual(original);
    app = await launch(context);
    page = await firstTestWindow(app);
    await page.waitForLoadState("domcontentloaded");
    await edit();
    await expect(image()).toHaveAttribute("style", /blob:/);
    const previous = await image().getAttribute("style");
    await createText().click();
    await page.getByLabel("Текст для картинки").fill("Сохранённая картинка");
    await page.getByRole("button", { name: "Создать", exact: true }).click();
    await expect(createText()).toBeEnabled();
    await expect(image()).not.toHaveAttribute("style", previous!);
    await page.getByRole("button", { name: /^Сохранить$/ }).click();
    await expect(page.getByText("Набор сохранён", { exact: true })).toBeVisible();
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

test("packaged apps ignore development environment and arguments", async () => {
  const context = createE2EContext();
  const config = join(context.userDataDir, "config.json");
  writeFileSync(
    config,
    JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), pcHash: "unknow" })
  );
  let app: ElectronApplication | undefined;
  try {
    app = await launch(context, true);
    expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true);
    expect(await app.evaluate(({ app }) => app.getPath("userData"))).toBe(
      realpathSync(context.userDataDir)
    );
    const page = await app.firstWindow();
    await expect(
      page.getByRole("textbox", { name: "Электронная почта", exact: true })
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Получить код", exact: true })).toBeVisible();
    await expect(
      page.getByRole("status", { name: "Разработка: отдельный профиль", exact: true })
    ).toHaveCount(0);
  } finally {
    try {
      await app?.close();
    } finally {
      cleanupE2EContext(context);
    }
  }
});

test("qualifies packaged Canvas text, fonts and persisted pixels across span and wrapping", async () => {
  test.setTimeout(240000);
  const testInfo = test.info();
  const context = createE2EContext();
  const evidence = join(testInfo.project.outputDir, "canvas-fonts-45");
  const oldImage = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    "base64"
  );
  const audio = Buffer.from("existing audio asset");
  const shortText = "Хочу пить";
  const longText = "Мне нужна помощь, пожалуйста, подойдите ко мне";
  const punctuation = '<script> & "кавычки" \' \\';
  const decode = async (image: Locator, bytes?: Buffer) => {
    const decoded = await image.evaluate(async (element, base64) => {
      const source = base64
        ? `data:image/png;base64,${base64}`
        : getComputedStyle(element).backgroundImage.match(/url\("(.+)"\)/)?.[1];
      if (!source) throw new Error("Missing generated image");
      const raw = new Uint8Array(await (await fetch(source)).arrayBuffer());
      const img = new Image();
      img.src = source;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let left = canvas.width,
        right = 0,
        top = canvas.height,
        bottom = 0;
      for (let y = 0; y < canvas.height; y++) {
        for (let x = 0; x < canvas.width; x++) {
          if (pixels[(y * canvas.width + x) * 4] < 250) {
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
          }
        }
      }
      return {
        metrics: { width: canvas.width, height: canvas.height, left, right, top, bottom },
        png: btoa(Array.from(raw, (byte) => String.fromCharCode(byte)).join(""))
      };
    }, bytes?.toString("base64"));
    const png = Buffer.from(decoded.png, "base64");
    return {
      metrics: decoded.metrics,
      png,
      sha256: createHash("sha256").update(png).digest("hex")
    };
  };
  const savedSets: Array<{
    name: string;
    span: number;
    wrap: boolean;
    config: ConfigFile;
    archive: Buffer;
    before: Awaited<ReturnType<typeof decode>>;
  }> = [];
  let app: ElectronApplication | undefined;
  try {
    // Fail on a pre-existing evidence directory rather than replacing unknown output.
    mkdirSync(evidence);
    app = await launch(context);
    let page = await firstTestWindow(app);
    await page.waitForLoadState("domcontentloaded");
    const runtime = await app.evaluate(() => ({
      platform: process.platform,
      arch: process.arch,
      electronVersion: process.versions.electron
    }));
    for (const span of [1, 3]) {
      for (const wrap of [false, true]) {
        const name = `canvas-fonts-${span}-${wrap ? "wrap" : "single-line"}.linka`;
        const config = standardConfig([
          {
            id: "target",
            cardType: 0,
            title: "Исходная карточка",
            ...(span > 1 ? { width: span } : {}),
            imagePath: "old.png",
            audioPath: "voice.mp3",
            audioText: "Исходная озвучка",
            audioVoice: "old-voice"
          },
          { id: "empty-1", cardType: CardType.EmptyCard },
          { id: "empty-2", cardType: CardType.EmptyCard },
          { id: "other", cardType: 0, title: "Старая картинка", imagePath: "old.png" },
          ...Array.from({ length: 5 }, (_, index) => ({
            id: `empty-${index + 4}`,
            cardType: CardType.EmptyCard
          }))
        ]);
        config.pages[0].columns = 3;
        config.pages[0].rows = 3;
        writeLinkaSet(context.homeDir, name, config, {
          "old.png": oldImage,
          "voice.mp3": audio
        });
        const file = join(context.homeDir, name);
        const original = readFileSync(file);
        await page.evaluate(() => {
          location.hash = "/§";
        });
        await expect(
          page.getByRole("button", { name: "Исходная карточка", exact: true })
        ).toHaveCount(0);
        await page.evaluate((name) => {
          location.hash = `/edit/§${name}`;
        }, name);
        await expect(page.locator(".v-app-bar-title").filter({ hasText: name })).toHaveText(name);
        await page.getByRole("button", { name: "Исходная карточка", exact: true }).click();
        const image = page.locator(".cards .selected .img");
        const createText = page.getByRole("button", { name: "Создать из текста", exact: true });
        await expect(image).toHaveAttribute("style", /blob:/);
        await expect.poll(async () => (await decode(image)).png.equals(oldImage)).toBe(true);
        const areaRatio = await image.evaluate((element) => {
          const bounds = element.getBoundingClientRect();
          return bounds.width / bounds.height;
        });
        expect(areaRatio).toBeGreaterThan(0);
        expect(Number.isFinite(areaRatio)).toBe(true);
        const expectedWidth = Math.max(1, Math.round(1024 * Math.min(1, areaRatio)));
        const expectedHeight = Math.max(1, Math.round(1024 * Math.min(1, 1 / areaRatio)));
        const samples: Array<Awaited<ReturnType<typeof decode>>> = [];
        for (const text of wrap
          ? [shortText, punctuation, longText]
          : [longText, punctuation, shortText]) {
          const previousHash = (await decode(image)).sha256;
          await createText.click();
          await page.getByLabel("Переносить текст", { exact: true }).setChecked(wrap);
          await page.getByLabel("Текст для картинки").fill(text);
          await page.getByRole("button", { name: "Создать", exact: true }).click();
          await expect(page.getByLabel("Текст для картинки")).toBeHidden();
          // The public activator stays disabled until the asynchronous generation finishes.
          await expect(createText).toBeEnabled();
          await expect.poll(async () => (await decode(image)).sha256).not.toBe(previousHash);
          const generated = await decode(image);
          const metrics = generated.metrics;
          expect(metrics.width).toBe(expectedWidth);
          expect(metrics.height).toBe(expectedHeight);
          expect(metrics.right).toBeGreaterThan(metrics.left);
          expect(metrics.bottom).toBeGreaterThanOrEqual(metrics.top);
          expect(metrics.left).toBeGreaterThan(1);
          expect(metrics.top).toBeGreaterThan(1);
          expect(metrics.right).toBeLessThan(metrics.width - 2);
          expect(metrics.bottom).toBeLessThan(metrics.height - 2);
          if (text === shortText && !wrap) {
            expect(metrics.right - metrics.left).toBeGreaterThan(
              (metrics.bottom - metrics.top) * 3
            );
          }
          if (text === longText && wrap) {
            expect(metrics.bottom - metrics.top).toBeGreaterThan(metrics.height * 0.3);
          }
          expect(readFileSync(file)).toEqual(original);
          samples.push(generated);
        }
        const before = samples[samples.length - 1];
        await page.getByRole("button", { name: /^Сохранить$/ }).click();
        await expect(page.getByText("Набор сохранён", { exact: true })).toBeVisible();
        await expect
          .poll(
            () => JSON.parse(new AdmZip(file).readAsText("config.json")).pages[0].cards[0].imagePath
          )
          .not.toBe("old.png");
        const zip = new AdmZip(file);
        const saved: ConfigFile = JSON.parse(zip.readAsText("config.json"));
        const imagePath = saved.pages![0].cards[0].imagePath!;
        expect(imagePath).toMatch(/\.png$/);
        expect(saved).toEqual({
          ...config,
          pages: [
            {
              ...config.pages[0],
              cards: [{ ...config.pages[0].cards[0], imagePath }, ...config.pages[0].cards.slice(1)]
            }
          ]
        });
        expect(zip.readFile("old.png")).toEqual(oldImage);
        expect(zip.readFile("voice.mp3")).toEqual(audio);
        const persistedPng = zip.readFile(imagePath);
        expect(persistedPng).not.toBeNull();
        const persisted = await decode(image, persistedPng!);
        expect(persisted.metrics).toEqual(before.metrics);
        expect(persisted.sha256).toBe(before.sha256);
        if ((span === 1 && !wrap) || (span === 3 && wrap)) {
          writeFileSync(
            join(evidence, `span${span}-${wrap ? "wrap" : "single-line"}.png`),
            persistedPng!,
            { flag: "wx" }
          );
        }
        savedSets.push({ name, span, wrap, config: saved, archive: readFileSync(file), before });
      }
    }
    await app.close();
    app = undefined;
    app = await launch(context);
    page = await firstTestWindow(app);
    await page.waitForLoadState("domcontentloaded");
    const results = [];
    for (const saved of savedSets) {
      await page.evaluate((name) => {
        location.hash = `/set/§${name}`;
      }, saved.name);
      const card = page.getByRole("button", { name: "Исходная карточка", exact: true });
      await expect(card).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Старая картинка", exact: true })
      ).toBeVisible();
      const image = card.locator(".img");
      await expect.poll(async () => (await decode(image)).sha256).toBe(saved.before.sha256);
      const visible = await decode(image);
      const archive = readFileSync(join(context.homeDir, saved.name));
      expect(archive).toEqual(saved.archive);
      const zip = new AdmZip(archive);
      expect(JSON.parse(zip.readAsText("config.json"))).toEqual(saved.config);
      expect(zip.readFile("old.png")).toEqual(oldImage);
      expect(zip.readFile("voice.mp3")).toEqual(audio);
      const png = zip.readFile(saved.config.pages![0].cards[0].imagePath!);
      expect(png).not.toBeNull();
      const after = await decode(image, png!);
      expect(after.metrics).toEqual(saved.before.metrics);
      expect(after.sha256).toBe(saved.before.sha256);
      expect(visible.metrics).toEqual(after.metrics);
      results.push({
        span: saved.span,
        wrap: saved.wrap,
        generatedSamples: 3,
        before: saved.before.metrics,
        after: after.metrics,
        contentHashMatches: after.sha256 === saved.before.sha256,
        renderedHashMatches: visible.sha256 === after.sha256,
        publicCardVisible: true,
        sourceUnchangedBeforeSave: true,
        originalAssetsPreserved: true,
        configAndOtherCardsPreserved: true,
        savedArchiveUnchangedAfterRestart: true
      });
    }
    writeFileSync(
      join(evidence, "result.json"),
      JSON.stringify({ ...runtime, variants: results }, null, 2) + "\n",
      { flag: "wx" }
    );
  } finally {
    try {
      await app?.close();
    } finally {
      cleanupE2EContext(context);
    }
  }
});
