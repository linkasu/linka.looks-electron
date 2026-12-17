import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FavoritesStore, itemId } from "../src/control/favorites";

// vi.mock is hoisted above the imports, so everything its factory uses must be hoisted too.
const opened = vi.hoisted(() => [] as string[]);
vi.mock("electron", async () => {
  const { tmpdir: temp } = await import("node:os");
  const { join: joinPath } = await import("node:path");
  return {
    app: {
      getFileIcon: async () => ({ isEmpty: () => true, toDataURL: () => "" }),
      getPath: (name: string) => joinPath(temp(), "fav-paths", name)
    },
    shell: {
      openPath: async (path: string) => {
        opened.push(path);
        return "";
      },
      openExternal: async (url: string) => {
        opened.push(url);
      },
      readShortcutLink: () => ({ target: "" })
    }
  };
});

describe("Favorites", () => {
  const folders: string[] = [];
  afterEach(async () => {
    opened.length = 0;
    await Promise.all(folders.splice(0).map((f) => rm(f, { recursive: true, force: true })));
  });
  async function setup() {
    const folder = await mkdtemp(join(tmpdir(), "favorites-"));
    folders.push(folder);
    return { folder, file: join(folder, "favorites.json") };
  }

  it("keeps sections apart and survives a restart", async () => {
    const { folder, file } = await setup();
    const store = new FavoritesStore(file);
    await store.load();
    await store.add({ section: "sites", name: "VK", target: "https://vk.com" });
    await store.add({ section: "folders", name: "Тест", target: folder });
    await store.add({ section: "sites", name: "VK", target: "https://vk.com" }); // no duplicates
    const again = new FavoritesStore(file);
    await again.load();
    expect((await again.view("sites")).favorites.map((i) => i.name)).toEqual(["VK"]);
    expect((await again.view("folders")).favorites.map((i) => i.name)).toEqual(["Тест"]);
    expect((await again.view("programs")).favorites).toEqual([]);
  });

  it("shows what was opened often below the favourites, and nothing that is pinned", async () => {
    const { folder, file } = await setup();
    const store = new FavoritesStore(file);
    await store.load();
    const site = { section: "sites" as const, name: "YouTube", target: "https://www.youtube.com" };
    const docs = { section: "folders" as const, name: "Папка", target: folder };
    expect(await store.open(site)).toBe(true);
    expect(await store.open(site)).toBe(true);
    expect(await store.open(docs)).toBe(true);
    expect(opened).toEqual([site.target, site.target, folder]);
    expect((await store.view("sites")).frequent.map((i) => i.name)).toEqual(["YouTube"]);
    await store.add(site);
    expect((await store.view("sites")).frequent).toEqual([]);
    await store.remove(itemId(site));
    const restarted = new FavoritesStore(file);
    await restarted.load();
    expect((await restarted.view("sites")).frequent.map((i) => i.name)).toEqual(["YouTube"]);
  });

  it("refuses odd items and missing paths, and starts empty on a damaged file", async () => {
    const { file } = await setup();
    await writeFile(file, "{broken");
    const store = new FavoritesStore(file);
    await store.load();
    expect(await store.open({ section: "sites", name: "x", target: "javascript:alert(1)" })).toBe(
      false
    );
    expect(await store.open({ section: "files", name: "x", target: "Z:\\nope\\missing.txt" })).toBe(
      false
    );
    await store.add({ section: "games" as never, name: "x", target: "y" });
    expect((await store.view("sites")).favorites).toEqual([]);
    const sites = await store.choices("sites");
    expect(sites.length).toBeGreaterThan(5);
  });
});
