/**
 * Ways to end a running runtime at once, without waiting, for a process that is being cut short.
 * They must be used before its temporary workspaces are removed: a running runtime works inside its
 * workspace, and Windows will not remove a folder that a running process is using.
 */
const stoppers = new Set<() => void>();

/** Registers a way to end one runtime at once; the returned function unregisters it. */
export function registerEmergencyStop(stop: () => void): () => void {
  stoppers.add(stop);
  return () => {
    stoppers.delete(stop);
  };
}

/** Asks every registered runtime to end, without waiting; says how many it asked. Never throws. */
export function stopRuntimesNow(): number {
  const pending = [...stoppers];
  stoppers.clear();
  for (const stop of pending) {
    try {
      stop();
    } catch {
      // A runtime that cannot be asked may already be gone; the others must still be asked.
    }
  }
  return pending.length;
}
