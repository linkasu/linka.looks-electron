import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareBubbleUpdate } from "../../bubble/client";

const mocks = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock("electron", () => ({
  app: { getPath: () => "/profile/bubble-agent", getAppPath: () => "/app.asar" }
}));
vi.mock("../../bubble/controlChannel", () => ({ connectBubbleControl: mocks.connect }));
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("Bubble update preparation", () => {
  it("waits for remote shutdown, not merely its acknowledgement", async () => {
    let remoteClosed!: () => void;
    const close = vi.fn();
    const request = vi.fn(async () => ({ ok: true }));
    mocks.connect.mockImplementation(async (_directory, _installation, _onState, onClose) => {
      remoteClosed = onClose;
      return { request, close };
    });
    let finished = false;
    const preparation = prepareBubbleUpdate("/profile/bubble-agent").then(() => {
      finished = true;
    });
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith("prepare-update"));
    expect(finished).toBe(false);
    expect(close).not.toHaveBeenCalled();
    remoteClosed();
    await preparation;
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("refuses installation when shutdown is not confirmed", async () => {
    vi.useFakeTimers();
    const close = vi.fn();
    mocks.connect.mockResolvedValue({ request: async () => ({ ok: true }), close });
    const preparation = prepareBubbleUpdate().catch((error: Error) => error);
    await vi.advanceTimersByTimeAsync(10000);
    expect(await preparation).toEqual(new Error("AGENT_STOP_TIMEOUT"));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("permits an absent agent but not an insecure endpoint", async () => {
    mocks.connect.mockRejectedValueOnce(Object.assign(new Error("missing"), { code: "ENOENT" }));
    await expect(prepareBubbleUpdate()).resolves.toBeUndefined();
    mocks.connect.mockRejectedValueOnce(new Error("INSECURE_PROFILE"));
    await expect(prepareBubbleUpdate()).rejects.toThrow("INSECURE_PROFILE");
  });
});
