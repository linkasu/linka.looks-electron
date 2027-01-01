import { ipcRenderer } from "electron";

let hasUnsavedChanges: (() => boolean) | undefined;

function preventUnload(event: BeforeUnloadEvent) {
  if (hasUnsavedChanges?.()) event.preventDefault();
}

/** Guards window closing while an editor is open. Returns a function that removes the guard. */
export function trackUnsavedChanges(check: () => boolean): () => void {
  hasUnsavedChanges = check;
  window.addEventListener("beforeunload", preventUnload);
  return () => {
    if (hasUnsavedChanges !== check) return;
    hasUnsavedChanges = undefined;
    window.removeEventListener("beforeunload", preventUnload);
  };
}

/** Resolves to true when there is nothing to lose or the user agreed to lose it. */
export function confirmLeave(): true | Promise<boolean> {
  return hasUnsavedChanges?.() ? ipcRenderer.invoke("editor:confirmLeave") : true;
}
