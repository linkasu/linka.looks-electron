import fs from "fs";
import AdmZip from "adm-zip";
import { assertZipPath, openLinkaZip, parseLinkaZip } from "@/common/utils/linkaZip";
import { basename, dirname, join } from "path";
import { v4 as uuid } from "uuid";
const fsp = fs.promises;

/** Adds or replaces one file. The others are copied as they are, still compressed. */
export async function appendZip(source: string, file: string, biff: Buffer) {
  assertZipPath(file);
  const tempArchive = join(dirname(source), `.${basename(source)}.${uuid()}.tmp`);
  try {
    const zip = fs.existsSync(source) ? parseLinkaZip(source) : new AdmZip();
    if (zip.getEntry(file)) zip.deleteFile(file);
    zip.addFile(file, biff);
    await fsp.writeFile(tempArchive, zip.toBuffer());
    // Unpacks and verifies every file, so a damaged set is never written over the source.
    openLinkaZip(tempArchive);
    await fsp.rename(tempArchive, source);
  } finally {
    await fsp.rm(tempArchive, { force: true });
  }
}
