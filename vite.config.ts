import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import electron from "vite-plugin-electron/simple";
import renderer from "vite-plugin-electron-renderer";
import { builtinModules } from "node:module";
import { resolve } from "node:path";
import pkg from "./package.json";

const external = [
  ...builtinModules,
  ...builtinModules.map((moduleName) => `node:${moduleName}`),
  ...Object.keys(pkg.dependencies || {}),
  ...Object.keys(pkg.optionalDependencies || {}),
  "@linkasu/tobii-electron/main",
  "original-fs",
  "eyelog/dist/TobiiProcess",
  "eyelog/dist/bound"
];

const alias = {
  "@frontend": resolve(__dirname, "src/frontend"),
  "@electron": resolve(__dirname, "src/electron"),
  "@common": resolve(__dirname, "src/common"),
  "@": resolve(__dirname, "src")
};

const installationTokensEnabled =
  process.env.TTS_INSTALLATION_TOKENS_ENABLED === "true" ? "true" : "false";

export default defineConfig(({ command }) => ({
  define: {
    __LINKA_DEVELOPMENT__: JSON.stringify(command === "serve"),
    "process.env.TTS_INSTALLATION_TOKENS_ENABLED": JSON.stringify(installationTokensEnabled)
  },
  resolve: {
    alias
  },
  plugins: [
    vue(),
    electron({
      main: {
        entry: "src/electron/main.ts",
        onstart({ startup }) {
          if (process.env.IS_TEST === "1") return;
          const port = process.env.ELECTRON_REMOTE_DEBUGGING_PORT || "9222";
          void startup([".", "--no-sandbox", `--remote-debugging-port=${port}`]);
        },
        vite: {
          define: {
            __LINKA_DEVELOPMENT__: JSON.stringify(command === "serve")
          },
          resolve: {
            alias
          },
          build: {
            outDir: "dist-electron",
            sourcemap: command === "serve",
            minify: command === "build",
            rollupOptions: {
              external
            }
          }
        }
      },
      preload: {
        input: "src/electron/bubble/preload.ts",
        vite: {
          build: {
            outDir: "dist-electron",
            rollupOptions: { output: { entryFileNames: "bubble-preload.js" } }
          }
        }
      },
      renderer: process.env.VITEST ? undefined : {}
    }),
    // Vitest runs in Node; Electron's require shims break native imports in integration specs.
    process.env.VITEST ? undefined : renderer()
  ],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: { main: resolve(__dirname, "index.html"), bubble: resolve(__dirname, "bubble.html") }
    }
  },
  test: {
    globals: true,
    environment: "jsdom",
    include: ["src/frontend/tests/unit/**/*.spec.ts"],
    exclude: ["src/frontend/tests/unit/CardsStorage.spec.ts"],
    setupFiles: ["src/frontend/tests/unit/setup.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      include: ["src/common/**/*.ts", "src/frontend/**/*.{ts,vue}"],
      exclude: ["src/**/*.d.ts", "src/frontend/tests/**", "src/frontend/main.ts"],
      thresholds: {
        branches: 18,
        functions: 15,
        lines: 22,
        statements: 21,
        "src/common/interfaces/ConfigFile.ts": {
          branches: 80,
          functions: 100,
          lines: 100,
          statements: 95
        },
        "src/frontend/store/index.ts": {
          branches: 60,
          functions: 80,
          lines: 80,
          statements: 80
        },
        "src/frontend/utils/TTS.ts": {
          branches: 70,
          functions: 85,
          lines: 90,
          statements: 85
        },
        "src/frontend/utils/editorLogic.ts": {
          branches: 75,
          functions: 100,
          lines: 90,
          statements: 90
        },
        "src/frontend/utils/setGameLogic.ts": {
          branches: 90,
          functions: 100,
          lines: 100,
          statements: 100
        },
        "src/frontend/components/EyeButton.vue": {
          branches: 80,
          functions: 100,
          lines: 100,
          statements: 85
        },
        "src/frontend/components/OutputLine.vue": {
          branches: 40,
          functions: 65,
          lines: 85,
          statements: 75
        },
        "src/frontend/components/SetGrid.vue": {
          branches: 60,
          functions: 50,
          lines: 80,
          statements: 75
        }
      }
    }
  },
  clearScreen: false
}));
