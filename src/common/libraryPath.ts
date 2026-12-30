import { join } from "node:path";

export function resolveLibraryPath(override: string | undefined, userHome: string): string {
  return override ?? join(userHome, "Documents", "LINKa");
}
