"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import type {
  ConnectionState,
  MessageRecord,
  SyncBatchItem,
  SyncMessageResultItem,
} from "@nodus/shared-types";
import { useAuth } from "@/components/auth/auth-provider";
import { PwaManager } from "@/components/pwa/pwa-manager";
import { apiRequest } from "@/lib/api-client";
import { useSocket } from "@/lib/socket/socket-provider";
import { API_URL } from "@/lib/supabase/config";
import { deriveConnectionState, probeServerHealth } from "./connectivity";
import {
  clearSafeLocalCache,
  collectStorageStats,
  getOfflineDb,
  isQuotaExceededError,
  pruneLocalCache,
  type StorageStats,
} from "./db";
import {
  OutboxSyncEngine,
  queueOutgoingMessage,
  type FlushSummary,
} from "./sync-engine";

interface OfflineContextValue {
  connectionState: ConnectionState;
  browserOnline: boolean;
  serverReachable: boolean;
  pendingCount: number;
  failedCount: number;
  lastSyncedAt: string | null;
  flushNow: (forceRetry?: boolean) => Promise<FlushSummary | null>;
  queueMessage: typeof queueOutgoingMessage extends (db: never, p: infer P) => infer R ? (p: P) => R : never;
  refreshCounts: () => Promise<void>;
  getStorageStats: () => Promise<StorageStats | null>;
  clearCacheSafely: () => Promise<void>;
  retryFailedAll: () => Promise<void>;
  reportApiFailure: () => void;
}

const OfflineContext = createContext<OfflineContextValue | null>(null);

export function OfflineProvider({ children }: { children: React.ReactNode }) {
  const { user, session } = useAuth();
  const { status: socketStatus } = useSocket();
  const ownerUserId = user?.id ?? null;
  const token = session?.access_token ?? null;

  // Always match SSR initial render (`true`) to avoid React hydration mismatches;
  // actual navigator.onLine value is synced immediately inside useEffect.
  const [browserOnline, setBrowserOnline] = useState(true);
  const [serverReachable, setServerReachable] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [failedCount, setFailedCount] = useState(0);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);

  const tokenRef = useRef<string | null>(token);
  tokenRef.current = token;

  const engineRef = useRef<OutboxSyncEngine | null>(null);
  if (!engineRef.current && typeof indexedDB !== "undefined") {
    const db = getOfflineDb();
    if (db) {
      engineRef.current = new OutboxSyncEngine(db, {
        uploadBatch: async (items: SyncBatchItem[]) => {
          const activeToken = tokenRef.current;
          if (!activeToken) throw new Error("Unauthenticated");
          return apiRequest<{
            results: SyncMessageResultItem[];
            serverTime: string;
          }>("/api/v1/messages/sync", {
            method: "POST",
            token: activeToken,
            body: { messages: items },
          });
        },
        pullDelta: async ({ since, sinceSeq, limit }) => {
          const activeToken = tokenRef.current;
          if (!activeToken) throw new Error("Unauthenticated");
          const params = new URLSearchParams();
          if (since) params.set("since", since);
          params.set("sinceSeq", String(sinceSeq));
          params.set("limit", String(limit ?? 100));
          return apiRequest<{
            messages: MessageRecord[];
            serverTime: string;
            nextSeq: number;
            hasMore: boolean;
          }>(`/api/v1/messages/sync?${params.toString()}`, {
            token: activeToken,
          });
        },
      });
    }
  }

  const refreshCounts = useCallback(async () => {
    const db = getOfflineDb();
    if (!db || !ownerUserId) {
      setPendingCount(0);
      setFailedCount(0);
      setLastSyncedAt(null);
      return;
    }
    try {
      const [pending, failed, cp] = await Promise.all([
        db.outbox.where("ownerUserId").equals(ownerUserId).filter((e) => e.status !== "failed").count(),
        db.failedSync.where("ownerUserId").equals(ownerUserId).count(),
        db.syncCheckpoints.get([ownerUserId, "global"]),
      ]);
      setPendingCount(pending);
      setFailedCount(failed);
      setLastSyncedAt(cp?.lastSyncedAt ?? null);
    } catch {
      // Ignore transient IndexedDB read error
    }
  }, [ownerUserId]);

  const registerBackgroundSyncIfSupported = useCallback(async () => {
    try {
      if (
        typeof window !== "undefined" &&
        "serviceWorker" in navigator &&
        "SyncManager" in window
      ) {
        const reg = await navigator.serviceWorker.ready;
        const withSync = reg as ServiceWorkerRegistration & {
          sync?: { register: (tag: string) => Promise<void> };
        };
        await withSync.sync?.register("nodus-outbox-sync");
      }
    } catch {
      // Safari/Firefox or denied permission — foreground fallback handles sync!
    }
  }, []);

  const flushNow = useCallback(
    async (forceRetry = false): Promise<FlushSummary | null> => {
      if (!ownerUserId || !tokenRef.current || !engineRef.current) return null;
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        setBrowserOnline(false);
        void registerBackgroundSyncIfSupported();
        return null;
      }

      setSyncing(true);
      try {
        // Don't let a transient health-probe blip block explicit/forced sends:
        // attempt the idempotent /messages/sync directly when forceRetry is true.
        if (!forceRetry) {
          const reachable = await probeServerHealth(API_URL);
          setServerReachable(reachable);
          if (!reachable) {
            void registerBackgroundSyncIfSupported();
            return null;
          }
        }
        const summary = await engineRef.current.flush(ownerUserId, { forceRetry });
        const reached =
          !summary || summary.stored > 0 || summary.duplicates > 0 || summary.attempted === 0;
        if (reached) {
          setServerReachable(true);
        }
        await engineRef.current.pullIncrementalDelta(ownerUserId).catch(() => 0);
        const db = getOfflineDb();
        if (db) {
          void pruneLocalCache(db, ownerUserId).catch(() => {});
        }
        await refreshCounts();
        return summary;
      } catch {
        setServerReachable(false);
        return null;
      } finally {
        setSyncing(false);
        setReconnecting(false);
      }
    },
    [ownerUserId, refreshCounts, registerBackgroundSyncIfSupported]
  );

  // Monitor browser events, visibility, focus, and SW Background Sync wakeups
  useEffect(() => {
    if (typeof window === "undefined") return;

    // Sync real browser online state after hydration
    setBrowserOnline(navigator.onLine);

    const onOnline = () => {
      setBrowserOnline(true);
      setReconnecting(true);
      void flushNow(true);
    };
    const onOffline = () => {
      setBrowserOnline(false);
      setServerReachable(false);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        void flushNow(false);
      }
    };
    const onFocus = () => void flushNow(false);
    const onSwMessage = (evt: MessageEvent) => {
      if (evt.data?.type === "NODUS_BACKGROUND_SYNC") {
        void flushNow(true);
      }
    };

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    navigator.serviceWorker?.addEventListener("message", onSwMessage);

    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
      navigator.serviceWorker?.removeEventListener("message", onSwMessage);
    };
  }, [flushNow]);

  // Trigger sync on startup / login / Socket.IO reconnect
  useEffect(() => {
    void refreshCounts();
    if (ownerUserId && token) {
      void flushNow(false);
    }
  }, [ownerUserId, token, refreshCounts, flushNow]);

  useEffect(() => {
    if (socketStatus === "connected" && ownerUserId && token) {
      setServerReachable(true);
      void flushNow(true);
    }
  }, [socketStatus, ownerUserId, token, flushNow]);

  // Foreground periodic retry timer (universal fallback for non-Background-Sync browsers)
  useEffect(() => {
    if (!ownerUserId || !token || pendingCount === 0) return;
    const timer = window.setInterval(() => {
      void flushNow(false);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [ownerUserId, token, pendingCount, flushNow]);

  const queueMessage = useCallback(
    async (params: Parameters<typeof queueOutgoingMessage>[1]) => {
      const db = getOfflineDb();
      if (!db) {
        throw new Error("Local IndexedDB storage is unavailable in this browser.");
      }
      try {
        const saved = await queueOutgoingMessage(db, params);
        await refreshCounts();
        if (!params.isOnlineRouteLikely) {
          void registerBackgroundSyncIfSupported();
        }
        return saved;
      } catch (err) {
        if (isQuotaExceededError(err)) {
          toast.error(
            "Device storage quota exceeded. Free cached space in Settings → Storage & Offline."
          );
        }
        throw err;
      }
    },
    [refreshCounts, registerBackgroundSyncIfSupported]
  );

  const getStorageStats = useCallback(async () => {
    const db = getOfflineDb();
    if (!db || !ownerUserId) return null;
    return collectStorageStats(db, ownerUserId);
  }, [ownerUserId]);

  const clearCacheSafely = useCallback(async () => {
    const db = getOfflineDb();
    if (!db || !ownerUserId) return;
    await clearSafeLocalCache(db, ownerUserId);
    await refreshCounts();
  }, [ownerUserId, refreshCounts]);

  const retryFailedAll = useCallback(async () => {
    const db = getOfflineDb();
    if (!db || !ownerUserId) return;
    await db.transaction("rw", [db.outbox, db.failedSync, db.messages], async () => {
      const failed = await db.failedSync
        .where("ownerUserId")
        .equals(ownerUserId)
        .filter((f) => !f.permanent)
        .toArray();
      for (const f of failed) {
        await db.outbox.update([ownerUserId, f.clientMsgId], {
          status: "queued",
          attempts: 0,
          nextRetryAt: 0,
        });
        await db.messages.update([ownerUserId, f.conversationId, f.clientMsgId], {
          deliveryStatus: "waiting_connection",
          failureReason: null,
        });
        await db.failedSync.delete([ownerUserId, f.id]);
      }
    });
    await flushNow(true);
  }, [ownerUserId, flushNow]);

  const reportApiFailure = useCallback(() => {
    setServerReachable(false);
  }, []);

  const connectionState = deriveConnectionState({
    browserOnline,
    serverReachable,
    socketConnected: socketStatus === "connected",
    syncing,
    pendingCount,
    reconnecting: reconnecting || socketStatus === "connecting",
  });

  const value = useMemo<OfflineContextValue>(
    () => ({
      connectionState,
      browserOnline,
      serverReachable,
      pendingCount,
      failedCount,
      lastSyncedAt,
      flushNow,
      queueMessage,
      refreshCounts,
      getStorageStats,
      clearCacheSafely,
      retryFailedAll,
      reportApiFailure,
    }),
    [
      connectionState,
      browserOnline,
      serverReachable,
      pendingCount,
      failedCount,
      lastSyncedAt,
      flushNow,
      queueMessage,
      refreshCounts,
      getStorageStats,
      clearCacheSafely,
      retryFailedAll,
      reportApiFailure,
    ]
  );

  return (
    <OfflineContext.Provider value={value}>
      {children}
      <PwaManager pendingOutboxCount={pendingCount} />
    </OfflineContext.Provider>
  );
}

export function useOffline() {
  const ctx = useContext(OfflineContext);
  if (!ctx) {
    throw new Error("useOffline must be used inside <OfflineProvider>.");
  }
  return ctx;
}
