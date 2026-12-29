import { defineConfig } from "@playwright/test";
import { assertElectronDesktopAllowed } from "./scripts/ci/electron-test-permission.cjs";

assertElectronDesktopAllowed();

process.env.NO_PROXY = [process.env.NO_PROXY, "localhost", "127.0.0.1", "::1"]
  .filter(Boolean)
  .join(",");
process.env.no_proxy = [process.env.no_proxy, "localhost", "127.0.0.1", "::1"]
  .filter(Boolean)
  .join(",");

const e2eDevServerUrl = process.env.E2E_DEV_SERVER_URL || "http://127.0.0.1:5174";
const e2eRemoteDebuggingPort = process.env.E2E_REMOTE_DEBUGGING_PORT || "9322";
const e2eDevServerPort = new URL(e2eDevServerUrl).port || "5174";
const e2eDevServerHost = new URL(e2eDevServerUrl).hostname;

process.env.E2E_DEV_SERVER_URL = e2eDevServerUrl;
process.env.E2E_REMOTE_DEBUGGING_PORT = e2eRemoteDebuggingPort;

export default defineConfig({
  testDir: "tests/e2e",
  // Checks runs these browser-only suites with their own Vite server and baseURL.
  testIgnore: ["**/keyboard-prototype.spec.ts", "**/typing-caret.spec.ts"],
  timeout: 30000,
  fullyParallel: false,
  workers: 1,
  webServer: {
    command: `npm run serve -- --host ${e2eDevServerHost} --port ${e2eDevServerPort} --strictPort`,
    env: {
      IS_TEST: "1",
      ELECTRON_REMOTE_DEBUGGING_PORT: e2eRemoteDebuggingPort
    },
    url: e2eDevServerUrl,
    reuseExistingServer: false,
    timeout: 30000
  }
});
