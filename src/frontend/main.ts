import { ipcRenderer } from "electron";
import { isRuntimeProfileView } from "../electron/runtimeProfile";

void ipcRenderer
  .invoke("app:runtimeProfile")
  .then(async (view: unknown) => {
    if (!isRuntimeProfileView(view) || (view.syntheticIdentity && !__LINKA_DEVELOPMENT__))
      throw new Error("RUNTIME_PROFILE_INVALID");
    if (view.setsPath !== undefined) process.env.LINKA_HOME_DIR = view.setsPath;
    const { bootstrapApplication } = await import("./bootstrap");
    bootstrapApplication(view);
  })
  .catch(() => {
    const target = document.getElementById("app");
    if (target) target.textContent = "Не удалось безопасно открыть профиль приложения.";
  });
