"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Bell,
  HardDrive,
  Laptop,
  Lock,
  LogOut,
  Palette,
  Radio,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import type {
  AccentColor,
  DeviceSessionRecord,
  ThemeMode,
  UpdateSettingsInput,
  UserSettings,
  Visibility,
} from "@nodus/shared-types";
import { useAuth } from "@/components/auth/auth-provider";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/form-controls";
import { GlassPanel } from "@/components/ui/glass-panel";
import { AccentPicker, ThemeToggle } from "@/components/ui/theme-controls";
import { apiRequest } from "@/lib/api-client";
import type { StorageStats } from "@/lib/offline/db";
import { useOffline } from "@/lib/offline/offline-provider";
import { cn } from "@/lib/utils";
import { useUiStore } from "@/stores/ui-store";

type SettingsTab =
  | "appearance"
  | "privacy"
  | "notifications"
  | "sessions"
  | "storage"
  | "connectivity"
  | "ai";

const TABS: Array<{ id: SettingsTab; label: string; Icon: typeof Palette }> = [
  { id: "appearance", label: "Appearance", Icon: Palette },
  { id: "privacy", label: "Privacy", Icon: Lock },
  { id: "notifications", label: "Notifications", Icon: Bell },
  { id: "sessions", label: "Sessions & Devices", Icon: Laptop },
  { id: "storage", label: "Storage & Offline", Icon: HardDrive },
  { id: "connectivity", label: "Nearby & Relay", Icon: Radio },
  { id: "ai", label: "AI Privacy", Icon: Sparkles },
];

function SettingsContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialTab = (searchParams.get("tab") as SettingsTab) || "appearance";
  const [tab, setTab] = useState<SettingsTab>(
    TABS.some((t) => t.id === initialTab) ? initialTab : "appearance"
  );

  const { user, session, settings, setSettings, signOut, listSessions } = useAuth();
  const {
    connectionState,
    getStorageStats,
    clearCacheSafely,
    flushNow,
    retryFailedAll,
  } = useOffline();
  const { reducedMotion, setReducedMotion } = useUiStore();

  const [sessions, setSessions] = useState<DeviceSessionRecord[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [storageStats, setStorageStats] = useState<StorageStats | null>(null);
  const [storageBusy, setStorageBusy] = useState(false);

  const loadStorageStats = useCallback(async () => {
    const stats = await getStorageStats();
    setStorageStats(stats);
  }, [getStorageStats]);

  useEffect(() => {
    if (tab === "storage") {
      void loadStorageStats();
    }
  }, [tab, loadStorageStats]);

  const persistSetting = useCallback(
    async (patch: UpdateSettingsInput) => {
      if (!session?.access_token) {
        toast.info("Saved locally. Sign in to sync across devices.");
        return;
      }
      try {
        const res = await apiRequest<{ settings: UserSettings }>("/api/v1/settings", {
          method: "PATCH",
          token: session.access_token,
          body: patch,
        });
        setSettings(res.settings);
        toast.success("Preference saved.");
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Failed to save setting.");
      }
    },
    [session?.access_token, setSettings]
  );

  const loadSessions = useCallback(async () => {
    if (!session?.access_token) return;
    setSessionsLoading(true);
    try {
      const list = await listSessions();
      setSessions(list);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load sessions.");
    } finally {
      setSessionsLoading(false);
    }
  }, [session?.access_token, listSessions]);

  useEffect(() => {
    if (tab === "sessions" && user) {
      void loadSessions();
    }
  }, [tab, user, loadSessions]);

  const handleRevokeSession = async (sessionId: string) => {
    if (!session?.access_token) return;
    try {
      await apiRequest(`/api/v1/auth/sessions/${sessionId}`, {
        method: "DELETE",
        token: session.access_token,
      });
      toast.success("Session revoked.");
      void loadSessions();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not revoke session.");
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight">Settings</h1>
        <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
          Customize your Frosted Lens experience, privacy controls, devices, and relay policies.
        </p>
      </div>

      <div className="grid gap-5 lg:grid-cols-12">
        {/* Settings Sub-Navigation */}
        <GlassPanel className="p-2.5 lg:col-span-3 h-fit flex lg:flex-col gap-1 overflow-x-auto">
          {TABS.map(({ id, label, Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                style={
                  active
                    ? {
                        background: "color-mix(in srgb, var(--accent-500) 16%, var(--glass-surface-hover))",
                        color: "var(--text-primary)",
                      }
                    : { color: "var(--text-secondary)" }
                }
                className={cn(
                  "flex shrink-0 cursor-pointer items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-xs font-medium whitespace-nowrap transition-colors hover:bg-[var(--glass-surface-hover)]"
                )}
              >
                <Icon className={cn("h-4 w-4", active && "text-[var(--accent-400)]")} />
                <span>{label}</span>
              </button>
            );
          })}
          {user && (
            <button
              type="button"
              onClick={async () => {
                await signOut();
                router.push("/login");
              }}
              className="mt-0 lg:mt-3 flex shrink-0 cursor-pointer items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-xs font-medium text-red-400 hover:bg-red-500/10 whitespace-nowrap"
            >
              <LogOut className="h-4 w-4" />
              <span>Sign out</span>
            </button>
          )}
        </GlassPanel>

        {/* Active Panel */}
        <GlassPanel variant="strong" className="p-5 sm:p-6 lg:col-span-9 space-y-6">
          {tab === "appearance" && (
            <div className="space-y-6">
              <div>
                <h2 className="font-display text-lg font-bold">Appearance</h2>
                <p className="text-xs mt-0.5" style={{ color: "var(--text-secondary)" }}>
                  Synced automatically to your account when signed in.
                </p>
              </div>

              <div className="space-y-2.5">
                <p className="text-xs font-semibold">Theme mode</p>
                <ThemeToggle onSelect={(theme: ThemeMode) => void persistSetting({ theme })} />
              </div>

              <div className="space-y-2.5">
                <p className="text-xs font-semibold">Accent color</p>
                <AccentPicker
                  onSelect={(accentColor: AccentColor) => void persistSetting({ accentColor })}
                />
              </div>

              <div
                className="flex items-center justify-between gap-4 rounded-xl border border-[var(--glass-border)] p-4"
                style={{ background: "var(--input-bg)" }}
              >
                <div>
                  <p className="text-sm font-medium">Reduced motion</p>
                  <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                    Pauses ambient orb animations and minimizes UI spring effects.
                  </p>
                </div>
                <Switch
                  checked={reducedMotion}
                  label="Reduced motion"
                  onCheckedChange={(val) => {
                    setReducedMotion(val);
                    void persistSetting({ reducedMotion: val });
                  }}
                />
              </div>
            </div>
          )}

          {tab === "privacy" && (
            <div className="space-y-5">
              <div>
                <h2 className="font-display text-lg font-bold">Privacy &amp; Visibility</h2>
                <p className="text-xs mt-0.5" style={{ color: "var(--text-secondary)" }}>
                  Control who sees your online presence, photo, and delivery signals.
                </p>
              </div>

              {(["lastSeenVisibility", "profilePhotoVisibility"] as const).map((field) => (
                <div
                  key={field}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-[var(--glass-border)] p-4"
                  style={{ background: "var(--input-bg)" }}
                >
                  <div>
                    <p className="text-sm font-medium">
                      {field === "lastSeenVisibility"
                        ? "Last seen & online visibility"
                        : "Profile photo visibility"}
                    </p>
                    <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                      Applies once contacts &amp; presence activate in Phase 2.
                    </p>
                  </div>
                  <select
                    disabled={!user}
                    value={settings?.[field] ?? "contacts"}
                    onChange={(e) =>
                      void persistSetting({ [field]: e.target.value as Visibility })
                    }
                    className="h-9 rounded-xl border border-[var(--glass-border)] px-3 text-xs outline-none"
                    style={{ background: "var(--glass-surface-strong)", color: "var(--text-primary)" }}
                  >
                    <option value="everyone">Everyone</option>
                    <option value="contacts">Contacts only</option>
                    <option value="nobody">Nobody</option>
                  </select>
                </div>
              ))}

              <div
                className="flex items-center justify-between gap-4 rounded-xl border border-[var(--glass-border)] p-4"
                style={{ background: "var(--input-bg)" }}
              >
                <div>
                  <p className="text-sm font-medium">Read receipts</p>
                  <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                    Send and view read checkmarks in private conversations.
                  </p>
                </div>
                <Switch
                  disabled={!user}
                  checked={settings?.readReceiptsEnabled ?? true}
                  label="Read receipts"
                  onCheckedChange={(v) => void persistSetting({ readReceiptsEnabled: v })}
                />
              </div>

              <div
                className="flex items-center justify-between gap-4 rounded-xl border border-[var(--glass-border)] p-4"
                style={{ background: "var(--input-bg)" }}
              >
                <div>
                  <p className="text-sm font-medium">Typing indicators</p>
                  <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                    Share live typing state with participants while composing.
                  </p>
                </div>
                <Switch
                  disabled={!user}
                  checked={settings?.typingIndicatorsEnabled ?? true}
                  label="Typing indicators"
                  onCheckedChange={(v) => void persistSetting({ typingIndicatorsEnabled: v })}
                />
              </div>
            </div>
          )}

          {tab === "notifications" && (
            <div className="space-y-4">
              <h2 className="font-display text-lg font-bold">Notifications</h2>
              {(["messages", "mentions", "security", "sound"] as const).map((key) => (
                <div
                  key={key}
                  className="flex items-center justify-between gap-4 rounded-xl border border-[var(--glass-border)] p-4"
                  style={{ background: "var(--input-bg)" }}
                >
                  <div>
                    <p className="text-sm font-medium capitalize">{key} alerts</p>
                    <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                      Toggle {key} notification preferences.
                    </p>
                  </div>
                  <Switch
                    disabled={!user}
                    checked={settings?.notificationPrefs[key] ?? true}
                    label={`${key} alerts`}
                    onCheckedChange={(v) =>
                      void persistSetting({ notificationPrefs: { [key]: v } })
                    }
                  />
                </div>
              ))}
            </div>
          )}

          {tab === "sessions" && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-lg font-bold">Active Sessions &amp; Devices</h2>
                  <p className="text-xs mt-0.5" style={{ color: "var(--text-secondary)" }}>
                    Revoke any unrecognized browser or device immediately.
                  </p>
                </div>
                {user && (
                  <Button variant="glass" size="sm" onClick={() => void loadSessions()} loading={sessionsLoading}>
                    Refresh
                  </Button>
                )}
              </div>

              {!user ? (
                <p className="text-sm py-8 text-center" style={{ color: "var(--text-secondary)" }}>
                  Sign in with a configured backend to view and revoke active sessions.
                </p>
              ) : sessions.length === 0 ? (
                <p className="text-sm py-8 text-center" style={{ color: "var(--text-secondary)" }}>
                  {sessionsLoading ? "Loading active sessions..." : "No active sessions reported."}
                </p>
              ) : (
                <ul className="space-y-2.5">
                  {sessions.map((s) => (
                    <li
                      key={s.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-[var(--glass-border)] p-4"
                      style={{ background: "var(--input-bg)" }}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold truncate">{s.deviceName}</span>
                          {s.isCurrent && (
                            <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-400">
                              This device
                            </span>
                          )}
                        </div>
                        <p className="text-xs mt-0.5" style={{ color: "var(--text-muted)" }}>
                          {s.platform} · IP prefix {s.ipPrefix ?? "unknown"} · Last seen{" "}
                          {new Date(s.lastSeenAt).toLocaleString()}
                        </p>
                      </div>
                      {!s.isCurrent && (
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => void handleRevokeSession(s.id)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Revoke
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {tab === "storage" && (
            <div className="space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-lg font-bold">Storage &amp; Offline Sync</h2>
                  <p className="text-xs mt-0.5" style={{ color: "var(--text-secondary)" }}>
                    Inspect IndexedDB cache usage, pending outgoing queue, and browser sync capabilities.
                  </p>
                </div>
                <Button
                  variant="glass"
                  size="sm"
                  loading={storageBusy}
                  onClick={async () => {
                    setStorageBusy(true);
                    await flushNow(true);
                    await loadStorageStats();
                    setStorageBusy(false);
                    toast.success("Synchronization check complete.");
                  }}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Sync now
                </Button>
              </div>

              {!user ? (
                <p className="text-sm py-8 text-center" style={{ color: "var(--text-secondary)" }}>
                  Sign in to inspect your account-scoped IndexedDB cache.
                </p>
              ) : (
                <>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {[
                      { label: "Cached conversations", value: storageStats?.cachedConversations ?? 0 },
                      { label: "Cached messages", value: storageStats?.cachedMessages ?? 0 },
                      { label: "Cached attachments", value: storageStats?.cachedAttachments ?? 0 },
                      { label: "Pending outgoing", value: storageStats?.pendingOutbox ?? 0 },
                      { label: "Failed sync items", value: storageStats?.failedSyncCount ?? 0 },
                      { label: "Connection state", value: connectionState.replaceAll("_", " ") },
                    ].map((card) => (
                      <div
                        key={card.label}
                        className="rounded-xl border border-[var(--glass-border)] p-3.5"
                        style={{ background: "var(--input-bg)" }}
                      >
                        <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                          {card.label}
                        </p>
                        <p className="mt-1 font-display text-lg font-bold capitalize">
                          {card.value}
                        </p>
                      </div>
                    ))}
                  </div>

                  {storageStats?.quotaBytes != null && storageStats.usageBytes != null && (
                    <div
                      className="rounded-xl border border-[var(--glass-border)] p-4 space-y-2"
                      style={{ background: "var(--input-bg)" }}
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium">Browser storage estimate</span>
                        <span style={{ color: "var(--text-secondary)" }}>
                          {(storageStats.usageBytes / (1024 * 1024)).toFixed(2)} MB /{" "}
                          {(storageStats.quotaBytes / (1024 * 1024)).toFixed(0)} MB
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--glass-surface-hover)]">
                        <div
                          className="h-full rounded-full accent-gradient"
                          style={{
                            width: `${Math.min(100, Math.max(1, (storageStats.usageBytes / storageStats.quotaBytes) * 100))}%`,
                          }}
                        />
                      </div>
                    </div>
                  )}

                  <div
                    className="rounded-xl border border-[var(--glass-border)] p-4 text-xs space-y-1.5"
                    style={{ background: "var(--input-bg)", color: "var(--text-secondary)" }}
                  >
                    <p>
                      <strong style={{ color: "var(--text-primary)" }}>Last successful sync:</strong>{" "}
                      {storageStats?.lastSyncedAt
                        ? new Date(storageStats.lastSyncedAt).toLocaleString()
                        : "Not synced yet"}
                    </p>
                    <p>
                      <strong style={{ color: "var(--text-primary)" }}>Background Sync API:</strong>{" "}
                      {storageStats?.backgroundSyncSupported
                        ? "Supported in this browser"
                        : "Not supported — Nodus uses reliable foreground sync fallback"}
                    </p>
                    <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                      Note: Browser IndexedDB is scoped per account but is not hardware-backed encrypted storage. Avoid storing sensitive secrets in browsers on shared devices.
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-2.5 pt-1">
                    {(storageStats?.failedSyncCount ?? 0) > 0 && (
                      <Button
                        variant="glass"
                        size="sm"
                        onClick={async () => {
                          setStorageBusy(true);
                          await retryFailedAll();
                          await loadStorageStats();
                          setStorageBusy(false);
                          toast.success("Retried eligible failed messages.");
                        }}
                      >
                        Retry failed syncs
                      </Button>
                    )}
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={async () => {
                        setStorageBusy(true);
                        await clearCacheSafely();
                        await loadStorageStats();
                        setStorageBusy(false);
                        toast.success(
                          "Cleared cached messages. Pending outbox items and server history were preserved."
                        );
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Clear local cache safely
                    </Button>
                  </div>
                </>
              )}
            </div>
          )}

          {tab === "connectivity" && (
            <div className="space-y-4">
              <div>
                <h2 className="font-display text-lg font-bold">Nearby &amp; Mesh Relay</h2>
                <p className="text-xs mt-0.5 leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  Browser sandboxes support WebRTC Data Channels (Phase 4) but do not allow background Bluetooth or Wi-Fi Direct mesh relays. Native mobile support arrives in Phase 5–6.
                </p>
              </div>
              <div
                className="flex items-center justify-between gap-4 rounded-xl border border-[var(--glass-border)] p-4"
                style={{ background: "var(--input-bg)" }}
              >
                <div>
                  <p className="text-sm font-medium">Allow nearby discovery (opt-in)</p>
                  <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                    Let paired/nearby devices discover this device when Nearby mode is open.
                  </p>
                </div>
                <Switch
                  disabled={!user}
                  checked={settings?.allowNearbyDiscovery ?? false}
                  label="Allow nearby discovery"
                  onCheckedChange={(v) => void persistSetting({ allowNearbyDiscovery: v })}
                />
              </div>
              <div
                className="flex items-center justify-between gap-4 rounded-xl border border-[var(--glass-border)] p-4"
                style={{ background: "var(--input-bg)" }}
              >
                <div>
                  <p className="text-sm font-medium">Allow encrypted mesh relay (opt-in)</p>
                  <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                    Relay sealed, unreadable envelopes for other Nodus users within storage/bandwidth quotas.
                  </p>
                </div>
                <Switch
                  disabled={!user}
                  checked={settings?.allowMeshRelay ?? false}
                  label="Allow encrypted mesh relay"
                  onCheckedChange={(v) => void persistSetting({ allowMeshRelay: v })}
                />
              </div>
            </div>
          )}

          {tab === "ai" && (
            <div className="space-y-4">
              <div>
                <h2 className="font-display text-lg font-bold">AI Privacy &amp; Consent</h2>
                <p className="text-xs mt-0.5 leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  Nodus never sends private encrypted conversations to external AI services without your explicit opt-in consent.
                </p>
              </div>
              <div
                className="flex items-center justify-between gap-4 rounded-xl border border-[var(--glass-border)] p-4"
                style={{ background: "var(--input-bg)" }}
              >
                <div>
                  <p className="text-sm font-medium">Allow explicit external AI actions (Phase 9)</p>
                  <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                    Defaults to OFF. Required before optional summaries or translations may send selected text.
                  </p>
                </div>
                <Switch
                  disabled={!user}
                  checked={settings?.aiExternalConsent ?? false}
                  label="Allow external AI consent"
                  onCheckedChange={(v) => void persistSetting({ aiExternalConsent: v })}
                />
              </div>
            </div>
          )}
        </GlassPanel>
      </div>
    </div>
  );
}

export default function SettingsPage() {
  return (
    <React.Suspense fallback={<GlassPanel className="h-96 animate-pulse" />}>
      <SettingsContent />
    </React.Suspense>
  );
}
