import type { ConnectionState } from "@nodus/shared-types";

export interface ConnectivitySnapshot {
  browserOnline: boolean;
  serverReachable: boolean;
  socketConnected: boolean;
  syncing: boolean;
  pendingCount: number;
  reconnecting: boolean;
  state: ConnectionState;
  lastCheckedAt: string | null;
}

/**
 * Derives honest unified connection state — NEVER relies solely on navigator.onLine!
 */
export function deriveConnectionState(input: {
  browserOnline: boolean;
  serverReachable: boolean;
  socketConnected: boolean;
  syncing: boolean;
  pendingCount: number;
  reconnecting: boolean;
}): ConnectionState {
  if (!input.browserOnline) {
    return "offline";
  }
  if (!input.serverReachable && !input.socketConnected) {
    return input.reconnecting ? "reconnecting" : "server_unavailable";
  }
  if (input.syncing) {
    return "online_syncing";
  }
  if (input.pendingCount > 0) {
    return "connected_pending";
  }
  if (!input.socketConnected && input.reconnecting) {
    return "reconnecting";
  }
  return "online_synced";
}

export async function probeServerHealth(apiUrl: string, timeoutMs = 10_000): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${apiUrl.replace(/\/$/, "")}/api/v1/health/live`, {
      method: "GET",
      cache: "no-store",
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
