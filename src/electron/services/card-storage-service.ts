import { BrowserWindow, dialog, ipcMain, shell } from "electron";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  lstatSync,
  statSync,
  copyFileSync,
  rmSync,
  readFileSync,
  writeFileSync,
  createWriteStream,
  WriteStream
} from "fs";
import { join, basename, extname, normalize, dirname, resolve, sep, isAbsolute } from "path";
import { readdir, copyFile, readFile, rename, mkdir, rm, mkdtemp, link } from "fs/promises";
import { tmpdir } from "os";
import { v4 as uuid } from "uuid";
import AdmZip from "adm-zip";
import { openLinkaZip, readLinkaZipEntry } from "@/common/utils/linkaZip";
import {
  CardType,
  ConfigFile,
  CURRENT_SET_VERSION,
  createPlaceholderCard,
  normalizeConfigFile,
  normalizePage
} from "@/common/interfaces/ConfigFile";
import { Directory } from "@/common/interfaces/Directory";
import { ICloudStorage } from "../../common/abstract";
import { appendZip } from "@/frontend/utils/addToZip";
import { tts } from "@/frontend/utils/TTSServer";
import { get } from "https";
import { createImageFromText } from "@/electron/utils/ImageFromText";
import type { TextImageMode, TextImageSize } from "@/common/textImageLayout";
import { HOME_DIR } from "../../common/constants";
import { renameSync } from "original-fs";
import axios from "axios";
import { resolveExtraResource } from "@/electron/utils/resolveExtraResource";
import { assertValidStorageName, NAME_TAKEN } from "@/common/utils/storageName";

const DEFAULT_SETS = resolveExtraResource("defaultSets");
const DEFAULT_SEED_ITEMS = ["Клавиатура.linka", "Крупная клавиатура", "цифры знаки.linka"];
// Lives next to the sets, so a deleted LINKa folder gets the default sets again.
const COPIED_DEFAULT_SETS_FILE = ".default-sets.json";
const DEFAULT_SETS_URL = "https://linka.su/dist/linka.looks/sasha.sets.zip";

const TEMP_PREFIX = "linka-set-";
// Fresh copies may belong to another running LINKa.
const STALE_TEMP_MS = 24 * 60 * 60 * 1000;

let win: BrowserWindow | null = null;

export class CardsStorage extends ICloudStorage {
  private readonly tempPaths = new Set<string>();

  constructor() {
    super();
    this.init();
    const methods: Array<keyof ICloudStorage> = ICloudStorage.getMethods();
    // binding dispatched events from the frontend-process
    // to the corresponding handlers in the backend-process
    // (backend-process has its own implementation of the same interface)
    // ((you're looking at it rn btw))
    for (const method of methods) {
      ipcMain.handle("storage:" + method, (_, ...args) => {
        win = BrowserWindow.fromWebContents(_.sender);

        return (this[method] as (...args: Array<string | ConfigFile>) => void)(...args);
      });
    }
  }

  init() {
    try {
      mkdirSync(HOME_DIR, { recursive: true });
    } catch (error) {
      dialog.showErrorBox(
        "Не удалось открыть папку LINKa",
        `Проверьте доступ к папке: ${HOME_DIR}`
      );
      throw error;
    }
    this.copyDefaultSets(DEFAULT_SETS, HOME_DIR);
    void this.removeStaleTemps();
  }

  async showItemInFolder(path: string) {
    const s = this.checkPath(path);
    console.log(s);

    shell.showItemInFolder(s);
  }

  async getFiles(path = ""): Promise<Directory> {
    const dir = this.checkPath(path);
    const files = (await readdir(dir)).map((f) => join(dir, f));

    return files
      .map((file) => {
        if (file.endsWith(" ")) {
          renameSync(file, file.trim());
        }
        try {
          if (lstatSync(file).isDirectory()) {
            return {
              directory: true,
              set: undefined,
              file
            };
          } else if (file.endsWith(".linka")) {
            return {
              directory: false,
              set: this.getConfigFile(file),
              file
            };
          }
        } catch {
          return null;
        }
        return null;
      })
      .filter((f) => f !== null) as Directory;
  }

  getConfigFile(path: string) {
    const raw = readLinkaZipEntry(this.checkPath(path), "config.json")?.toString("utf8") ?? "";
    try {
      return normalizeConfigFile(JSON.parse(raw) as ConfigFile);
    } catch (error) {
      console.log(raw);

      console.error(error);
    }
    return null;
  }

  private checkPath(path: string): string {
    const home = resolve(HOME_DIR);
    if (!path || path === "/" || path === "§") return home;

    const normalized = normalize(
      path.includes("§") ? path.replace(/§/g, "/").replace(/^[/\\]+/, "") : path
    );
    const resolved = isAbsolute(normalized) ? resolve(normalized) : resolve(HOME_DIR, normalized);

    if (this.tempPaths.has(resolved)) {
      return resolved;
    }

    if (resolved === home || resolved.startsWith(home + sep)) {
      return resolved;
    }

    throw new Error("Путь вне папки LINKa");
  }

  getImage(path: string, entry: string) {
    if (!path) return null;
    return this.getBuffer(path, entry);
  }

  private getBuffer(path: string, entry: string) {
    return readLinkaZipEntry(this.checkPath(path), entry);
  }

  getAudio(path: string, entry: string) {
    return this.getBuffer(path, entry);
  }

  getDefaultImage(path: string) {
    const config = this.getConfigFile(this.checkPath(path));
    if (!config) return null;
    const card = (config.pages ?? [])
      .flatMap((page) => page.cards ?? [])
      .find((c) => !!c.imagePath);
    if (!card) return null;
    const entry = card.imagePath;
    if (!entry) return null;
    return this.getImage(path, entry);
  }

  public mkdir(file: string): Promise<void> {
    const target = this.checkPath(file);
    assertValidStorageName(basename(target));
    return mkdir(target);
  }

  public rmdir(file: string): Promise<void> {
    return rm(this.checkPath(file), { force: true, recursive: true });
  }

  public moveToTrash(path: string): Promise<void> {
    return shell.trashItem(this.checkPath(path));
  }

  public async copyToTemp(path: string): Promise<string> {
    path = this.checkPath(path);
    const tmp = await this.getTmpFilename(path);
    await copyFile(path, tmp);
    return tmp;
  }

  private async getTmpFilename(path: string) {
    const dir = await mkdtemp(join(tmpdir(), TEMP_PREFIX));
    const tmp = join(dir, `${uuid()}${extname(path) || ".linka"}`);
    this.tempPaths.add(resolve(tmp));
    return tmp;
  }

  async removeTemp(path: string): Promise<void> {
    const temp = resolve(path);
    if (!this.tempPaths.delete(temp)) throw new Error("Это не временная копия набора");
    await rm(dirname(temp), { recursive: true, force: true });
  }

  /** Synchronous, because it runs while the app is quitting. */
  removeAllTemps(): void {
    for (const temp of this.tempPaths) {
      try {
        rmSync(dirname(temp), { recursive: true, force: true });
      } catch (error) {
        console.error(error);
      }
    }
    this.tempPaths.clear();
  }

  // Copies survive a crash or a power cut, so nothing else would ever remove them.
  private async removeStaleTemps(): Promise<void> {
    try {
      for (const name of await readdir(tmpdir())) {
        if (!name.startsWith(TEMP_PREFIX)) continue;
        const dir = join(tmpdir(), name);
        const { mtimeMs } = lstatSync(dir, { throwIfNoEntry: false }) ?? { mtimeMs: Infinity };
        if (Date.now() - mtimeMs < STALE_TEMP_MS) continue;
        await rm(dir, { recursive: true, force: true }).catch(console.error);
      }
    } catch (error) {
      console.error(error);
    }
  }

  public async selectImage(path: string) {
    return this.selectFile(path, "Изображение", ["png", "jpg", "jpeg", "gif"]);
  }

  selectAudio(path: string): Promise<string | null> {
    return this.selectFile(path, "Звук", ["mp3", "wav", "ogg"]);
  }

  private async selectFile(path: string, name: string, extensions: string[]) {
    if (!win) {
      return null;
    }
    const res = await dialog.showOpenDialog(win, {
      filters: [
        {
          name,
          extensions
        }
      ]
    });
    if (res.canceled) return null;
    path = this.checkPath(path);

    return this.addFile(path, res.filePaths[0]);
  }

  async createAudioFromText(path: string, text: string, voice: string): Promise<string | null> {
    const buff = await tts(text, voice);
    return this.addBuffer(path, buff, "mp3");
  }

  async createImageFromText(
    path: string,
    text: string,
    size?: TextImageSize,
    mode?: TextImageMode
  ): Promise<string | null> {
    const buffer = await createImageFromText(text, size, mode);

    return this.addBuffer(path, buffer, "png");
  }

  async downloadImageFromBank(path: string, id: string): Promise<string> {
    const buffer = await axios.get(`https://pictures.linka.su/picture/${id}/buffer`, {
      responseType: "arraybuffer"
    });
    return this.addBuffer(path, Buffer.from(buffer.data), "png");
  }

  async defaultToTemp(path: string): Promise<string> {
    const target = this.checkPath(path);
    assertValidStorageName(basename(target));
    // The first save would silently replace a set with the same name.
    if (existsSync(target)) throw new Error(NAME_TAKEN);
    const tmp = await this.getTmpFilename(path);
    const config: ConfigFile = {
      withoutSpace: false,
      directSet: false,
      quizAutoNext: true,
      quizReadQuestion: false,
      version: CURRENT_SET_VERSION,
      pages: [
        normalizePage({
          mode: "standard",
          columns: 3,
          rows: 3,
          cards: [createPlaceholderCard()]
        })
      ]
    };
    const json = JSON.stringify(config);
    await this.addBuffer(tmp, Buffer.from(json), "json", "config");
    const { default: delay } = await import("delay");
    await delay(300);

    return tmp;
  }

  async saveSet(
    path: string,
    location: string,
    config: ConfigFile,
    createOnly = false
  ): Promise<void> {
    path = this.checkPath(path);
    location = this.checkPath(location);
    assertValidStorageName(basename(location));
    const normalized = normalizeConfigFile(config);
    if (!normalized) throw new Error("Некорректная конфигурация набора");

    const zip = this.cleanFile(path, normalized);
    normalized.pages = (normalized.pages ?? []).map((page) => {
      const normalizedPage = normalizePage(page);
      normalizedPage.cards = normalizedPage.cards.filter(Boolean).map((card) => {
        if (card.cardType === CardType.NewCard) {
          return {
            id: uuid(),
            cardType: CardType.EmptyCard,
            matchLane: card.matchLane
          };
        }
        return card;
      });
      return normalizedPage;
    });

    const json = JSON.stringify(normalized);
    zip.addFile("config.json", Buffer.from(json));
    // Keep editor media intact; replace the saved archive only after the new ZIP is complete.
    const staged = join(dirname(location), `.${basename(location)}.${uuid()}.tmp`);
    try {
      await zip.writeZipPromise(staged);
      openLinkaZip(staged);
      if (createOnly) await this.createFile(staged, location);
      else await rename(staged, location);
    } finally {
      await rm(staged, { force: true });
    }
  }

  private async createFile(staged: string, location: string): Promise<void> {
    try {
      await link(staged, location);
    } catch {
      this.assertTargetFree(staged, location);
      // Some disks, such as exFAT, have no hard links.
      await rename(staged, location);
    }
  }

  async moveSet(file: string, location: string) {
    file = this.checkPath(file);
    location = this.checkPath(location);
    const target = join(location, basename(file));
    this.assertTargetFree(file, target);
    await rename(file, target);
    return target;
  }

  async duplicateItem(path: string): Promise<string> {
    const source = this.checkPath(path);
    const target = this.getDuplicatePath(source);
    if (lstatSync(source).isDirectory()) {
      this.copyFolderSync(source, target);
    } else {
      await copyFile(source, target);
    }
    return target;
  }

  async renameItem(path: string, newName: string): Promise<string> {
    assertValidStorageName(newName);
    const source = this.checkPath(path);
    const target = this.checkPath(join(dirname(source), newName));
    this.assertTargetFree(source, target);
    await rename(source, target);
    return target;
  }

  // rename() silently replaces an existing file, so check the target first.
  private assertTargetFree(source: string, target: string) {
    if (!existsSync(target)) return;
    const from = statSync(source, { bigint: true });
    const to = statSync(target, { bigint: true });
    // The same item under another letter case is not a conflict.
    if (from.dev === to.dev && from.ino === to.ino) return;
    throw new Error(NAME_TAKEN);
  }

  async mergeSets(basePath: string, otherPath: string, targetName?: string): Promise<string> {
    const base = this.checkPath(basePath);
    const other = this.checkPath(otherPath);
    const baseConfig = this.getConfigFile(base);
    const otherConfig = this.getConfigFile(other);
    if (!baseConfig || !otherConfig) {
      throw new Error("Не удалось прочитать наборы");
    }

    const tmp = await this.copyToTemp(base);
    try {
      const zipBase = openLinkaZip(tmp);
      const zipOther = openLinkaZip(other);
      const baseEntries = zipBase.getEntries();
      baseEntries.forEach((entry) => entry.getData());
      const existingEntries = new Set(baseEntries.map((e) => e.entryName));
      const entryMap = new Map<string, string>();

      const copyEntry = (name?: string) => {
        if (!name) return name;
        if (entryMap.has(name)) return entryMap.get(name);
        const entry = zipOther.getEntry(name);
        if (!entry) return name;
        let newName = name;
        if (existingEntries.has(newName)) {
          const ext = extname(name);
          newName = uuid() + ext;
        }
        existingEntries.add(newName);
        zipBase.addFile(newName, entry.getData());
        entryMap.set(name, newName);
        return newName;
      };

      const otherPages = (otherConfig.pages ?? []).map((page) => {
        const copy = JSON.parse(JSON.stringify(page));
        copy.id = uuid();
        copy.cards = (copy.cards ?? []).filter(Boolean).map((card: Record<string, unknown>) => {
          const next = JSON.parse(JSON.stringify(card));
          next.id = uuid();
          if (next.imagePath) next.imagePath = copyEntry(next.imagePath);
          if (next.audioPath) next.audioPath = copyEntry(next.audioPath);
          return next;
        });
        return normalizePage(copy);
      });

      const mergedTmp = `${tmp}.merged`;
      zipBase.writeZip(mergedTmp);
      openLinkaZip(mergedTmp);
      await rename(mergedTmp, tmp);

      const mergedConfig: ConfigFile = {
        ...baseConfig,
        pages: [...(baseConfig.pages ?? []), ...otherPages]
      };

      const target = this.getMergeTargetPath(base, other, targetName);
      await this.saveSet(tmp, target, mergedConfig);
      return target;
    } finally {
      await this.removeTemp(tmp).catch(console.error);
    }
  }

  private cleanFile(path: string, config: ConfigFile) {
    const paths = [];
    for (const page of config.pages ?? []) {
      for (const card of page.cards.filter(Boolean)) {
        if (card.cardType === CardType.AudioCard) {
          paths.push(card.audioPath);
          paths.push(card.imagePath);
        }
      }
    }
    const source = openLinkaZip(path);
    const zip = new AdmZip();
    for (const entry of source.getEntries()) {
      if (paths.includes(entry.entryName)) zip.addFile(entry.entryName, entry.getData());
    }

    return zip;
  }

  private async addFile(path: string, file: string) {
    const buff = await readFile(file);
    path = this.checkPath(path);
    const ext = extname(file);

    return this.addBuffer(path, buff, ext);
  }

  async addBuffer(path: string, buff: Buffer, ext: string, name?: string) {
    if (!name) name = uuid();
    // const zip = new AdmZip(path)
    // zip.addFile(name+'.'+ext, buff);
    // await zip.writeZipPromise()
    const file = name + "." + ext;
    await appendZip(path, file, buff);
    return file;
  }

  async getSuggestedCopyName(path: string): Promise<string> {
    const source = this.checkPath(path);
    assertValidStorageName(basename(source));
    const ext = extname(source);
    if (ext.toLowerCase() !== ".linka") throw new Error("Можно копировать только .linka файл");
    const home = realpathSync(HOME_DIR);
    const dir = realpathSync(dirname(source));
    if (dir !== home && !dir.startsWith(home + sep)) throw new Error("Путь вне папки LINKa");
    return basename(this.getDuplicatePath(source, ext));
  }

  private getDuplicatePath(
    source: string,
    ext = lstatSync(source).isDirectory() ? "" : extname(source)
  ): string {
    const base = basename(source, ext);
    const dir = dirname(source);
    const suffix = " копия";
    const occupied = new Set(readdirSync(dir).map((name) => name.toLowerCase()));
    let candidate = join(dir, `${base}${suffix}${ext}`);
    let index = 2;
    while (existsSync(candidate) || occupied.has(basename(candidate).toLowerCase())) {
      candidate = join(dir, `${base}${suffix} ${index}${ext}`);
      index++;
    }
    return candidate;
  }

  private getMergeTargetPath(basePath: string, otherPath: string, targetName?: string): string {
    const ext = extname(basePath) || ".linka";
    const baseName = basename(basePath, ext);
    const otherName = basename(otherPath, ext);
    const dir = dirname(basePath);
    const mergedName =
      targetName && targetName.trim().length > 0 ? targetName.trim() : `${baseName} + ${otherName}`;
    const safeName = basename(mergedName);
    assertValidStorageName(safeName);
    const nameBase = safeName.toLowerCase().endsWith(ext)
      ? safeName.slice(0, -ext.length)
      : safeName;
    let candidate = join(dir, nameBase + ext);
    let index = 2;
    while (existsSync(candidate)) {
      candidate = join(dir, `${nameBase} ${index}${ext}`);
      index++;
    }
    return candidate;
  }

  async downloadAndUnpack(url: string): Promise<void> {
    if (url !== DEFAULT_SETS_URL) {
      throw new Error("Недопустимый адрес загрузки наборов");
    }
    const file = await this.getTmpFilename(basename(url));
    try {
      const stream = createWriteStream(file);
      await this.downloadToStream(url, stream);
      await this.unpack(file, HOME_DIR);
    } finally {
      await this.removeTemp(file).catch(console.error);
    }
  }

  private unpack(file: string, target: string) {
    return new Promise<void>((done, reject) => {
      const zip = openLinkaZip(file);
      for (const entry of zip.getEntries()) {
        let current = resolve(target);
        for (const part of entry.entryName.split("/")) {
          if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) {
            throw new Error("Путь распаковки содержит ссылку");
          }
          current = join(current, part);
        }
        if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) {
          throw new Error("Путь распаковки содержит ссылку");
        }
      }
      zip.extractAllToAsync(target, true, false, (error) => {
        if (error) {
          reject(error);
          return;
        }
        done();
      });
    });
  }

  private downloadToStream(url: string, stream: WriteStream) {
    return new Promise((resolve, reject) => {
      const request = get(url, (response) => {
        if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
          reject(new Error(`Ошибка загрузки: ${response.statusCode}`));
          response.resume();
          return;
        }
        const len = parseInt(response.headers["content-length"] ?? "0", 10);
        let cur = 0;

        response.on("data", (chunk) => {
          cur += chunk.length;
          if (len > 0 && win) {
            win.webContents.send("download_progress", ((100.0 * cur) / len).toFixed(2));
          }
        });

        stream.on("finish", () => {
          resolve(void 0);
        });
        stream.on("error", reject);
        response.on("error", reject);
        response.pipe(stream);
      });
      request.on("error", reject);
    });
  }

  private copyFolderSync(srcPath: string, destPath: string) {
    mkdirSync(destPath, { recursive: true });
    readdirSync(srcPath).forEach((file: string) => {
      const srcFilePath = join(srcPath, file);
      const destFilePath = join(destPath, file);

      if (lstatSync(srcFilePath).isDirectory()) {
        this.copyFolderSync(srcFilePath, destFilePath);
      } else {
        if (existsSync(destFilePath)) {
          return;
        }
        copyFileSync(srcFilePath, destFilePath);
      }
    });
  }

  private copyDefaultSets(srcPath: string, destPath: string) {
    mkdirSync(destPath, { recursive: true });
    const record = join(destPath, COPIED_DEFAULT_SETS_FILE);
    const copied = this.readCopiedDefaultSets(record);
    const known = copied.size;
    DEFAULT_SEED_ITEMS.forEach((file: string) => {
      if (copied.has(file)) return;
      const srcFilePath = join(srcPath, file);
      const destFilePath = join(destPath, file);
      if (!existsSync(srcFilePath)) return;
      if (existsSync(destFilePath)) {
        copied.add(file);
        return;
      }
      // A missing default set must not keep the user from their own sets.
      try {
        if (lstatSync(srcFilePath).isDirectory()) this.copyFolderSync(srcFilePath, destFilePath);
        else copyFileSync(srcFilePath, destFilePath);
        copied.add(file);
      } catch (error) {
        console.error(`Default set "${file}" was not copied`, error);
        this.removePartialCopy(destFilePath);
      }
    });
    if (copied.size === known) return;
    try {
      writeFileSync(record, JSON.stringify([...copied]));
    } catch (error) {
      console.error(error);
    }
  }

  private readCopiedDefaultSets(record: string): Set<string> {
    if (!existsSync(record)) return new Set();
    try {
      const names: unknown = JSON.parse(readFileSync(record, "utf8"));
      if (Array.isArray(names)) return new Set(names);
    } catch (error) {
      console.error(error);
    }
    return new Set();
  }

  // A leftover would look like a finished copy and never be replaced.
  private removePartialCopy(path: string) {
    try {
      rmSync(path, { recursive: true, force: true });
    } catch (error) {
      console.error(error);
    }
  }

  async getArgv(): Promise<string[]> {
    return process.argv;
  }

  async importExternalSet(path: string): Promise<string> {
    const source = resolve(path);
    if (extname(source).toLowerCase() !== ".linka") {
      throw new Error("Можно импортировать только .linka файл");
    }
    assertValidStorageName(basename(source));
    openLinkaZip(source);
    const home = resolve(HOME_DIR);
    if (source === home || source.startsWith(home + sep)) {
      return source;
    }
    const existing = await this.findSameSet(await readFile(source), home);
    if (existing) return existing;
    const initialTarget = join(HOME_DIR, basename(source));
    const target = existsSync(initialTarget) ? this.getDuplicatePath(initialTarget) : initialTarget;
    await copyFile(source, target);
    return target;
  }

  private async findSameSet(content: Buffer, dir: string): Promise<string | undefined> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      try {
        if (entry.isDirectory()) {
          const nested = await this.findSameSet(content, path);
          if (nested) return nested;
        } else if (
          entry.isFile() &&
          extname(path).toLowerCase() === ".linka" &&
          statSync(path).size === content.length &&
          content.equals(await readFile(path))
        ) {
          return path;
        }
      } catch (error) {
        // One unreadable item must not block opening a set.
        console.error(error);
      }
    }
    return undefined;
  }
}
