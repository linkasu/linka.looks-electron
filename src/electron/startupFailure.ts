import { writeSync } from "node:fs";

export function reportStartupImportFailure(error: unknown): void {
  if (process.env.IS_TEST !== "1" || process.env.GITHUB_ACTIONS !== "true") return;
  let name = "UNKNOWN";
  let code = "UNKNOWN";
  try {
    if (error instanceof TypeError) name = "TypeError";
    else if (error instanceof SyntaxError) name = "SyntaxError";
    else if (error instanceof ReferenceError) name = "ReferenceError";
    else if (error instanceof RangeError) name = "RangeError";
    else if (error instanceof Error) name = "Error";
    const descriptor = Object.getOwnPropertyDescriptor(error, "code");
    if (
      descriptor &&
      "value" in descriptor &&
      typeof descriptor.value === "string" &&
      [
        "MODULE_NOT_FOUND",
        "ERR_MODULE_NOT_FOUND",
        "ERR_DLOPEN_FAILED",
        "ERR_REQUIRE_ESM",
        "ERR_REQUIRE_ASYNC_MODULE",
        "ERR_REQUIRE_CYCLE_MODULE",
        "ENOENT",
        "EACCES",
        "EPERM",
        "EEXIST"
      ].includes(descriptor.value)
    )
      code = descriptor.value;
  } catch {
    // Malformed rejections must not interfere with the original exit.
  }
  try {
    writeSync(
      2,
      `[startup] import-failed ${JSON.stringify({ phase: "looks-main-import", name, code })}\n`
    );
  } catch {
    // Reporting is best-effort, including when stderr is unavailable.
  }
}
