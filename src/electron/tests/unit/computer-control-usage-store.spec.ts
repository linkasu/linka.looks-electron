import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { UsageStore } from "../../computerControl/usageStore";
import { appKey, targetKey } from "../../../common/computerControl/target";

describe("Computer control usage store", () => {
  const folders: string[] = [];
  afterEach(async () => {
    await Promise.all(
      folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true }))
    );
  });
  async function file() {
    const folder = await mkdtemp(join(tmpdir(), "usage-store-"));
    folders.push(folder);
    return join(folder, "computer-control", "usage.json");
  }

  it("keeps habits between launches without writing element names to disk", async () => {
    const path = await file();
    const store = new UsageStore(path);
    const { model, hash } = await store.load();
    const send = targetKey(
      { processName: "Telegram.exe", kind: "button", name: "Отправить" },
      hash
    );
    const app = appKey("Telegram.exe", hash);
    for (let i = 0; i < 5; i++) model.observe(send, app, 1000 * i);
    await store.save(model, 5000);

    const text = await readFile(path, "utf8");
    expect(text).not.toContain("Отправить");
    expect(text).not.toContain("Telegram");

    const again = await new UsageStore(path).load();
    const sameKey = targetKey(
      { processName: "Telegram.exe", kind: "button", name: "Отправить" },
      again.hash
    );
    expect(sameKey).toBe(send);
    const p = again.model.predict([sameKey, "other"], app, 6000);
    expect(p[0]).toBeGreaterThan(p[1]);
  });

  it("starts empty on a corrupt file and forgets everything on clear", async () => {
    const path = await file();
    const store = new UsageStore(path);
    const first = await store.load();
    await store.save(first.model);
    await writeFile(path, "{broken");
    const corrupt = await new UsageStore(path).load();
    expect(corrupt.model.predict(["a", "b"], null, 0)).toEqual([0.5, 0.5]);

    const keyBefore = first.hash("x");
    await store.clear();
    await expect(store.save(first.model)).rejects.toThrow("USAGE_NOT_LOADED");
    const fresh = await store.load();
    expect(fresh.hash("x")).not.toBe(keyBefore);
  });
});
