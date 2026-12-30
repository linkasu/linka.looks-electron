import { lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { RuntimeProfile } from "./runtimeProfile";

function canonicalDirectory(path: string, rejectLeafAlias = false): string {
  const suffix: string[] = [];
  let existing = resolve(path);
  while (true) {
    let metadata;
    try {
      metadata = lstatSync(existing);
    } catch (error) {
      if (
        typeof error !== "object" ||
        error === null ||
        !("code" in error) ||
        error.code !== "ENOENT"
      )
        throw error;
      const parent = dirname(existing);
      if (parent === existing) throw new Error("DEVELOPMENT_PROFILE_UNSAFE");
      suffix.unshift(basename(existing));
      existing = parent;
      continue;
    }
    if (rejectLeafAlias && suffix.length === 0 && metadata.isSymbolicLink())
      throw new Error("DEVELOPMENT_PROFILE_UNSAFE");
    if (!statSync(existing).isDirectory()) throw new Error("DEVELOPMENT_PROFILE_UNSAFE");
    return join(realpathSync(existing), ...suffix);
  }
}

function contains(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

export function prepareDevelopmentDirectories(
  profile: RuntimeProfile,
  production: { userDataPath: string; setsPath: string }
): void {
  if (profile.kind !== "development") return;
  const { userDataPath, setsPath } = profile;
  if (!isAbsolute(userDataPath) || !setsPath || !isAbsolute(setsPath))
    throw new Error("DEVELOPMENT_PROFILE_UNSAFE");
  const targets = [userDataPath, setsPath];
  const protectedRoots = [production.userDataPath, production.setsPath].map((path) =>
    canonicalDirectory(path)
  );
  const admitted = targets.map((path) => canonicalDirectory(path, true));
  if (
    admitted.some((target) =>
      protectedRoots.some((root) => contains(root, target) || contains(target, root))
    )
  )
    throw new Error("DEVELOPMENT_PROFILE_UNSAFE");
  // Validate both targets before creating either directory.
  for (const target of targets) mkdirSync(target, { recursive: true });
}
