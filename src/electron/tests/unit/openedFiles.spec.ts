import { EventEmitter } from "node:events";

const mocks = vi.hoisted(() => ({ app: undefined as unknown as EventEmitter }));
vi.mock("electron", () => ({
  get app() {
    return mocks.app;
  }
}));

async function load() {
  vi.resetModules();
  mocks.app = new EventEmitter();
  return import("../../openedFiles");
}

function open(path: string) {
  const event = { preventDefault: vi.fn() };
  mocks.app.emit("open-file", event, path);
  return event;
}

describe("files opened from Finder", () => {
  it("keeps files that arrive before the app can show them", async () => {
    const { receiveOpenedFiles, watchOpenedFiles } = await load();
    watchOpenedFiles();
    expect(open("/Desktop/1.linka").preventDefault).toHaveBeenCalledOnce();
    open("/Desktop/2.linka");
    const receive = vi.fn();
    receiveOpenedFiles(receive);
    expect(receive.mock.calls).toEqual([["/Desktop/1.linka"], ["/Desktop/2.linka"]]);
  });

  it("passes later files on at once and only once", async () => {
    const { receiveOpenedFiles, watchOpenedFiles } = await load();
    watchOpenedFiles();
    const receive = vi.fn();
    receiveOpenedFiles(receive);
    expect(receive).not.toHaveBeenCalled();
    open("/Desktop/1.linka");
    expect(receive.mock.calls).toEqual([["/Desktop/1.linka"]]);
  });
});
