import { expect, test, type ElectronApplication } from "@playwright/test";
import { VUEJS_DEVTOOLS } from "electron-devtools-installer";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  cleanupE2EContext,
  createE2EContext,
  launchTestElectron,
  readTestBubbleState
} from "./helpers";

function mainBundleSha256() {
  return createHash("sha256")
    .update(readFileSync(resolve("dist-electron/main.js")))
    .digest("hex");
}

function profileRelativePath(profile: string, path?: string) {
  if (!path) return "<outside-profile>";
  const result = relative(profile, path);
  return result === ".." || result.startsWith(`..${sep}`) || isAbsolute(result)
    ? "<outside-profile>"
    : result || ".";
}

function cachedManifestMetadata(profile: string) {
  const path = join(profile, "extensions", VUEJS_DEVTOOLS.id, "manifest.json");
  if (!existsSync(path)) return { exists: false };
  try {
    const canonicalPath = realpathSync(path);
    if (profileRelativePath(profile, canonicalPath) === "<outside-profile>") {
      return { exists: true, outsideProfile: true };
    }
    const manifest = JSON.parse(readFileSync(canonicalPath, "utf8"));
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
      return { exists: true, malformed: true };
    }
    return {
      exists: true,
      name: typeof manifest.name === "string" ? manifest.name : null,
      version: typeof manifest.version === "string" ? manifest.version : null,
      manifest_version:
        typeof manifest.manifest_version === "number" ? manifest.manifest_version : null,
      hasKey: Object.hasOwn(manifest, "key")
    };
  } catch {
    return { exists: true, unreadableOrMalformed: true };
  }
}

for (const scenario of [
  {
    name: "installs Vue Devtools in a real development launch",
    startupMode: "development",
    invalidCache: false,
    installed: true,
    errors: 0
  },
  {
    name: "keeps a real development launch alive when cached Vue Devtools is invalid",
    startupMode: "development",
    invalidCache: true,
    installed: false,
    errors: 1
  },
  {
    name: "does not install Vue Devtools in a real production-mode launch",
    startupMode: "production",
    invalidCache: true,
    installed: false,
    errors: 0
  }
] as const) {
  test(scenario.name, async () => {
    test.setTimeout(120000);
    const context = createE2EContext();
    let app: ElectronApplication | undefined;
    try {
      if (scenario.invalidCache) {
        mkdirSync(join(context.userDataDir, "extensions", VUEJS_DEVTOOLS.id), { recursive: true });
      }
      const expectedProfile = realpathSync(context.userDataDir);
      const bundleSha256Before = mainBundleSha256();
      app = await launchTestElectron(context, false, scenario.startupMode);
      const window = await app.firstWindow();
      await window.waitForLoadState("domcontentloaded");
      await expect(window.locator("#app")).toBeVisible();
      await expect(window.locator("#app")).not.toBeEmpty();
      const state = await app.evaluate(({ app, session }, expectedProfile) => {
        const userData = app.getPath("userData");
        if (userData !== expectedProfile) throw new Error("DEVTOOLS_PROFILE_MISMATCH");
        const extensions = session.defaultSession.getAllExtensions();
        return {
          userData,
          nodeEnv: process.env.NODE_ENV,
          isTest: process.env.IS_TEST,
          extensionIds: extensions.map((extension) => extension.id),
          errors: Reflect.get(globalThis, "__LINKA_DEVTOOLS_INSTALL_ERRORS__"),
          lastError: Reflect.get(globalThis, "__LINKA_DEVTOOLS_INSTALL_ERROR__"),
          isPackaged: app.isPackaged,
          versions: {
            node: process.versions.node,
            electron: process.versions.electron,
            chrome: process.versions.chrome
          },
          extensions: extensions.map((extension) => ({
            id: extension.id,
            name: extension.name,
            version: extension.version,
            path: typeof extension.path === "string" ? extension.path : undefined
          }))
        };
      }, expectedProfile);
      const bundleSha256After = mainBundleSha256();
      const summary = {
        expectedChromeStoreId: VUEJS_DEVTOOLS.id,
        startupMode: scenario.startupMode,
        invalidCache: scenario.invalidCache,
        nodeEnv: state.nodeEnv,
        isTest: state.isTest,
        isPackaged: state.isPackaged,
        versions: state.versions,
        extensionIds: state.extensionIds,
        extensions: state.extensions.map((extension) => ({
          ...extension,
          path: profileRelativePath(expectedProfile, extension.path)
        })),
        errors: state.errors,
        lastError:
          typeof state.lastError === "string"
            ? state.lastError.split(expectedProfile).join("<profile>")
            : null,
        cachedManifest: cachedManifestMetadata(expectedProfile),
        bundleSha256Before,
        bundleSha256After
      };
      await test.info().attach("devtools-runtime.json", {
        body: Buffer.from(JSON.stringify(summary, null, 2)),
        contentType: "application/json"
      });
      expect(state.userData).toBe(realpathSync(context.userDataDir));
      expect(state.nodeEnv).toBe(scenario.startupMode);
      expect(state.isTest).toBeFalsy();
      expect(state.extensionIds.includes(VUEJS_DEVTOOLS.id)).toBe(scenario.installed);
      expect(state.errors).toBe(scenario.errors);
      const bubbleSupported = ["win32", "darwin"].includes(process.platform);
      if (bubbleSupported) {
        expect((await readTestBubbleState(app)).ok).toBe(true);
      }
      expect(
        await app.evaluate(() => Reflect.get(globalThis, "__LINKA_DEVTOOLS_BUBBLE_CHILDREN__"))
      ).toBe(bubbleSupported ? 1 : 0);
    } finally {
      try {
        await app?.close();
      } finally {
        cleanupE2EContext(context);
      }
    }
  });
}

test("rejects explicit devtools startup with a real tracker", async () => {
  const context = createE2EContext();
  try {
    await expect(launchTestElectron(context, true, "development")).rejects.toThrow(
      "E2E_STARTUP_MODE_REQUIRES_SYNTHETIC_TRACKER"
    );
  } finally {
    cleanupE2EContext(context);
  }
});
