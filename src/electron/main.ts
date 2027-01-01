import { app, protocol } from "electron";
import { join } from "node:path";
import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { watchOpenedFiles } from "./openedFiles";
import { reportStartupImportFailure } from "./startupFailure";
import { resolveRuntimeProfile } from "./runtimeProfile";
import { prepareDevelopmentDirectories } from "./runtimeProfilePaths";
import { resolveLibraryPath } from "../common/libraryPath";

protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { secure: true, standard: true } }
]);

function startApplication(): void {
  const libraryOverride = process.env.LINKA_HOME_DIR;
  const productionUserDataPath = app.getPath("userData");
  const profile = resolveRuntimeProfile({
    isPackaged: app.isPackaged,
    isDevelopmentBuild: __LINKA_DEVELOPMENT__,
    isTest: process.env.IS_TEST === "1",
    appDataPath: app.getPath("appData"),
    documentsPath: app.getPath("documents"),
    productionUserDataPath,
    testUserDataPath: process.env.TEST_USER_DATA_DIR,
    testSetsPath: libraryOverride
  });
  prepareDevelopmentDirectories(profile, {
    userDataPath: productionUserDataPath,
    setsPath: resolveLibraryPath(libraryOverride, homedir())
  });
  if (profile.userDataPath !== productionUserDataPath)
    app.setPath("userData", profile.userDataPath);

  const resume = process.argv.includes("--bubble-resume");
  const agent = process.argv.includes("--bubble-agent") || resume;
  const control = process.argv.includes("--bubble-control");
  const baseUserData = app.getPath("userData");

  if (agent || control) {
    const directory = join(baseUserData, "bubble-agent");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    app.setPath("userData", directory);
    if (!["win32", "darwin"].includes(process.platform)) app.quit();
    else if (control) {
      void import("./bubble/client")
        .then(({ prepareBubbleUpdate }) => prepareBubbleUpdate())
        .then(
          () => app.exit(0),
          () => app.exit(2)
        );
    } else
      void import("./bubble/agent")
        .then(async ({ startBubbleAgent }) => {
          if (resume) {
            try {
              const ticket = JSON.parse(
                readFileSync(join(directory, "resume-after-update.json"), "utf8")
              );
              const { bubbleInstallationId } = await import("./bubble/client");
              if (
                ticket.installationId !== bubbleInstallationId() ||
                !Number.isFinite(ticket.createdAt) ||
                Date.now() - ticket.createdAt < 0 ||
                Date.now() - ticket.createdAt > 3600000
              ) {
                app.quit();
                return;
              }
            } catch {
              app.quit();
              return;
            }
          }
          if (!app.requestSingleInstanceLock()) {
            app.quit();
            return;
          }
          await startBubbleAgent(baseUserData, profile.kind);
        })
        .catch(() => app.quit());
  } else if (process.env.IS_TEST === "1" || app.requestSingleInstanceLock()) {
    watchOpenedFiles();
    if (profile.setsPath !== undefined) process.env.LINKA_HOME_DIR = profile.setsPath;
    void import("./looksMain")
      .finally(() => {
        // Children must re-admit the original library override, not the selected dev path.
        if (libraryOverride === undefined) delete process.env.LINKA_HOME_DIR;
        else process.env.LINKA_HOME_DIR = libraryOverride;
      })
      .then(({ initializeLooksMain }) => initializeLooksMain(profile))
      .catch((error: unknown) => {
        reportStartupImportFailure(error);
        app.exit(1);
      });
  } else app.quit();
}

if (process.env.PRINT_APP_VERSION === "1") {
  void app.whenReady().then(() => {
    console.log(app.getVersion());
    app.exit(0);
  });
} else {
  try {
    startApplication();
  } catch {
    console.error("Не удалось безопасно выбрать профиль приложения.");
    app.exit(1);
  }
}
