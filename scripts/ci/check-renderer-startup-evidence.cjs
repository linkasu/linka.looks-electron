const {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  opendirSync,
  openSync,
  readSync,
  writeFileSync
} = require("node:fs");
const { join } = require("node:path");

function readBounded(path, limit) {
  if (!lstatSync(path).isFile()) throw new Error("INVALID_EVIDENCE_FILE");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) throw new Error("INVALID_EVIDENCE_SIZE");
    const buffer = Buffer.alloc(limit + 1);
    let length = 0;
    let bytes;
    while ((bytes = readSync(fd, buffer, length, buffer.length - length, null)) > 0) {
      length += bytes;
      if (length > limit) throw new Error("INVALID_EVIDENCE_SIZE");
    }
    return buffer.toString("utf8", 0, length);
  } finally {
    closeSync(fd);
  }
}

function writeOwned(path, contents) {
  try {
    if (!lstatSync(path).isFile()) throw new Error("INVALID_EVIDENCE_DESTINATION");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const fd = openSync(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
    0o600
  );
  try {
    writeFileSync(fd, contents);
  } finally {
    closeSync(fd);
  }
}

function checkRendererStartupEvidence(preflightPath, outputDir, scenarioOutcome) {
  if (!["success", "failure", "cancelled", "skipped"].includes(scenarioOutcome))
    throw new Error("INVALID_SCENARIO_OUTCOME");
  try {
    mkdirSync(outputDir);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  if (!lstatSync(outputDir).isDirectory()) throw new Error("INVALID_EVIDENCE_DIRECTORY");
  const result = {
    scenarioOutcome,
    verdict: "partial-incomplete",
    complete: false,
    discoveryRetained: false,
    scanComplete: true,
    reports: 0,
    finalizedReports: 0,
    invalidReports: 0,
    droppedEvents: 0,
    droppedPending: 0,
    droppedPages: 0
  };
  try {
    const lines = readBounded(preflightPath, 65536).split(/\r?\n/).filter(Boolean);
    if (
      lines.length !== 102 ||
      lines[0] !== "Listing tests:" ||
      lines[101] !== "Total: 100 tests in 1 file" ||
      !lines
        .slice(1, 101)
        .every((line) =>
          /^functional-parity\.spec\.ts:139:7 › functional parity: settings restart and input preserve hidden$/.test(
            line.trim()
          )
        )
    )
      throw new Error("INVALID_DISCOVERY");
    writeOwned(join(outputDir, "renderer-startup-discovery.txt"), lines.join("\n") + "\n");
    result.discoveryRetained = true;
  } catch {
    // Missing or invalid preflight is incomplete evidence, never raw log output.
  }
  let entries = 0;
  function walk(dir, depth) {
    if (depth > 16) throw new Error("EVIDENCE_WALK_LIMIT");
    const directory = opendirSync(dir);
    try {
      let entry;
      while ((entry = directory.readSync()) !== null) {
        if (++entries > 4096) throw new Error("EVIDENCE_WALK_LIMIT");
        const path = join(dir, entry.name);
        const stat = lstatSync(path);
        if (stat.isSymbolicLink()) throw new Error("SYMLINK_EVIDENCE");
        if (stat.isDirectory()) {
          walk(path, depth + 1);
        } else if (
          entry.name !== "renderer-startup-evidence.json" &&
          entry.name.startsWith("renderer-startup-") &&
          entry.name.endsWith(".json")
        ) {
          result.reports++;
          if (result.reports > 200) throw new Error("EVIDENCE_REPORT_LIMIT");
          try {
            if (
              !/^renderer-startup-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json$/.test(
                entry.name
              )
            )
              throw new Error("INVALID_REPORT_NAME");
            const report = JSON.parse(readBounded(path, 1024 * 1024));
            if (
              !report ||
              report.observerAttachedAfterLaunch !== true ||
              !Array.isArray(report.events) ||
              report.events.length > 1024 ||
              !Array.isArray(report.pending) ||
              report.pending.length > 512 ||
              !["not-requested", "captured", "unavailable", "timeout"].includes(
                report.domCapture
              ) ||
              (report.domCapture === "captured" && (!report.dom || typeof report.dom !== "object"))
            )
              throw new Error("INVALID_REPORT");
            for (const key of ["droppedEvents", "droppedPending", "droppedPages"]) {
              if (!Number.isInteger(report[key]) || report[key] < 0 || report[key] > 1000000)
                throw new Error("INVALID_DROP_COUNT");
              result[key] += report[key];
            }
            if (report.finalized === true) result.finalizedReports++;
            else result.invalidReports++;
          } catch {
            result.invalidReports++;
          }
        }
      }
    } finally {
      directory.closeSync();
    }
  }
  try {
    walk(outputDir, 0);
  } catch {
    result.scanComplete = false;
  }
  result.complete =
    scenarioOutcome === "success" &&
    result.discoveryRetained &&
    result.scanComplete &&
    result.reports === 200 &&
    result.finalizedReports === 200 &&
    result.invalidReports === 0 &&
    result.droppedEvents === 0 &&
    result.droppedPending === 0 &&
    result.droppedPages === 0;
  if (result.complete) result.verdict = "complete";
  writeOwned(
    join(outputDir, "renderer-startup-evidence.json"),
    JSON.stringify(result, null, 2) + "\n"
  );
  return result;
}

if (require.main === module) {
  try {
    if (process.argv.length !== 5) throw new Error("INVALID_EVIDENCE_ARGUMENTS");
    const result = checkRendererStartupEvidence(...process.argv.slice(2));
    console.log(JSON.stringify(result));
    process.exitCode = result.complete ? 0 : 1;
  } catch {
    console.error("RENDERER_EVIDENCE_CHECK_FAILED");
    process.exitCode = 1;
  }
}

module.exports = { checkRendererStartupEvidence };
