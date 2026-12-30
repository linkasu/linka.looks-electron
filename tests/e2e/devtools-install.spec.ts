import { expect, test, type ElectronApplication } from "@playwright/test";
import { VUEJS_DEVTOOLS } from "electron-devtools-installer";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import {
  cleanupE2EContext,
  createE2EContext,
  launchTestElectron,
  readTestBubbleState
} from "./helpers";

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
    const expectedProfile = join(context.root, "appData", "linka.looks.development");
    let app: ElectronApplication | undefined;
    try {
      if (scenario.invalidCache) {
        mkdirSync(join(expectedProfile, "extensions", VUEJS_DEVTOOLS.id), { recursive: true });
      }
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
          errors: Reflect.get(globalThis, "__LINKA_DEVTOOLS_INSTALL_ERRORS__"),
          extensions: extensions.map((extension) => ({
            id: extension.id,
            name: extension.name,
            version: extension.version,
            path: typeof extension.path === "string" ? extension.path : undefined
          }))
        };
      }, expectedProfile);
      expect(state.userData).toBe(realpathSync(expectedProfile));
      expect(state.nodeEnv).toBe(scenario.startupMode);
      expect(state.isTest).toBeFalsy();
      expect(state.extensions).toHaveLength(scenario.installed ? 1 : 0);
      if (scenario.installed) {
        const extension = state.extensions[0];
        // Chrome Store IDs name cache directories; unpacked native IDs may differ.
        const expectedExtensionPath = join(expectedProfile, "extensions", VUEJS_DEVTOOLS.id);
        expect(extension.path).toBe(expectedExtensionPath);
        expect(realpathSync(expectedExtensionPath)).toBe(expectedExtensionPath);
        const manifestPath = join(expectedExtensionPath, "manifest.json");
        expect(realpathSync(manifestPath)).toBe(manifestPath);
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
        expect(extension.id).toMatch(/^[a-p]{32}$/);
        expect(extension.name).toBe("Vue.js devtools");
        expect(extension.name).toBe(manifest.name);
        expect(extension.version).toBe(manifest.version);
      }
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
