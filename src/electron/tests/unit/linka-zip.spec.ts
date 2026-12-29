import { afterEach, describe, expect, it } from "vitest";
import AdmZip from "adm-zip";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertZipPath, openLinkaZip, readLinkaZipEntry } from "@/common/utils/linkaZip";
import { appendZip } from "@/frontend/utils/addToZip";

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

function fixture(data = Buffer.from("hello")) {
  const root = mkdtempSync(join(tmpdir(), "linka-zip-test-"));
  roots.push(root);
  const file = join(root, "test.linka");
  const zip = new AdmZip();
  zip.addFile("asset.txt", data);
  zip.writeZip(file);
  return file;
}

function changeSize(file: string, size: number) {
  const data = readFileSync(file);
  const central = data.indexOf(Buffer.from("PK\x01\x02", "binary"));
  data.writeUInt32LE(size, central + 24);
  data.writeUInt32LE(size, 22);
  writeFileSync(file, data);
}

describe("bounded .linka ZIP reading", () => {
  it("checks the requested entry CRC and returns null only for a missing entry", () => {
    const file = fixture();
    expect(readLinkaZipEntry(file, "asset.txt")?.toString()).toBe("hello");
    expect(readLinkaZipEntry(file, "absent.txt")).toBeNull();
    const data = readFileSync(file);
    const central = data.indexOf(Buffer.from("PK\x01\x02", "binary"));
    data.writeUInt32LE(0, central + 16);
    data.writeUInt32LE(0, data.readUInt32LE(central + 42) + 14);
    writeFileSync(file, data);
    expect(() => readLinkaZipEntry(file, "asset.txt")).toThrow();
  });

  it("reads old assets, edits atomically and exports a readable archive", async () => {
    const file = fixture();
    expect(openLinkaZip(file).readAsText("asset.txt")).toBe("hello");
    await appendZip(file, "config.json", Buffer.from('{"version":"2.0"}'));
    const zip = openLinkaZip(file);
    expect(zip.readAsText("asset.txt")).toBe("hello");
    expect(JSON.parse(zip.readAsText("config.json"))).toEqual({ version: "2.0" });
  });

  it("preserves nested Cyrillic assets while replacing config and removes temporary output", async () => {
    const file = fixture();
    const zip = new AdmZip(file);
    const asset = Buffer.from([0, 1, 128, 255]);
    zip.addFile("изображения/карточка.png", asset);
    zip.addFile("config.json", Buffer.from('{"version":"old"}'));
    zip.writeZip(file);
    await appendZip(file, "config.json", Buffer.from('{"version":"new"}'));
    const saved = openLinkaZip(file);
    expect(saved.readFile("изображения/карточка.png")).toEqual(asset);
    expect(saved.readAsText("asset.txt")).toBe("hello");
    expect(JSON.parse(saved.readAsText("config.json"))).toEqual({ version: "new" });
    expect(readdirSync(roots.at(-1)!)).toEqual(["test.linka"]);
  });

  it("adds a file without repacking the ones already there", async () => {
    const file = fixture();
    const zip = new AdmZip();
    const photo = Buffer.alloc(4096, 65);
    zip.addFile("stored.png", photo);
    zip.getEntry("stored.png")!.header.method = 0;
    zip.addFile("packed.png", photo);
    zip.addFile("empty.txt", Buffer.alloc(0));
    zip.writeZip(file);
    const packed = new AdmZip(file).getEntry("packed.png")!.getCompressedData();

    await appendZip(file, "new.png", Buffer.from("new"));
    await appendZip(file, "new.png", Buffer.from("newer"));

    const saved = openLinkaZip(file);
    expect(saved.getEntries().map((entry) => entry.entryName)).toHaveLength(4);
    expect(saved.getEntry("stored.png")!.header.method).toBe(0);
    expect(saved.readFile("stored.png")).toEqual(photo);
    expect(saved.getEntry("packed.png")!.getCompressedData()).toEqual(packed);
    expect(saved.readFile("empty.txt")).toHaveLength(0);
    expect(saved.readAsText("new.png")).toBe("newer");
  });

  it("creates an archive that does not exist yet", async () => {
    const file = join(fixture(), "..", "new.linka");
    await appendZip(file, "config.json", Buffer.from("{}"));
    expect(openLinkaZip(file).readAsText("config.json")).toBe("{}");
  });

  it.each([0, 1, 1024, 501 * 1024 * 1024])("rejects a false DEFLATE size %s", async (size) => {
    const file = fixture(Buffer.alloc(4096, 65));
    changeSize(file, size);
    const before = readFileSync(file);
    expect(() => openLinkaZip(file)).toThrow();
    expect(() => readLinkaZipEntry(file, "asset.txt")).toThrow();
    await expect(appendZip(file, "config.json", Buffer.from("{}"))).rejects.toThrow();
    expect(readFileSync(file)).toEqual(before);
  });

  it("rejects a false STORED size", () => {
    const file = fixture();
    const zip = new AdmZip();
    zip.addFile("asset.txt", Buffer.from("hello"));
    zip.getEntry("asset.txt")!.header.method = 0;
    zip.writeZip(file);
    changeSize(file, 0);
    expect(() => openLinkaZip(file)).toThrow();
    expect(() => readLinkaZipEntry(file, "asset.txt")).toThrow();
  });

  it("accepts empty files without disabling the output limit", () => {
    const file = fixture(Buffer.alloc(0));
    expect(openLinkaZip(file).readFile("asset.txt")?.length).toBe(0);
    expect(readLinkaZipEntry(file, "asset.txt")?.length).toBe(0);
  });

  it("rejects malformed and truncated archives", () => {
    const file = fixture();
    writeFileSync(file, readFileSync(file).subarray(0, 35));
    expect(() => openLinkaZip(file)).toThrow();
    expect(() => readLinkaZipEntry(file, "asset.txt")).toThrow();
  });

  it("rejects excessive entry counts before loading entries", () => {
    const file = fixture();
    const data = readFileSync(file);
    const end = data.lastIndexOf(Buffer.from("PK\x05\x06", "binary"));
    data.writeUInt16LE(2001, end + 8);
    data.writeUInt16LE(2001, end + 10);
    writeFileSync(file, data);
    expect(() => openLinkaZip(file)).toThrow("слишком много файлов");
    expect(() => readLinkaZipEntry(file, "asset.txt")).toThrow("слишком много файлов");
  });

  it("limits the aggregate declared output before inflating any entry", () => {
    const file = fixture();
    const zip = new AdmZip();
    zip.addFile("a", Buffer.from("a"));
    zip.addFile("b", Buffer.from("b"));
    zip.writeZip(file);
    const data = readFileSync(file);
    const signature = Buffer.from("PK\x01\x02", "binary");
    for (
      let offset = data.indexOf(signature);
      offset >= 0;
      offset = data.indexOf(signature, offset + 1)
    ) {
      data.writeUInt32LE(300 * 1024 * 1024, offset + 24);
    }
    writeFileSync(file, data);
    expect(() => openLinkaZip(file)).toThrow("слишком большой");
    expect(() => readLinkaZipEntry(file, "a")).toThrow("слишком большой");
  });

  it("rejects links, including non-symlink special files", () => {
    const file = fixture();
    const data = readFileSync(file);
    const central = data.indexOf(Buffer.from("PK\x01\x02", "binary"));
    for (const mode of [0xa000, 0x1000, 0x6000]) {
      data.writeUInt32LE((mode << 16) >>> 0, central + 38);
      writeFileSync(file, data);
      expect(() => openLinkaZip(file)).toThrow("ссылку или специальный файл");
      expect(() => readLinkaZipEntry(file, "asset.txt")).toThrow("ссылку или специальный файл");
    }
  });

  it("rejects duplicate names and cross-platform aliases", () => {
    const file = fixture();
    const zip = new AdmZip();
    zip.addFile("asset.txt", Buffer.from("one"));
    zip.addFile("ASSET.txt", Buffer.from("two"));
    zip.writeZip(file);
    expect(() => openLinkaZip(file)).toThrow("повторяющиеся пути");
    expect(() => readLinkaZipEntry(file, "asset.txt")).toThrow("повторяющиеся пути");
    const data = readFileSync(file);
    const alias = Buffer.from("ASSET.txt");
    for (let offset = data.indexOf(alias); offset >= 0; offset = data.indexOf(alias, offset + 1)) {
      Buffer.from("asset.txt").copy(data, offset);
    }
    writeFileSync(file, data);
    expect(() => openLinkaZip(file)).toThrow();
  });

  it.each(["../x", "/x", "a/../x", "a\\x", "C:/x", "x\0", "CON", "x.", "a//x"])(
    "rejects unsafe path %s",
    (name) => expect(() => assertZipPath(name)).toThrow("небезопасный путь")
  );

  it("does not replace an archive when saving invalid input", async () => {
    const file = fixture(Buffer.alloc(4096, 65));
    changeSize(file, 0);
    const before = readFileSync(file);
    await expect(appendZip(file, "config.json", Buffer.from("{}"))).rejects.toThrow();
    expect(readFileSync(file)).toEqual(before);
    expect(readdirSync(roots.at(-1)!)).toEqual(["test.linka"]);
  });
});
