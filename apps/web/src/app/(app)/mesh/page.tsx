"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  HardDrive,
  Info,
  Network,
  RefreshCw,
  Route,
  ShieldCheck,
  ZapOff,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/components/auth/auth-provider";
import { ConfigurationNotice } from "@/components/layout/configuration-notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form-controls";
import { GlassPanel } from "@/components/ui/glass-panel";
import { apiRequest } from "@/lib/api-client";

interface RelayPreferences {
  enabled: boolean;
  relayOnlyWhenCharging: boolean;
  relayOnlyOnWifi: boolean;
  allowTextBundles: boolean;
  allowAttachmentBundles: boolean;
  maxStorageMb: number;
  maxDailyBandwidthMb: number;
  maxStoredBundles: number;
  maxSimultaneousPeers: number;
  maxTtlHours: number;
  maxHops: number;
  routingStrategy: "direct_delivery" | "epidemic" | "spray_and_wait" | "adaptive";
}

interface MeshDiagnostics {
  activeRelayBundles: number;
  totalForwardedEvents: number;
  totalDeliveredAcks: number;
  totalRelayBytes: number;
  lastForwardAt: string | null;
}

interface RouteResponse {
  messageId: string;
  events: Array<{
    id: string;
    eventType: string;
    fromDeviceTag: string | null;
    toDeviceTag: string | null;
    hopIndex: number;
    transport: string;
    reason: string | null;
    recordedAt: string;
  }>;
  acknowledgements: Array<{
    ackId: string;
    ackType: string;
    fromDeviceTag: string;
    recordedAt: string;
  }>;
  note: string;
}

const DEFAULT_PREFS: RelayPreferences = {
  enabled: false,
  relayOnlyWhenCharging: false,
  relayOnlyOnWifi: true,
  allowTextBundles: true,
  allowAttachmentBundles: false,
  maxStorageMb: 50,
  maxDailyBandwidthMb: 100,
  maxStoredBundles: 500,
  maxSimultaneousPeers: 6,
  maxTtlHours: 24,
  maxHops: 5,
  routingStrategy: "adaptive",
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function MeshPage() {
  const { configured, session, activeDevice } = useAuth();
  const [prefs, setPrefs] = useState<RelayPreferences>(DEFAULT_PREFS);
  const [diagnostics, setDiagnostics] = useState<MeshDiagnostics>({
    activeRelayBundles: 0,
    totalForwardedEvents: 0,
    totalDeliveredAcks: 0,
    totalRelayBytes: 0,
    lastForwardAt: null,
  });
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [messageIdQuery, setMessageIdQuery] = useState("");
  const [routeResult, setRouteResult] = useState<RouteResponse | null>(null);
  const [routeLoading, setRouteLoading] = useState(false);

  const loadData = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const [pRes, dRes] = await Promise.all([
        apiRequest<{ preferences: RelayPreferences }>("/api/v1/mesh/preferences", {
          token: session.access_token,
        }),
        apiRequest<{ diagnostics: MeshDiagnostics }>("/api/v1/mesh/diagnostics", {
          token: session.access_token,
        }),
      ]);
      setPrefs(pRes.preferences);
      setDiagnostics(dRes.diagnostics);
    } catch {
      // Migration 0006 may not be applied yet — keep honest defaults
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const updatePrefs = async (patch: Partial<RelayPreferences>) => {
    if (!session) {
      toast.error("Sign in to update relay preferences.");
      return;
    }
    const next = { ...prefs, ...patch };
    setPrefs(next);
    setSaving(true);
    try {
      const res = await apiRequest<{ preferences: RelayPreferences }>("/api/v1/mesh/preferences", {
        method: "PATCH",
        token: session.access_token,
        body: patch,
      });
      setPrefs(res.preferences);
      toast.success(
        patch.enabled === false
          ? "Mesh relay stopped immediately."
          : "Mesh relay settings saved."
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save relay preferences.");
    } finally {
      setSaving(false);
    }
  };

  const lookupRoute = async () => {
    const trimmed = messageIdQuery.trim();
    if (!trimmed || !session) return;
    setRouteLoading(true);
    try {
      const data = await apiRequest<RouteResponse>(
        `/api/v1/mesh/messages/${encodeURIComponent(trimmed)}/route`,
        { token: session.access_token }
      );
      setRouteResult(data);
    } catch (err) {
      setRouteResult(null);
      toast.error(err instanceof Error ? err.message : "Invalid message ID or route unavailable.");
    } finally {
      setRouteLoading(false);
    }
  };

  const quotaBytes = Math.max(1, prefs.maxStorageMb * 1024 * 1024);
  const usedPercent = Math.min(100, Math.round((diagnostics.totalRelayBytes / quotaBytes) * 100));

  return (
    <div className="space-y-4">
      {!configured && <ConfigurationNotice />}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold flex items-center gap-2">
            <Network className="h-6 w-6" style={{ color: "var(--accent-400)" }} />
            Mesh Relay Network
          </h1>
          <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
            Opt-in, zero-plaintext multi-hop store-and-forward bundles under one unified inbox.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="glass" size="sm" onClick={() => void loadData()} disabled={loading}>
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          {prefs.enabled && (
            <Button
              variant="danger"
              size="sm"
              onClick={() => void updatePrefs({ enabled: false })}
              disabled={saving}
            >
              <ZapOff className="h-4 w-4" />
              Stop Relay Now
            </Button>
          )}
        </div>
      </div>

      {/* Honest Platform Background Notice */}
      <GlassPanel className="flex items-start gap-3 p-4">
        <Info className="h-5 w-5 shrink-0 mt-0.5" style={{ color: "var(--accent-400)" }} />
        <div className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
          <strong style={{ color: "var(--text-primary)" }}>How relaying works:</strong>{" "}
          Relay participation is <strong>disabled by default</strong>. When opted in, your device forwards strictly encrypted (ECDH-P256 + AES-256-GCM) bundles without ever being able to read message content. Web browsers only relay while the tab is open and active (no silent background relay after closing). Relay storage never marks a message as <em>Delivered</em> — only the recipient&apos;s <code>RECIPIENT_PERSISTED</code> ACK does.
        </div>
      </GlassPanel>

      {/* Diagnostics Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <GlassPanel className="p-4">
          <p className="text-xs font-medium" style={{ color: "var(--text-muted)" }}>Relay Status</p>
          <p className="mt-1 text-lg font-bold" style={{ color: prefs.enabled ? "var(--color-success)" : "var(--text-secondary)" }}>
            {prefs.enabled ? "Active (Opt-In)" : "Disabled"}
          </p>
          <p className="mt-0.5 text-[11px]" style={{ color: "var(--text-muted)" }}>
            Strategy: {prefs.routingStrategy.replaceAll("_", " ")}
          </p>
        </GlassPanel>

        <GlassPanel className="p-4">
          <p className="text-xs font-medium" style={{ color: "var(--text-muted)" }}>Stored Encrypted Bundles</p>
          <p className="mt-1 text-2xl font-bold">{diagnostics.activeRelayBundles}</p>
          <p className="mt-0.5 text-[11px]" style={{ color: "var(--text-muted)" }}>
            Cap: {prefs.maxStoredBundles} bundles
          </p>
        </GlassPanel>

        <GlassPanel className="p-4">
          <p className="text-xs font-medium" style={{ color: "var(--text-muted)" }}>Forwarding Events</p>
          <p className="mt-1 text-2xl font-bold">{diagnostics.totalForwardedEvents}</p>
          <p className="mt-0.5 text-[11px]" style={{ color: "var(--text-muted)" }}>
            {diagnostics.lastForwardAt
              ? `Last: ${new Date(diagnostics.lastForwardAt).toLocaleTimeString()}`
              : "No forwarding yet"}
          </p>
        </GlassPanel>

        <GlassPanel className="p-4">
          <p className="text-xs font-medium" style={{ color: "var(--text-muted)" }}>Recipient Delivered ACKs</p>
          <p className="mt-1 text-2xl font-bold">{diagnostics.totalDeliveredAcks}</p>
          <p className="mt-0.5 text-[11px]" style={{ color: "var(--text-muted)" }}>
            Verified RECIPIENT_PERSISTED
          </p>
        </GlassPanel>
      </div>

      <div className="grid gap-4 lg:grid-cols-12">
        {/* Relay Consent & Resource Controls */}
        <GlassPanel className="p-5 space-y-4 lg:col-span-7">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold flex items-center gap-2">
                <ShieldCheck className="h-4 w-4" style={{ color: "var(--accent-400)" }} />
                Relay Consent & Resource Limits
              </h2>
              <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                Your own unsent outgoing messages are never evicted for third-party bundles.
              </p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold">
              <input
                type="checkbox"
                checked={prefs.enabled}
                onChange={(e) => void updatePrefs({ enabled: e.target.checked })}
                className="h-4 w-4 accent-[var(--accent-500)]"
              />
              Enable Mesh Relay
            </label>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 text-xs">
            <label className="flex items-center justify-between rounded-xl border p-3" style={{ borderColor: "var(--glass-border)", background: "var(--input-bg)" }}>
              <span>Relay only on Wi-Fi</span>
              <input
                type="checkbox"
                checked={prefs.relayOnlyOnWifi}
                onChange={(e) => void updatePrefs({ relayOnlyOnWifi: e.target.checked })}
              />
            </label>
            <label className="flex items-center justify-between rounded-xl border p-3" style={{ borderColor: "var(--glass-border)", background: "var(--input-bg)" }}>
              <span>Relay only when charging</span>
              <input
                type="checkbox"
                checked={prefs.relayOnlyWhenCharging}
                onChange={(e) => void updatePrefs({ relayOnlyWhenCharging: e.target.checked })}
              />
            </label>
            <label className="flex items-center justify-between rounded-xl border p-3" style={{ borderColor: "var(--glass-border)", background: "var(--input-bg)" }}>
              <span>Allow encrypted text bundles</span>
              <input
                type="checkbox"
                checked={prefs.allowTextBundles}
                onChange={(e) => void updatePrefs({ allowTextBundles: e.target.checked })}
              />
            </label>
            <label className="flex items-center justify-between rounded-xl border p-3" style={{ borderColor: "var(--glass-border)", background: "var(--input-bg)" }}>
              <span>Allow attachment bundles</span>
              <input
                type="checkbox"
                checked={prefs.allowAttachmentBundles}
                onChange={(e) => void updatePrefs({ allowAttachmentBundles: e.target.checked })}
              />
            </label>
          </div>

          <div className="grid gap-3 sm:grid-cols-3 text-xs">
            <label className="space-y-1">
              <span style={{ color: "var(--text-muted)" }}>Max Storage (MB)</span>
              <Input
                type="number"
                min={0}
                max={500}
                value={prefs.maxStorageMb}
                onChange={(e) => setPrefs((p) => ({ ...p, maxStorageMb: Number(e.target.value) || 0 }))}
                onBlur={() => void updatePrefs({ maxStorageMb: prefs.maxStorageMb })}
              />
            </label>
            <label className="space-y-1">
              <span style={{ color: "var(--text-muted)" }}>Max Daily Bandwidth (MB)</span>
              <Input
                type="number"
                min={0}
                max={1024}
                value={prefs.maxDailyBandwidthMb}
                onChange={(e) => setPrefs((p) => ({ ...p, maxDailyBandwidthMb: Number(e.target.value) || 0 }))}
                onBlur={() => void updatePrefs({ maxDailyBandwidthMb: prefs.maxDailyBandwidthMb })}
              />
            </label>
            <label className="space-y-1">
              <span style={{ color: "var(--text-muted)" }}>Max Hops (1–10)</span>
              <Input
                type="number"
                min={1}
                max={10}
                value={prefs.maxHops}
                onChange={(e) => setPrefs((p) => ({ ...p, maxHops: Math.min(10, Math.max(1, Number(e.target.value) || 1)) }))}
                onBlur={() => void updatePrefs({ maxHops: prefs.maxHops })}
              />
            </label>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 text-xs">
            <label className="space-y-1">
              <span style={{ color: "var(--text-muted)" }}>Max Bundle Lifetime (Hours)</span>
              <Input
                type="number"
                min={1}
                max={72}
                value={prefs.maxTtlHours}
                onChange={(e) => setPrefs((p) => ({ ...p, maxTtlHours: Math.min(72, Math.max(1, Number(e.target.value) || 1)) }))}
                onBlur={() => void updatePrefs({ maxTtlHours: prefs.maxTtlHours })}
              />
            </label>
            <label className="space-y-1">
              <span style={{ color: "var(--text-muted)" }}>Routing Strategy</span>
              <select
                value={prefs.routingStrategy}
                onChange={(e) =>
                  void updatePrefs({
                    routingStrategy: e.target.value as RelayPreferences["routingStrategy"],
                  })
                }
                className="w-full rounded-xl border px-3 py-2 text-xs"
                style={{ background: "var(--input-bg)", borderColor: "var(--glass-border)", color: "var(--text-primary)" }}
              >
                <option value="adaptive">Adaptive (Direct → Spray-and-Wait)</option>
                <option value="spray_and_wait">Binary Spray-and-Wait</option>
                <option value="epidemic">Epidemic (Bounded Flood)</option>
                <option value="direct_delivery">Direct Delivery Only</option>
              </select>
            </label>
          </div>

          <div className="space-y-1.5 pt-1">
            <div className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-1.5" style={{ color: "var(--text-secondary)" }}>
                <HardDrive className="h-3.5 w-3.5" /> Relay Storage Usage
              </span>
              <span style={{ color: "var(--text-muted)" }}>
                {formatBytes(diagnostics.totalRelayBytes)} / {prefs.maxStorageMb} MB ({usedPercent}%)
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full" style={{ background: "var(--input-bg)" }}>
              <div
                className="h-full rounded-full transition-all"
                style={{
                  width: `${usedPercent}%`,
                  background: usedPercent > 85 ? "var(--color-danger)" : "var(--accent-500)",
                }}
              />
            </div>
          </div>
        </GlassPanel>

        {/* Honest Live Topology View */}
        <GlassPanel className="p-5 space-y-3 lg:col-span-5">
          <h2 className="font-display text-base font-semibold flex items-center gap-2">
            <Activity className="h-4 w-4" style={{ color: "var(--tx-mesh)" }} />
            Local Mesh Topology
          </h2>
          <p className="text-xs" style={{ color: "var(--text-muted)" }}>
            Displays only real connected anonymous peers — never simulated nodes.
          </p>
          <div
            className="flex h-56 items-center justify-center rounded-2xl border"
            style={{ borderColor: "var(--glass-border)", background: "var(--input-bg)" }}
          >
            <svg viewBox="0 0 280 180" className="h-full w-full" role="img" aria-label="Local mesh topology graph">
              <circle cx="140" cy="90" r="56" fill="none" stroke="var(--glass-border)" strokeDasharray="4 4" />
              <circle cx="140" cy="90" r="24" fill="color-mix(in srgb, var(--accent-500) 20%, transparent)" stroke="var(--accent-500)" strokeWidth="2" />
              <text x="140" y="94" textAnchor="middle" fill="var(--text-primary)" fontSize="10" fontWeight="700">
                THIS NODE
              </text>
              <text x="140" y="162" textAnchor="middle" fill="var(--text-muted)" fontSize="10">
                {activeDevice ? `${activeDevice.deviceName} · ` : ""}0 direct mesh peers connected
              </text>
            </svg>
          </div>
          <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
            Connect nearby peers via <strong>Nearby → QR Pair</strong> or use the mobile development build for Bluetooth / Wi-Fi Direct multi-hop relays.
          </p>
        </GlassPanel>
      </div>

      {/* Real Message Route Details Lookup */}
      <GlassPanel className="p-5 space-y-3">
        <h2 className="font-display text-base font-semibold flex items-center gap-2">
          <Route className="h-4 w-4" style={{ color: "var(--accent-400)" }} />
          Message Route History
        </h2>
        <div className="flex flex-wrap gap-2">
          <Input
            placeholder="Enter original message ID (UUID)..."
            value={messageIdQuery}
            onChange={(e) => setMessageIdQuery(e.target.value)}
            className="max-w-md"
          />
          <Button onClick={() => void lookupRoute()} disabled={routeLoading || !messageIdQuery.trim()}>
            {routeLoading ? "Loading..." : "Inspect Route"}
          </Button>
        </div>

        {routeResult && (
          <div className="space-y-2 rounded-xl border p-3 text-xs" style={{ borderColor: "var(--glass-border)", background: "var(--input-bg)" }}>
            <p style={{ color: "var(--text-muted)" }}>{routeResult.note}</p>
            <div className="grid gap-3 md:grid-cols-2">
              <div>
                <p className="font-semibold mb-1">Recorded Forwarding Events ({routeResult.events.length})</p>
                {routeResult.events.length === 0 ? (
                  <p style={{ color: "var(--text-muted)" }}>No recorded mesh forwarding events for this message.</p>
                ) : (
                  <ul className="space-y-1">
                    {routeResult.events.map((ev) => (
                      <li key={ev.id} className="font-mono text-[11px]">
                        Hop {ev.hopIndex}: {ev.eventType} ({ev.fromDeviceTag ?? "local"} → {ev.toDeviceTag ?? "cloud"})
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div>
                <p className="font-semibold mb-1">Acknowledgements ({routeResult.acknowledgements.length})</p>
                {routeResult.acknowledgements.length === 0 ? (
                  <p style={{ color: "var(--text-muted)" }}>No mesh acknowledgements returned yet.</p>
                ) : (
                  <ul className="space-y-1">
                    {routeResult.acknowledgements.map((a) => (
                      <li key={a.ackId} className="font-mono text-[11px]">
                        {a.ackType} · from {a.fromDeviceTag}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        )}
      </GlassPanel>
    </div>
  );
}
