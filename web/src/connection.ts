import { useSyncExternalStore } from "react";

/**
 * Is the LogoBench server reachable? A request that never got an answer (fetch threw) marks it unreachable; any HTTP
 * answer, even an error status, marks it reachable again. The connection banner reads this, so an outage shows one
 * persistent notice instead of a toast per failed request.
 */
let reachable = true;
const listeners = new Set<() => void>();

function set(v: boolean) {
  if (reachable === v) return;
  reachable = v;
  for (const l of [...listeners]) l();
}

export const markOffline = () => set(false);
export const markOnline = () => set(true);
export const serverReachable = () => reachable;

export function subscribeConnection(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useServerReachable(): boolean {
  return useSyncExternalStore(subscribeConnection, serverReachable);
}

/** One cheap request to see whether the server answers (GET /api/config is never rate-limited). */
export async function pingServer(): Promise<boolean> {
  try {
    const res = await fetch("/api/config", { cache: "no-store" });
    markOnline();
    return res.ok;
  } catch {
    markOffline();
    return false;
  }
}
