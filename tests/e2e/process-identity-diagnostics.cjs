const { writeFileSync } = require("node:fs");

const LIMITS = Object.freeze({
  snapshots: 256,
  rowsPerSnapshot: 128,
  totalRows: 4096,
  identities: 1024,
  censusBytes: 1024 * 1024,
  reportBytes: 2 * 1024 * 1024
});
// Convert ticks to a string inside PowerShell, before JSON or JavaScript can round them.
const WINDOWS_IDENTITY_COMMAND =
  "$ErrorActionPreference = 'Stop'; ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate | ForEach-Object { [PSCustomObject]@{ ProcessId = $_.ProcessId; ParentProcessId = $_.ParentProcessId; CreationTime = $(if ($null -eq $_.CreationDate) { $null } else { try { $_.CreationDate.ToUniversalTime().Ticks.ToString([System.Globalization.CultureInfo]::InvariantCulture) } catch { $null } }) } })";
const validPid = (pid) => Number.isSafeInteger(pid) && pid >= 0;
const birthtime = (value) =>
  typeof value === "string" && /^[1-9]\d{0,18}$/.test(value) ? value : null;

function createProcessIdentityDiagnostics({ platform, enabled, observerPid }) {
  if (platform !== "win32" || enabled !== "1") return null;
  if (!validPid(observerPid) || observerPid === 0) throw new Error("Invalid observer PID");
  let pending = [];
  let totalRows = 0;
  let identityCount = 0;
  let sequence = 0;
  const identities = new Map();
  const output = {
    version: 1,
    observerPid,
    creationTimeFormat: "UTC DateTime ticks, exact decimal string",
    interpretation:
      "Generation comparisons identify observed processes only; ownership and ancestry are unvalidated. Compare selected child/parent creation times for stale PPID reuse before any leak claim. observerPid is the Playwright worker PID, not the PowerShell CIM query PID.",
    incomplete: false,
    missingPhases: [],
    censusFailures: 0,
    recordFailures: 0,
    writeFailures: 0,
    dropped: { snapshots: 0, rows: 0, identities: 0 },
    snapshots: []
  };
  return {
    project(text) {
      pending = [];
      if (typeof text !== "string" || Buffer.byteLength(text) > LIMITS.censusBytes)
        throw new Error("Invalid identity census size");
      const parsed = JSON.parse(text);
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      if (
        rows.length === 0 ||
        rows.some((row) => !row || !validPid(row.ProcessId) || !validPid(row.ParentProcessId))
      )
        throw new Error("Invalid identity census row");
      pending = rows.map(({ ProcessId, ParentProcessId, CreationTime }) => ({
        ProcessId,
        ParentProcessId,
        CreationTime: birthtime(CreationTime)
      }));
      return JSON.stringify(
        pending.map(({ ProcessId, ParentProcessId }) => ({
          ProcessId,
          ParentProcessId
        }))
      );
    },
    record(phase, selectedPids) {
      const rows = pending;
      pending = [];
      try {
        if (phase !== "functional" && phase !== "after-close")
          throw new Error("Invalid identity phase");
        if (!Array.isArray(selectedPids) || selectedPids.some((pid) => !validPid(pid)))
          throw new Error("Invalid selected PIDs");
        const selected = new Set(selectedPids);
        const snapshot = { sequence: ++sequence, phase, rows: [], missingPids: [] };
        const keepSnapshot = output.snapshots.length < LIMITS.snapshots;
        if (!keepSnapshot) output.dropped.snapshots++;
        for (const row of rows) {
          if (!selected.delete(row.ProcessId)) continue;
          let known = identities.get(row.ProcessId);
          const classification =
            row.CreationTime === null || !known || known.size === 0
              ? "unknown"
              : known.has(row.CreationTime)
                ? "same-generation"
                : "different-generation";
          if (
            row.CreationTime === null ||
            (phase === "after-close" && classification === "unknown")
          )
            output.incomplete = true;
          if (
            phase === "functional" &&
            row.CreationTime !== null &&
            !known?.has(row.CreationTime)
          ) {
            if (identityCount < LIMITS.identities) {
              if (!known) identities.set(row.ProcessId, (known = new Set()));
              known.add(row.CreationTime);
              identityCount++;
            } else output.dropped.identities++;
          }
          if (
            keepSnapshot &&
            snapshot.rows.length < LIMITS.rowsPerSnapshot &&
            totalRows < LIMITS.totalRows
          ) {
            snapshot.rows.push({ ...row, classification });
            totalRows++;
          } else output.dropped.rows++;
        }
        // A selected PID missing from CIM is incomplete evidence, not proof of exit.
        if (selected.size > 0) output.incomplete = true;
        for (const pid of selected) {
          if (keepSnapshot && snapshot.missingPids.length < LIMITS.rowsPerSnapshot)
            snapshot.missingPids.push(pid);
          else output.dropped.rows++;
        }
        if (keepSnapshot) output.snapshots.push(snapshot);
        if (Object.values(output.dropped).some((count) => count > 0)) output.incomplete = true;
      } catch {
        output.incomplete = true;
        output.recordFailures++;
      }
    },
    censusFailed() {
      pending = [];
      output.incomplete = true;
      output.censusFailures++;
    },
    write(path, write = writeFileSync) {
      try {
        output.missingPhases = ["functional", "after-close"].filter(
          (phase) => !output.snapshots.some((snapshot) => snapshot.phase === phase)
        );
        if (output.missingPhases.length > 0) output.incomplete = true;
        const text = JSON.stringify(output, null, 2);
        if (Buffer.byteLength(text) > LIMITS.reportBytes) throw new Error("Identity report limit");
        write(path(), text);
        return true;
      } catch {
        output.incomplete = true;
        output.writeFailures++;
        return false;
      }
    }
  };
}

module.exports = { createProcessIdentityDiagnostics, WINDOWS_IDENTITY_COMMAND, LIMITS };
