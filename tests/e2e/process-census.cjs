const validPid = (pid) => Number.isSafeInteger(pid) && pid >= 0;
const validCreationTime = (time) =>
  typeof time === "string" && /^[1-9]\d{0,18}$/.test(time) && BigInt(time) <= 3155378975999999999n;
const windowsProcessCensusCommand =
  "$ErrorActionPreference = 'Stop'; ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate | Select-Object ProcessId,ParentProcessId,@{Name='CreationTime';Expression={if ($null -eq $_.CreationDate) {$null} else {$_.CreationDate.ToUniversalTime().Ticks.ToString()}}})";

function parseProcessCensus(output, platform) {
  let rows;
  if (platform === "win32") {
    let census;
    try {
      census = JSON.parse(output);
    } catch {
      throw new Error("Invalid Windows process census JSON");
    }
    rows = (Array.isArray(census) ? census : [census]).map((row) => {
      if (
        !row ||
        Object.keys(row).length !== 3 ||
        !validPid(row.ProcessId) ||
        !validPid(row.ParentProcessId) ||
        (row.CreationTime !== null && !validCreationTime(row.CreationTime))
      )
        throw new Error("Invalid Windows process census row");
      return { pid: row.ProcessId, parentPid: row.ParentProcessId, creationTime: row.CreationTime };
    });
  } else {
    rows = output
      .trim()
      .split(/\r?\n/)
      .map((line) => {
        if (!/^\s*\d+\s+\d+\s*$/.test(line)) throw new Error("Invalid POSIX process census row");
        const [pid, parentPid] = line.trim().split(/\s+/).map(Number);
        return { pid, parentPid };
      });
  }
  if (
    rows.length === 0 ||
    rows.some(({ pid, parentPid }) => !validPid(pid) || !validPid(parentPid)) ||
    new Set(rows.map(({ pid }) => pid)).size !== rows.length
  )
    throw new Error("Invalid or empty process census");
  return rows;
}

function createProcessCensusTracker(platform, rootPid) {
  if (!validPid(rootPid) || rootPid === 0) throw new Error("Invalid root process PID");
  const windows = platform === "win32";
  const observed = new Map();
  let rootCreationTime;
  const identity = ({ pid, creationTime }) => (windows ? `${pid}:${creationTime}` : pid);
  const requireCreationTime = (row) => {
    if (windows && !validCreationTime(row?.creationTime))
      throw new Error("Unknown owned process creation time");
  };
  function snapshot() {
    return [...observed.values()].map((row) => ({ ...row }));
  }
  function observe(output) {
    const rows = parseProcessCensus(output, platform);
    const byPid = new Map(rows.map((row) => [row.pid, row]));
    const root = byPid.get(rootPid);
    requireCreationTime(root);
    if (windows && rootCreationTime !== undefined && root.creationTime !== rootCreationTime)
      throw new Error("Root process generation changed");
    const owned = new Map([[rootPid, root || { pid: rootPid }]]);
    for (const previous of observed.values()) {
      const current = byPid.get(previous.pid);
      if (!current) continue;
      requireCreationTime(current);
      if (identity(current) === identity(previous)) owned.set(current.pid, current);
    }
    let previousSize = 0;
    while (previousSize !== owned.size) {
      previousSize = owned.size;
      for (const row of rows) {
        const parent = owned.get(row.parentPid);
        if (!parent || owned.has(row.pid)) continue;
        requireCreationTime(row);
        if (windows && BigInt(row.creationTime) < BigInt(parent.creationTime)) continue;
        owned.set(row.pid, row);
      }
    }
    for (const row of owned.values()) {
      const record = windows ? { pid: row.pid, creationTime: row.creationTime } : { pid: row.pid };
      observed.set(identity(record), record);
    }
    if (windows) rootCreationTime = root.creationTime;
    return [...owned.keys()];
  }
  function remaining(output) {
    const rows = parseProcessCensus(output, platform);
    if (observed.size === 0) throw new Error("Process census root has not been observed");
    const byPid = new Map(rows.map((row) => [row.pid, row]));
    return snapshot().filter((previous) => {
      const current = byPid.get(previous.pid);
      if (!current) return false;
      requireCreationTime(current);
      return identity(current) === identity(previous);
    });
  }
  return { observe, remaining, snapshot };
}

module.exports = { createProcessCensusTracker, windowsProcessCensusCommand };
