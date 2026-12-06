// "Избранное" of computer control: programs, sites, folders and files, each in its own section.
// On top the person's favourites (any shortcut can be added), below the ones used most often.
// Everything stays on this computer: one JSON file in the lab profile.
import { app, shell } from "electron";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";

export type FavoriteSection = "programs" | "sites" | "folders" | "files";
export const FAVORITE_SECTIONS: FavoriteSection[] = ["programs", "sites", "folders", "files"];

export type FavoriteItem = {
  section: FavoriteSection;
  name: string;
  /** Path of a program shortcut, folder or file; or a site address. */
  target: string;
};

export type FavoriteView = FavoriteItem & { id: string; icon: string | null };

type Usage = { count: number; last: number };
type FavoritesFile = {
  schema: 1;
  favorites: FavoriteItem[];
  usage: Record<string, Usage>;
  /** Items opened from the menu, so "frequent" can show them after a restart. */
  opened: Record<string, FavoriteItem>;
};

const HALF_LIFE_MS = 14 * 24 * 3600 * 1000;
const MAX_FREQUENT = 8;

export const PRESET_SITES: FavoriteItem[] = [
  ["ВКонтакте", "https://vk.com"],
  ["Telegram", "https://web.telegram.org"],
  ["WhatsApp", "https://web.whatsapp.com"],
  ["YouTube", "https://www.youtube.com"],
  ["Яндекс", "https://ya.ru"],
  ["Почта Mail.ru", "https://e.mail.ru"],
  ["Gmail", "https://mail.google.com"],
  ["Госуслуги", "https://www.gosuslugi.ru"],
  ["Википедия", "https://ru.wikipedia.org"],
  ["Одноклассники", "https://ok.ru"]
].map(([name, target]) => ({ section: "sites" as const, name, target }));

export const itemId = (item: FavoriteItem) => `${item.section}:${item.target.toLowerCase()}`;

export class FavoritesStore {
  private data: FavoritesFile = { schema: 1, favorites: [], usage: {}, opened: {} };
  private readonly icons = new Map<string, string | null>();

  constructor(private readonly file: string) {}

  async load(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.file, "utf8"));
      if (parsed?.schema === 1 && Array.isArray(parsed.favorites) && parsed.usage) {
        this.data = {
          schema: 1,
          favorites: parsed.favorites.filter(isItem),
          usage: Object.fromEntries(
            Object.entries(parsed.usage as Record<string, Usage>).filter(
              ([, u]) => Number.isFinite(u?.count) && Number.isFinite(u?.last)
            )
          ),
          opened: Object.fromEntries(
            Object.entries((parsed.opened ?? {}) as Record<string, unknown>).filter(([, item]) =>
              isItem(item)
            ) as [string, FavoriteItem][]
          )
        };
      }
    } catch {
      /* first launch or a damaged file: start empty */
    }
  }

  async view(
    section: FavoriteSection
  ): Promise<{ favorites: FavoriteView[]; frequent: FavoriteView[] }> {
    const favorites = this.data.favorites.filter((item) => item.section === section);
    const pinned = new Set(favorites.map(itemId));
    const now = Date.now();
    const frequent = Object.entries(this.data.usage)
      .filter(([id]) => id.startsWith(`${section}:`) && !pinned.has(id))
      .map(([id, usage]) => ({
        id,
        score: usage.count * Math.pow(2, -(now - usage.last) / HALF_LIFE_MS)
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, MAX_FREQUENT)
      .map(({ id }) => this.known(id))
      .filter((item): item is FavoriteItem => !!item);
    return {
      favorites: await Promise.all(favorites.map((item) => this.withIcon(item))),
      frequent: await Promise.all(frequent.map((item) => this.withIcon(item)))
    };
  }

  /** Things that can be added to a section. */
  async choices(section: FavoriteSection): Promise<FavoriteView[]> {
    let items: FavoriteItem[];
    if (section === "programs") items = await startMenuPrograms();
    else if (section === "sites") items = PRESET_SITES;
    else if (section === "folders")
      items = [...standardFolders(), ...(await recentItems("folders"))];
    else items = await recentItems("files");
    const pinned = new Set(this.data.favorites.map(itemId));
    const unique = new Map<string, FavoriteItem>();
    for (const item of items) if (!pinned.has(itemId(item))) unique.set(itemId(item), item);
    return Promise.all([...unique.values()].map((item) => this.withIcon(item)));
  }

  async add(item: FavoriteItem): Promise<void> {
    if (!isItem(item) || this.data.favorites.some((f) => itemId(f) === itemId(item))) return;
    this.data.favorites.push({ section: item.section, name: item.name, target: item.target });
    await this.save();
  }

  async remove(id: string): Promise<void> {
    this.data.favorites = this.data.favorites.filter((item) => itemId(item) !== id);
    await this.save();
  }

  async open(item: FavoriteItem): Promise<boolean> {
    if (!isItem(item)) return false;
    let ok = false;
    if (item.section === "sites") {
      if (/^https?:\/\//i.test(item.target)) {
        await shell.openExternal(item.target);
        ok = true;
      }
    } else if (existsSync(item.target)) ok = (await shell.openPath(item.target)) === "";
    if (ok) {
      const id = itemId(item);
      const usage = this.data.usage[id] ?? { count: 0, last: 0 };
      this.data.usage[id] = { count: usage.count + 1, last: Date.now() };
      this.data.opened[id] = { section: item.section, name: item.name, target: item.target };
      await this.save();
    }
    return ok;
  }

  /** Items once opened are remembered by id so "frequent" can show them. */
  private known(id: string): FavoriteItem | null {
    const favorite = this.data.favorites.find((item) => itemId(item) === id);
    if (favorite) return favorite;
    return this.data.opened[id] ?? null;
  }

  private async withIcon(item: FavoriteItem): Promise<FavoriteView> {
    const id = itemId(item);
    if (item.section === "sites") return { ...item, id, icon: null };
    if (!this.icons.has(item.target)) {
      try {
        const icon = await app.getFileIcon(item.target, { size: "large" });
        this.icons.set(item.target, icon.isEmpty() ? null : icon.toDataURL());
      } catch {
        this.icons.set(item.target, null);
      }
    }
    return { ...item, id, icon: this.icons.get(item.target) ?? null };
  }

  private async save(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(this.data), { mode: 0o600 });
    await rename(temporary, this.file);
  }
}

function isItem(value: unknown): value is FavoriteItem {
  const item = value as FavoriteItem;
  return (
    !!item &&
    FAVORITE_SECTIONS.includes(item.section) &&
    typeof item.name === "string" &&
    item.name.length > 0 &&
    item.name.length < 200 &&
    typeof item.target === "string" &&
    item.target.length > 0 &&
    item.target.length < 2048
  );
}

const SKIP = /uninstall|удал|help|справк|readme|license|лиценз|website|веб-сайт|documentation/i;

async function listShortcuts(folder: string, depth = 0): Promise<string[]> {
  if (depth > 3 || !existsSync(folder)) return [];
  const found: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...(await listShortcuts(path, depth + 1)));
    else if (/\.(lnk|url)$/i.test(entry.name)) found.push(path);
  }
  return found;
}

async function startMenuPrograms(): Promise<FavoriteItem[]> {
  const roots = [
    join(
      process.env.ProgramData ?? "C:\\ProgramData",
      "Microsoft",
      "Windows",
      "Start Menu",
      "Programs"
    ),
    join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs"),
    app.getPath("desktop")
  ];
  const items = new Map<string, FavoriteItem>();
  for (const root of roots)
    for (const path of await listShortcuts(root)) {
      const name = basename(path, extname(path));
      if (SKIP.test(name) || items.has(name.toLowerCase())) continue;
      items.set(name.toLowerCase(), { section: "programs", name, target: path });
    }
  return [...items.values()].sort((a, b) => a.name.localeCompare(b.name, "ru"));
}

function standardFolders(): FavoriteItem[] {
  const names: [Parameters<typeof app.getPath>[0], string][] = [
    ["desktop", "Рабочий стол"],
    ["documents", "Документы"],
    ["downloads", "Загрузки"],
    ["pictures", "Изображения"],
    ["music", "Музыка"],
    ["videos", "Видео"]
  ];
  return names.map(([key, name]) => ({
    section: "folders" as const,
    name,
    target: app.getPath(key)
  }));
}

/** Windows' own "recent items": the folders and files the person opened lately. */
async function recentItems(section: "folders" | "files"): Promise<FavoriteItem[]> {
  const recent = join(app.getPath("appData"), "Microsoft", "Windows", "Recent");
  const entries = await readdir(recent).catch(() => [] as string[]);
  const withTime = await Promise.all(
    entries
      .filter((name) => name.toLowerCase().endsWith(".lnk"))
      .map(async (name) => {
        const path = join(recent, name);
        return { path, time: (await stat(path).catch(() => null))?.mtimeMs ?? 0 };
      })
  );
  const items: FavoriteItem[] = [];
  for (const { path } of withTime.sort((a, b) => b.time - a.time).slice(0, 80)) {
    let target: string;
    try {
      target = shell.readShortcutLink(path).target;
    } catch {
      continue;
    }
    const info = target ? await stat(target).catch(() => null) : null;
    if (!info || info.isDirectory() !== (section === "folders")) continue;
    items.push({ section, name: basename(target) || target, target });
    if (items.length >= 40) break;
  }
  return items;
}
