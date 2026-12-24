"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Download,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import type {
  DataExportJobRecord,
  DeviceRecord,
  SecurityAlertRecord,
  SecurityEventRecord,
  SecurityOverviewResponse,
} from "@nodus/shared-types";
import { useAuth } from "@/components/auth/auth-provider";
import { ConfigurationNotice } from "@/components/layout/configuration-notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form-controls";
import { GlassPanel } from "@/components/ui/glass-panel";
import { apiRequest } from "@/lib/api-client";

export default function SecurityPage() {
  const { configured, session } = useAuth();
  const [overview, setOverview] = useState<SecurityOverviewResponse | null>(null);
  const [devices, setDevices] = useState<DeviceRecord[]>([]);
  const [events, setEvents] = useState<SecurityEventRecord[]>([]);
  const [alerts, setAlerts] = useState<SecurityAlertRecord[]>([]);
  const [exports, setExports] = useState<DataExportJobRecord[]>([]);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [passkeySupported, setPasskeySupported] = useState(false);
  const [deletePhrase, setDeletePhrase] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setPasskeySupported(typeof window !== "undefined" && "PublicKeyCredential" in window);
  }, []);

  const loadData = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const [ov, dev, ev, al, ex] = await Promise.all([
        apiRequest<SecurityOverviewResponse>("/api/v1/security/overview", { token: session.access_token }),
        apiRequest<{ devices: DeviceRecord[] }>("/api/v1/devices", { token: session.access_token }),
        apiRequest<{ events: SecurityEventRecord[] }>("/api/v1/security/events", { token: session.access_token }),
        apiRequest<{ alerts: SecurityAlertRecord[] }>("/api/v1/security/alerts", { token: session.access_token }),
        apiRequest<{ jobs: DataExportJobRecord[] }>("/api/v1/security/privacy/export", { token: session.access_token }),
      ]);
      setOverview(ov);
      setDevices(dev.devices);
      setEvents(ev.events);
      setAlerts(al.alerts);
      setExports(ex.jobs);
    } catch {
      // Migration 0010 may not be applied yet
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handlePasskeyChallenge = async () => {
    if (!session) return;
    try {
      const res = await apiRequest<{ challenge: string; note: string }>("/api/v1/security/passkeys/challenge", {
        method: "POST",
        token: session.access_token,
        body: { purpose: "register", label: "Browser Passkey" },
      });
      toast.info(`WebAuthn challenge issued (${res.challenge.slice(0, 8)}…). ${res.note}`);
      void loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not issue passkey challenge.");
    }
  };

  const handleRegenCodes = async () => {
    if (!session) return;
    try {
      const res = await apiRequest<{ codes: string[]; warning: string }>(
        "/api/v1/security/recovery-codes/regenerate",
        { method: "POST", token: session.access_token }
      );
      setRecoveryCodes(res.codes);
      toast.success("Generated 10 single-use recovery codes. Save them now!");
      void loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not generate recovery codes.");
    }
  };

  const handleExport = async () => {
    if (!session) return;
    try {
      await apiRequest("/api/v1/security/privacy/export", { method: "POST", token: session.access_token });
      toast.success("Data export request queued (expires in 48h).");
      void loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Export failed.");
    }
  };

  const handleDeleteAccount = async () => {
    if (!session) return;
    try {
      const res = await apiRequest<{ disclosure: string }>("/api/v1/security/privacy/delete-account", {
        method: "POST",
        token: session.access_token,
        body: { confirmationPhrase: deletePhrase },
      });
      setDeletePhrase("");
      toast.warning(res.disclosure);
      void loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Type 'DELETE MY ACCOUNT' exactly.");
    }
  };

  return (
    <div className="space-y-4">
      {!configured && <ConfigurationNotice />}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold flex items-center gap-2">
            <ShieldCheck className="h-6 w-6" style={{ color: "var(--accent-400)" }} />
            Trust & Security Centre
          </h1>
          <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
            Account protection, honest encryption audit, device revocation, data export & privacy controls.
          </p>
        </div>
        <Button variant="glass" size="sm" onClick={() => void loadData()} disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Refresh
        </Button>
      </div>

      {overview && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <GlassPanel className="p-4">
            <p className="text-xs" style={{ color: "var(--text-muted)" }}>Account Status</p>
            <p className="mt-1 text-lg font-bold" style={{ color: overview.statusLabel === "Needs attention" ? "var(--color-warning)" : "var(--color-success)" }}>
              {overview.statusLabel}
            </p>
          </GlassPanel>
          <GlassPanel className="p-4">
            <p className="text-xs" style={{ color: "var(--text-muted)" }}>Passkeys</p>
            <p className="mt-1 text-2xl font-bold">{overview.passkeyCount}</p>
          </GlassPanel>
          <GlassPanel className="p-4">
            <p className="text-xs" style={{ color: "var(--text-muted)" }}>Recovery Codes Left</p>
            <p className="mt-1 text-2xl font-bold">{overview.recoveryCodesRemaining}</p>
          </GlassPanel>
          <GlassPanel className="p-4">
            <p className="text-xs" style={{ color: "var(--text-muted)" }}>Active Devices</p>
            <p className="mt-1 text-2xl font-bold">{overview.activeDeviceCount}</p>
          </GlassPanel>
        </div>
      )}

      {/* Honest Encryption Surface Matrix */}
      <GlassPanel className="p-5 space-y-3">
        <h2 className="font-display text-base font-semibold flex items-center gap-2">
          <Lock className="h-4 w-4" style={{ color: "var(--accent-400)" }} />
          Verified Encryption Status Matrix
        </h2>
        <div className="grid gap-2 sm:grid-cols-2 text-xs">
          {(overview?.encryptionMatrix ?? []).map((row) => (
            <div key={row.surface} className="rounded-xl border p-3 space-y-1" style={{ borderColor: "var(--glass-border)", background: "var(--input-bg)" }}>
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold">{row.surface}</span>
                <span
                  className="rounded-full px-2 py-0.5 text-[10px] font-bold uppercase"
                  style={{
                    color: row.status === "protected" ? "var(--color-success)" : "var(--color-warning)",
                    background: "color-mix(in srgb, currentColor 14%, transparent)",
                  }}
                >
                  {row.status}
                </span>
              </div>
              <p className="font-mono text-[11px]" style={{ color: "var(--accent-400)" }}>{row.protocol}</p>
              <p style={{ color: "var(--text-muted)" }}>{row.note}</p>
            </div>
          ))}
        </div>
        {overview && (
          <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>{overview.standardsNote}</p>
        )}
      </GlassPanel>

      <div className="grid gap-4 lg:grid-cols-12">
        {/* Passkeys & Recovery Codes */}
        <GlassPanel className="p-5 space-y-3 lg:col-span-6">
          <h2 className="font-display text-base font-semibold flex items-center gap-2">
            <KeyRound className="h-4 w-4" style={{ color: "var(--accent-400)" }} />
            Passkeys & Recovery Codes
          </h2>
          <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
            Browser WebAuthn support: <strong>{passkeySupported ? "Supported" : "Not supported"}</strong>. Private credentials stay strictly inside your device authenticator.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => void handlePasskeyChallenge()} disabled={!passkeySupported}>
              Issue Passkey Challenge
            </Button>
            <Button size="sm" variant="glass" onClick={() => void handleRegenCodes()}>
              Regenerate 10 Recovery Codes
            </Button>
          </div>
          {recoveryCodes && (
            <div className="rounded-xl border p-3 text-xs space-y-2" style={{ borderColor: "var(--color-warning)", background: "var(--input-bg)" }}>
              <p className="font-semibold text-amber-400 flex items-center gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5" /> Save these single-use codes now (never shown again):
              </p>
              <div className="grid grid-cols-2 gap-1.5 font-mono">
                {recoveryCodes.map((c) => <span key={c}>{c}</span>)}
              </div>
            </div>
          )}
        </GlassPanel>

        {/* Registered Devices */}
        <GlassPanel className="p-5 space-y-3 lg:col-span-6">
          <h2 className="font-display text-base font-semibold flex items-center gap-2">
            <Smartphone className="h-4 w-4" style={{ color: "var(--accent-400)" }} />
            Trusted Devices ({devices.length})
          </h2>
          <div className="space-y-2 text-xs">
            {devices.map((d) => (
              <div key={d.id} className="flex items-center justify-between gap-2 rounded-xl border p-3" style={{ borderColor: "var(--glass-border)", background: "var(--input-bg)" }}>
                <div>
                  <p className="font-semibold">{d.deviceName}</p>
                  <p style={{ color: "var(--text-muted)" }}>{d.platform} · Last active {new Date(d.lastActiveAt).toLocaleString()}</p>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    if (!session) return;
                    await apiRequest(`/api/v1/devices/${d.id}`, { method: "DELETE", token: session.access_token });
                    toast.success("Device revoked.");
                    void loadData();
                  }}
                  className="text-red-400 hover:underline cursor-pointer"
                >
                  Revoke
                </button>
              </div>
            ))}
          </div>
        </GlassPanel>
      </div>

      {/* Data Export & Account Deletion */}
      <div className="grid gap-4 lg:grid-cols-12">
        <GlassPanel className="p-5 space-y-3 lg:col-span-6 text-xs">
          <h2 className="font-display text-base font-semibold flex items-center gap-2">
            <Download className="h-4 w-4" style={{ color: "var(--accent-400)" }} />
            Data Access & Export
          </h2>
          <p style={{ color: "var(--text-secondary)" }}>
            Request an authenticated, expiring (48h) archive of your profile, settings, devices, and security activity. Never includes other users&apos; private messages.
          </p>
          <Button size="sm" variant="glass" onClick={() => void handleExport()}>
            Request Data Export
          </Button>
          {exports.length > 0 && (
            <p style={{ color: "var(--text-muted)" }}>Latest request: {exports[0]!.status} · Expires {new Date(exports[0]!.expiresAt).toLocaleString()}</p>
          )}
        </GlassPanel>

        <GlassPanel className="p-5 space-y-3 lg:col-span-6 text-xs">
          <h2 className="font-display text-base font-semibold flex items-center gap-2 text-red-400">
            <Trash2 className="h-4 w-4" />
            Account Deletion
          </h2>
          <p style={{ color: "var(--text-secondary)" }}>
            Schedules deletion after a 7-day grace period. Messages already delivered to other participants&apos; devices cannot be erased from their local storage.
          </p>
          <div className="flex gap-2">
            <Input
              placeholder="Type DELETE MY ACCOUNT"
              value={deletePhrase}
              onChange={(e) => setDeletePhrase(e.target.value)}
            />
            <Button
              size="sm"
              variant="danger"
              disabled={deletePhrase !== "DELETE MY ACCOUNT"}
              onClick={() => void handleDeleteAccount()}
            >
              Schedule
            </Button>
          </div>
        </GlassPanel>
      </div>

      {/* Alerts & Events */}
      <GlassPanel className="p-5 space-y-3 text-xs">
        <h2 className="font-display text-base font-semibold">Recent Security Activity ({events.length})</h2>
        {alerts.filter((a) => !a.acknowledgedAt).length > 0 && (
          <div className="space-y-2">
            {alerts.filter((a) => !a.acknowledgedAt).map((a) => (
              <div key={a.id} className="flex items-center justify-between rounded-xl border p-2.5" style={{ borderColor: "var(--color-warning)", background: "var(--input-bg)" }}>
                <span>{a.message}</span>
                <Button size="sm" variant="glass" onClick={async () => {
                  if (!session) return;
                  await apiRequest(`/api/v1/security/alerts/${a.id}/ack`, { method: "POST", token: session.access_token });
                  void loadData();
                }}>Dismiss</Button>
              </div>
            ))}
          </div>
        )}
        {events.length === 0 ? (
          <p style={{ color: "var(--text-muted)" }}>No recorded security events yet.</p>
        ) : (
          <ul className="space-y-1">
            {events.slice(0, 12).map((ev) => (
              <li key={ev.id} className="flex items-center justify-between border-b py-1" style={{ borderColor: "var(--glass-border)" }}>
                <span><strong>{ev.eventType}</strong> — {ev.summary}</span>
                <span style={{ color: "var(--text-muted)" }}>{new Date(ev.createdAt).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        )}
      </GlassPanel>
    </div>
  );
}
