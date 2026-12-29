import { app } from "electron";

const waiting: string[] = [];
let receive: ((path: string) => void) | undefined;

/** Call before loading the app: macOS can report the file it was launched with that early. */
export function watchOpenedFiles(): void {
  app.on("open-file", (event, path) => {
    event.preventDefault();
    if (receive) receive(path);
    else waiting.push(path);
  });
}

export function receiveOpenedFiles(handler: (path: string) => void): void {
  receive = handler;
  for (const path of waiting.splice(0)) handler(path);
}
