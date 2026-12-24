import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertPrivateBubbleDirectory,
  connectBubbleControl,
  serveBubbleControl
} from "../../bubble/controlChannel";
import { BubbleController } from "../../bubble/controller";
import { DEFAULT_BUBBLE_PREFERENCES } from "../../../common/bubble/contract";

describe.skipIf(process.platform === "win32")("Bubble private Unix transport", () => {
  const cleanup: (() => Promise<unknown> | void)[] = [];
  afterEach(async () => {
    for (const close of cleanup.reverse()) await close();
    cleanup.length = 0;
  });

  async function profile() {
    const root = await mkdtemp(join(tmpdir(), "bubble-posix-"));
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    return root;
  }

  async function serve(directory: string) {
    const controller = new BubbleController(
      { load: async () => ({ ...DEFAULT_BUBBLE_PREFERENCES }), save: async () => {} },
      () => {}
    );
    await controller.initialize();
    cleanup.push(await serveBubbleControl(directory, "installation", controller, async () => {}));
    return JSON.parse(await readFile(join(directory, "endpoint.json"), "utf8"));
  }

  it("uses a short private socket for long macOS application-support paths", async () => {
    const directory = join(await profile(), "Library", "Application Support", "a".repeat(90));
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const endpoint = await serve(directory);
    expect(Buffer.byteLength(endpoint.pipe)).toBeLessThan(104);
    expect((await stat(endpoint.pipe)).mode & 0o077).toBe(0);
    const client = await connectBubbleControl(
      directory,
      "installation",
      () => {},
      () => {}
    );
    cleanup.push(() => client.close());
    expect((await client.request("watch")).ok).toBe(true);
  });

  it("refuses readable profiles and symlink profiles without changing their permissions", async () => {
    const directory = await profile();
    await chmod(directory, 0o755);
    await expect(assertPrivateBubbleDirectory(directory)).rejects.toThrow("INSECURE_PROFILE");
    expect((await stat(directory)).mode & 0o777).toBe(0o755);
    const parent = await profile();
    const link = join(parent, "linked");
    await chmod(directory, 0o700);
    await symlink(directory, link);
    await expect(assertPrivateBubbleDirectory(link)).rejects.toThrow("INSECURE_PROFILE");
  });

  it("refuses exposed or linked endpoint files before connecting", async () => {
    const directory = await profile();
    const endpoint = await serve(directory);
    const file = join(directory, "endpoint.json");
    await chmod(file, 0o644);
    await expect(
      connectBubbleControl(
        directory,
        "installation",
        () => {},
        () => {}
      )
    ).rejects.toThrow("INVALID_ENDPOINT");
    await rm(file);
    const elsewhere = join(directory, "elsewhere.json");
    await writeFile(elsewhere, JSON.stringify(endpoint), { mode: 0o600 });
    await symlink(elsewhere, file);
    await expect(
      connectBubbleControl(
        directory,
        "installation",
        () => {},
        () => {}
      )
    ).rejects.toThrow("INVALID_ENDPOINT");
  });

  it("does not replace a live server or overwrite its endpoint", async () => {
    const directory = await profile();
    const endpoint = await serve(directory);
    await expect(serve(directory)).rejects.toThrow();
    expect(JSON.parse(await readFile(join(directory, "endpoint.json"), "utf8"))).toEqual(endpoint);
    const client = await connectBubbleControl(
      directory,
      "installation",
      () => {},
      () => {}
    );
    cleanup.push(() => client.close());
    expect((await client.request("watch")).ok).toBe(true);
  });
});
