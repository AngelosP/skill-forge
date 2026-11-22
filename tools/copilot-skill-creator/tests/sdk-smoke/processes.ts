import { execFileSync } from "node:child_process";

export interface ProcessInfo {
  pid: number;
  ppid: number;
  name: string;
}

interface Snapshot {
  processes: ProcessInfo[];
  /** The short-lived process that took the snapshot, so it can be excluded from results. */
  queryPid: number | null;
}

function takeSnapshot(): Snapshot {
  if (process.platform === "win32") {
    const script =
      "$p = Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name; " +
      "@{ self = $PID; procs = @($p) } | ConvertTo-Json -Compress -Depth 4";
    const out = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      {
        encoding: "utf8",
        windowsHide: true,
        maxBuffer: 32 * 1024 * 1024,
      },
    );
    const parsed = JSON.parse(out) as {
      self: number;
      procs: Array<{ ProcessId: number; ParentProcessId: number; Name: string }>;
    };
    return {
      queryPid: parsed.self,
      processes: parsed.procs.map((p) => ({
        pid: p.ProcessId,
        ppid: p.ParentProcessId,
        name: p.Name,
      })),
    };
  }
  const out = execFileSync("ps", ["-A", "-o", "pid=,ppid=,comm="], { encoding: "utf8" });
  const processes: ProcessInfo[] = [];
  for (const line of out.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (match)
      processes.push({ pid: Number(match[1]), ppid: Number(match[2]), name: match[3] ?? "" });
  }
  return { processes, queryPid: null };
}

function subtree(rootPid: number, processes: readonly ProcessInfo[]): Set<number> {
  const children = new Map<number, number[]>();
  for (const p of processes) {
    const list = children.get(p.ppid) ?? [];
    list.push(p.pid);
    children.set(p.ppid, list);
  }
  const seen = new Set<number>();
  const queue = [rootPid];
  while (queue.length > 0) {
    const pid = queue.pop() as number;
    for (const child of children.get(pid) ?? []) {
      if (!seen.has(child)) {
        seen.add(child);
        queue.push(child);
      }
    }
  }
  return seen;
}

/** Every process currently descended from this one, excluding the probe used to list them. */
export function listDescendants(rootPid: number = process.pid): ProcessInfo[] {
  const { processes, queryPid } = takeSnapshot();
  const own = subtree(rootPid, processes);
  if (queryPid !== null) {
    own.delete(queryPid);
    for (const pid of subtree(queryPid, processes)) own.delete(pid);
  }
  return processes.filter((p) => own.has(p.pid));
}

/** Resolves with the processes started after `baseline` that are still alive after `settleMs`. */
export async function leakedSince(
  baseline: readonly ProcessInfo[],
  settleMs = 10_000,
): Promise<ProcessInfo[]> {
  const known = new Set(baseline.map((p) => p.pid));
  const deadline = Date.now() + settleMs;
  let leaked: ProcessInfo[] = [];
  for (;;) {
    leaked = listDescendants().filter((p) => !known.has(p.pid));
    if (leaked.length === 0 || Date.now() >= deadline) return leaked;
    await new Promise((resolve) => setTimeout(resolve, 750));
  }
}
