import { dialog, ipcMain, type BrowserWindow, type MessageBoxSyncOptions } from "electron";

const LEAVE = 1;
const question: MessageBoxSyncOptions = {
  type: "warning",
  message: "Выйти без сохранения?",
  detail: "Несохранённые изменения будут потеряны.",
  buttons: ["Продолжить редактирование", "Выйти без сохранения"],
  defaultId: 0,
  cancelId: 0,
  noLink: true
};

function confirmLeave(win: BrowserWindow): boolean {
  // A modal question would block automated tests that close the app mid-edit.
  if (process.env.IS_TEST === "1") return true;
  return dialog.showMessageBoxSync(win, question) === LEAVE;
}

// The editor cancels "beforeunload" while it has unsaved changes, so closing the window,
// quitting the app and reloading the page all end up here.
export function registerUnsavedChanges(win: BrowserWindow, isUpdating: () => boolean): void {
  win.webContents.on("will-prevent-unload", (event) => {
    // The renderer asks before it requests an update, so do not ask twice.
    if (isUpdating() || confirmLeave(win)) event.preventDefault();
  });
  ipcMain.removeHandler("editor:confirmLeave");
  ipcMain.handle("editor:confirmLeave", () => confirmLeave(win));
}
