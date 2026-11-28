// Local, per-user persistence of the habit model (ТЗ ML-06). Element names never reach the
// disk: keys are HMAC-SHA-256 digests with a random per-profile secret. The file can be wiped
// from settings ("forget habits", ФТ-11). Nothing is sent anywhere.

import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { KeyHasher } from "../../common/computerControl/target";
import { UsageModel, type UsageModelOptions } from "../../common/computerControl/usageModel";

const FILE_SCHEMA = 1;
const MAX_FILE_BYTES = 8 * 1024 * 1024;

type UsageFile = { schema: typeof FILE_SCHEMA; secret: string; model: unknown };

export type LoadedUsage = { model: UsageModel; hash: KeyHasher };

export class UsageStore {
  private secret: string | null = null;

  constructor(
    private readonly file: string,
    private readonly options: Partial<UsageModelOptions> = {}
  ) {}

  async load(): Promise<LoadedUsage> {
    let saved: UsageFile | null = null;
    try {
      const text = await readFile(this.file, "utf8");
      if (Buffer.byteLength(text) <= MAX_FILE_BYTES) {
        const parsed = JSON.parse(text) as UsageFile;
        if (
          parsed?.schema === FILE_SCHEMA &&
          typeof parsed.secret === "string" &&
          parsed.secret.length >= 32
        )
          saved = parsed;
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // A corrupt profile only costs learned habits; it must never block computer control.
      if (code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    }
    this.secret = saved?.secret ?? randomBytes(32).toString("base64");
    return {
      model: saved ? UsageModel.fromJSON(saved.model, this.options) : new UsageModel(this.options),
      hash: createKeyHasher(this.secret)
    };
  }

  async save(model: UsageModel, nowMs = Date.now()): Promise<void> {
    if (!this.secret) throw new Error("USAGE_NOT_LOADED");
    model.prune(nowMs);
    const contents: UsageFile = { schema: FILE_SCHEMA, secret: this.secret, model: model.toJSON() };
    await mkdir(dirname(this.file), { recursive: true });
    const temporary = join(dirname(this.file), `.usage-${randomUUID()}.tmp`);
    try {
      const handle = await open(temporary, "wx", 0o600);
      try {
        await handle.writeFile(JSON.stringify(contents));
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, this.file);
    } finally {
      await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
    }
  }

  /** Forgets all habits and rotates the secret so old keys cannot be matched again. */
  async clear(): Promise<void> {
    await unlink(this.file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    this.secret = null;
  }
}

export function createKeyHasher(secret: string): KeyHasher {
  return (text) =>
    createHmac("sha256", secret).update(text, "utf8").digest("base64url").slice(0, 22);
}
