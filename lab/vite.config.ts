// Build of "LINKa Лаборатория". The product build (../vite.config.ts) is not touched: this config
// compiles the same product sources into lab/dist and lab/dist-electron, with three lab hooks:
//   1. entry lab/src/main.ts (own profile, card folder, no telemetry) instead of src/electron/main.ts
//   2. overrides: a file at lab/overrides/<path inside src> replaces src/<path> in the lab only
//   3. patches: small checked text replacements in product files, listed below, and the window
//      title in index.html
import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";
import electron from "vite-plugin-electron/simple";
import renderer from "vite-plugin-electron-renderer";
import { builtinModules } from "node:module";
import { existsSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import pkg from "../package.json";

const repo = resolve(__dirname, "..");
const productSrc = resolve(repo, "src");
const overrides = resolve(__dirname, "overrides");

const PATCHES: { file: string; from: string; to: string }[] = [
  {
    // Own tobiifree pipe, so the lab and the product can run at the same time.
    file: "src/electron/looksMain.ts",
    from: 'socketName: "su.linka.looks.tobiifree"',
    to: 'socketName: "su.linka.looks.lab.tobiifree"'
  }
];

function labHooks(): Plugin {
  return {
    name: "linka-lab-hooks",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!importer || source.startsWith("\0")) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved || !resolved.id.startsWith(productSrc + sep)) return null;
      const replacement = resolve(overrides, relative(productSrc, resolved.id));
      return existsSync(replacement) ? replacement : null;
    },
    transformIndexHtml(html, context) {
      if (
        !context.filename.endsWith(`${sep}index.html`) &&
        !context.filename.endsWith("/index.html")
      )
        return html;
      // The window and taskbar show which «Смотри» is open.
      if (!/<title>[^<]*<\/title>/.test(html)) throw new Error("lab patch: <title> not found");
      return html.replace(/<title>[^<]*<\/title>/, "<title>LINKa Лаборатория</title>");
    },
    transform(code, id) {
      const file = relative(repo, id.split("?")[0]).split(sep).join("/");
      let result = code;
      for (const patch of PATCHES.filter((item) => item.file === file)) {
        if (!result.includes(patch.from))
          throw new Error(`lab patch no longer applies to ${file}: ${patch.from}`);
        result = result.replace(patch.from, patch.to);
      }
      return result === code ? null : result;
    }
  };
}

const external = [
  ...builtinModules,
  ...builtinModules.map((moduleName) => `node:${moduleName}`),
  // electron-updater is bundled from the lab stub instead of being loaded from node_modules.
  ...Object.keys(pkg.dependencies || {}).filter((name) => name !== "electron-updater"),
  "original-fs",
  "eyelog/dist/TobiiProcess",
  "eyelog/dist/bound"
];

const alias = {
  "electron-updater": resolve(__dirname, "src/stubs/electron-updater.ts"),
  "@frontend": resolve(repo, "src/frontend"),
  "@electron": resolve(repo, "src/electron"),
  "@common": resolve(repo, "src/common"),
  "@": resolve(repo, "src")
};

export default defineConfig(({ command }) => ({
  root: repo,
  define: {
    "process.env.TTS_INSTALLATION_TOKENS_ENABLED": JSON.stringify(
      process.env.TTS_INSTALLATION_TOKENS_ENABLED === "true" ? "true" : "false"
    )
  },
  resolve: { alias },
  plugins: [
    labHooks(),
    vue(),
    electron({
      main: {
        entry: resolve(__dirname, "src/main.ts"),
        vite: {
          root: repo,
          resolve: { alias },
          plugins: [labHooks()],
          build: {
            outDir: resolve(__dirname, "dist-electron"),
            sourcemap: command === "serve",
            minify: command === "build",
            rollupOptions: { external }
          }
        }
      },
      preload: {
        input: resolve(repo, "src/electron/bubble/preload.ts"),
        vite: {
          root: repo,
          build: {
            outDir: resolve(__dirname, "dist-electron"),
            rollupOptions: { output: { entryFileNames: "bubble-preload.js" } }
          }
        }
      },
      renderer: {}
    }),
    renderer()
  ],
  build: {
    outDir: resolve(__dirname, "dist"),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(repo, "index.html"),
        bubble: resolve(repo, "bubble.html"),
        // Lab windows of computer control → lab/dist/lab/control/*.html
        labOverlay: resolve(__dirname, "control/overlay.html"),
        labPanel: resolve(__dirname, "control/panel.html"),
        labKeyboard: resolve(__dirname, "control/keyboard.html"),
        labFavorites: resolve(__dirname, "control/favorites.html")
      }
    }
  }
}));
