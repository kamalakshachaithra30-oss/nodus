"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  History,
  Link2,
  QrCode,
  Radio,
  ShieldCheck,
  Trash2,
  Unlink,
  Wifi,
} from "lucide-react";
import { toast } from "sonner";
import type {
  PairedDeviceRecord,
  PairingRequestRecord,
  PeerConnectionSessionRecord,
  QrPairingPayload,
} from "@nodus/shared-types";
import { useAuth } from "@/components/auth/auth-provider";
import { ConfigurationNotice } from "@/components/layout/configuration-notice";
import { QrDisplay, QrScannerInput } from "@/components/nearby/qr-tools";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/form-controls";
import { GlassPanel } from "@/components/ui/glass-panel";
import { EmptyState, TransportPill } from "@/components/ui/status";
import { apiRequest } from "@/lib/api-client";
import {
  detectDeviceName,
  detectPlatform,
  getOrCreateDeviceId,
} from "@/lib/device";
import { useNearby } from "@/lib/nearby/nearby-provider";
import {
  createSignedQrPayload,
  markNonceConsumed,
  verifyAndDecodeQrPayload,
} from "@/lib/nearby/qr-codec";

type NearbyTab = "active" | "pair" | "trusted" | "history";

export default function NearbyPage() {
  const { configured, user, session, settings, setSettings } = useAuth();
  const {
    identity,
    pairedDevices,
    activePeers,
    connectToPeer,
    disconnectPeer,
    refreshPairedDevices,
    createOfflineOffer,
    acceptOfflineOffer,
    completeOfflineAnswer,
  } = useNearby();

  const token = session?.access_token ?? null;
  const [tab, setTab] = useState<NearbyTab>("active");
  const [sessions, setSessions] = useState<PeerConnectionSessionRecord[]>([]);
  const [pairMode, setPairMode] = useState<"online" | "offline">("online");

  // Online-assisted QR invite state
  const [onlineQr, setOnlineQr] = useState<{ chunks: string[]; encoded: string; expiresAt: string } | null>(null);
  const [pendingApproval, setPendingApproval] = useState<QrPairingPayload | null>(null);

  // Offline-assisted QR SDP state
  const [offlineOfferQr, setOfflineOfferQr] = useState<{ chunks: string[]; encoded: string } | null>(null);
  const [offlineAnswerQr, setOfflineAnswerQr] = useState<{ chunks: string[]; encoded: string } | null>(null);
  const [offlinePeerUserId, setOfflinePeerUserId] = useState<string>("offline-peer");
  const [busy, setBusy] = useState(false);

  const loadHistory = useCallback(async () => {
    if (!token) return;
    try {
      const res = await apiRequest<{ sessions: PeerConnectionSessionRecord[] }>(
        "/api/v1/nearby/sessions",
        { token }
      );
      setSessions(res.sessions);
    } catch {
      // Offline
    }
  }, [token]);

  useEffect(() => {
    if (tab === "history") void loadHistory();
  }, [tab, loadHistory]);

  const generateOnlineInvite = async () => {
    if (!token || !user || !identity) {
      toast.error("Sign in online first to generate an online-assisted pairing invitation.");
      return;
    }
    setBusy(true);
    try {
      const deviceId = getOrCreateDeviceId();
      const res = await apiRequest<{ request: PairingRequestRecord }>(
        "/api/v1/nearby/pairing-requests",
        {
          method: "POST",
          token,
          body: {
            deviceId,
            deviceName: detectDeviceName(),
            publicKeySpki: identity.publicKeySpki || undefined,
            safetyFingerprint: identity.safetyFingerprint,
            ttlSeconds: 300,
          },
        }
      );

      const qr = await createSignedQrPayload({
        mode: "online",
        pairingId: res.request.id,
        nonce: res.request.nonce,
        userId: user.id,
        deviceId,
        deviceName: detectDeviceName(),
        platform: detectPlatform(),
        publicKeySpki: identity.publicKeySpki || undefined,
        fingerprint: identity.safetyFingerprint,
        expiresAtMs: new Date(res.request.expiresAt).getTime(),
      });
      setOnlineQr({ chunks: qr.chunks, encoded: qr.encoded, expiresAt: res.request.expiresAt });
      toast.success("Temporary pairing QR created (expires in 5 min).");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create pairing invitation.");
    } finally {
      setBusy(false);
    }
  };

  const handleDecodedQr = async (encoded: string) => {
    const verified = await verifyAndDecodeQrPayload(encoded, { checkReplay: true });
    if (!verified.ok) {
      toast.error(verified.error);
      return;
    }
    const p = verified.payload;

    if (p.mode === "online") {
      setPendingApproval(p);
      toast.info("Invitation verified — review fingerprint before approving.");
      return;
    }

    if (p.mode === "offline_offer" && p.sdp) {
      if (!identity) return;
      setBusy(true);
      try {
        setOfflinePeerUserId(p.userId);
        const answerSdp = await acceptOfflineOffer(p.userId, p.deviceId, p.sdp);
        const qr = await createSignedQrPayload({
          mode: "offline_answer",
          nonce: crypto.randomUUID(),
          userId: user?.id ?? crypto.randomUUID(),
          deviceId: getOrCreateDeviceId(),
          deviceName: detectDeviceName(),
          platform: detectPlatform(),
          publicKeySpki: identity.publicKeySpki || undefined,
          fingerprint: identity.safetyFingerprint,
          sdp: answerSdp,
          expiresAtMs: Date.now() + 5 * 60_000,
        });
        markNonceConsumed(p.nonce, p.expiresAtMs);
        setOfflineAnswerQr({ chunks: qr.chunks, encoded: qr.encoded });
        toast.success("Offline answer ready! Show this QR back to the first device.");
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Failed to process offline offer.");
      } finally {
        setBusy(false);
      }
      return;
    }

    if (p.mode === "offline_answer" && p.sdp) {
      try {
        await completeOfflineAnswer(offlinePeerUserId, p.sdp);
        markNonceConsumed(p.nonce, p.expiresAtMs);
        toast.success("Offline answer applied — establishing direct WebRTC link!");
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Failed to complete offline pairing.");
      }
    }
  };

  const respondOnlinePairing = async (action: "approve" | "reject") => {
    if (!pendingApproval || !pendingApproval.pairingId || !token || !identity) return;
    setBusy(true);
    try {
      const res = await apiRequest<{
        request: PairingRequestRecord;
        pairedDevice: PairedDeviceRecord | null;
      }>(`/api/v1/nearby/pairing-requests/${pendingApproval.pairingId}/respond`, {
        method: "POST",
        token,
        body: {
          action,
          deviceId: getOrCreateDeviceId(),
          deviceName: detectDeviceName(),
          platform: detectPlatform(),
          publicKeySpki: identity.publicKeySpki || undefined,
          safetyFingerprint: identity.safetyFingerprint,
          nonce: pendingApproval.nonce,
        },
      });
      markNonceConsumed(pendingApproval.nonce, pendingApproval.expiresAtMs);
      setPendingApproval(null);
      if (action === "approve" && res.pairedDevice) {
        toast.success(`Trusted ${res.pairedDevice.peerDeviceName}! Establishing direct WebRTC...`);
        await refreshPairedDevices();
        await connectToPeer(
          res.pairedDevice.peerUserId,
          res.pairedDevice.peerDeviceId,
          res.request.id
        );
      } else {
        toast.info("Pairing request rejected.");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not respond to pairing request.");
    } finally {
      setBusy(false);
    }
  };

  const generateOfflineOfferQr = async () => {
    if (!identity) return;
    setBusy(true);
    try {
      const peerKey = "offline-peer";
      setOfflinePeerUserId(peerKey);
      const offerSdp = await createOfflineOffer(peerKey);
      const qr = await createSignedQrPayload({
        mode: "offline_offer",
        nonce: crypto.randomUUID(),
        userId: user?.id ?? crypto.randomUUID(),
        deviceId: getOrCreateDeviceId(),
        deviceName: detectDeviceName(),
        platform: detectPlatform(),
        publicKeySpki: identity.publicKeySpki || undefined,
        fingerprint: identity.safetyFingerprint,
        sdp: offerSdp,
        expiresAtMs: Date.now() + 5 * 60_000,
      });
      setOfflineOfferQr({ chunks: qr.chunks, encoded: qr.encoded });
      toast.success("Offline offer QR generated (zero server/STUN/TURN needed).");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not generate offline offer.");
    } finally {
      setBusy(false);
    }
  };

  const toggleNearbyAvailability = async (enabled: boolean) => {
    if (!token) {
      toast.info("Sign in to persist nearby availability.");
      return;
    }
    try {
      const res = await apiRequest<{ settings: typeof settings }>("/api/v1/settings", {
        method: "PATCH",
        token,
        body: { allowNearbyDiscovery: enabled },
      });
      if (res.settings) setSettings(res.settings);
      toast.success(enabled ? "Nearby availability enabled." : "Nearby availability disabled.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update setting.");
    }
  };

  const tabs: Array<{ id: NearbyTab; label: string; Icon: typeof Radio }> = [
    { id: "active", label: "Active & Nearby", Icon: Wifi },
    { id: "pair", label: "Pair via QR", Icon: QrCode },
    { id: "trusted", label: "Trusted Devices", Icon: ShieldCheck },
    { id: "history", label: "History", Icon: History },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight">Nearby Connections</h1>
          <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
            Pair trusted devices for direct WebRTC Data Channel delivery inside your existing chats.
          </p>
        </div>

        <GlassPanel className="flex items-center gap-3 px-4 py-2.5 self-start">
          <span className="text-xs font-medium">Nearby availability</span>
          <Switch
            checked={settings?.allowNearbyDiscovery ?? false}
            label="Toggle nearby availability"
            onCheckedChange={(v) => void toggleNearbyAvailability(v)}
          />
        </GlassPanel>
      </div>

      {!configured && <ConfigurationNotice />}

      {/* Honest Platform Capability Banner */}
      <GlassPanel className="p-4 text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
        <strong style={{ color: "var(--text-primary)" }}>Browser WebRTC Scope:</strong>{" "}
        Direct browser links use QR pairing + WebRTC Data Channels (same Wi-Fi/hotspot or STUN/TURN over internet). Browsers cannot perform automatic Bluetooth discovery or background mesh relaying — native Android/iOS radio networking arrives in Phase 5.
      </GlassPanel>

      {/* Sub-Tabs */}
      <GlassPanel className="p-1.5 inline-flex flex-wrap gap-1">
        {tabs.map(({ id, label, Icon }) => {
          const active = tab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              style={
                active
                  ? {
                      background: "color-mix(in srgb, var(--accent-500) 18%, var(--glass-surface-strong))",
                      color: "var(--text-primary)",
                    }
                  : { color: "var(--text-secondary)" }
              }
              className="inline-flex cursor-pointer items-center gap-2 rounded-xl px-4 py-2 text-xs font-medium transition-colors"
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{label}</span>
            </button>
          );
        })}
      </GlassPanel>

      {/* Device Identity Card */}
      {identity && (
        <GlassPanel className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-3 text-xs">
          <span style={{ color: "var(--text-secondary)" }}>
            This device safety fingerprint (ECDSA P-256 SHA-256):
          </span>
          <code className="font-mono font-semibold" style={{ color: "var(--accent-400)" }}>
            {identity.safetyFingerprint}
          </code>
        </GlassPanel>
      )}

      {/* Tab Body */}
      <GlassPanel variant="strong" className="p-5 sm:p-6 min-h-[360px]">
        {tab === "active" && (
          activePeers.length === 0 ? (
            <EmptyState
              icon={<Radio className="h-7 w-7" />}
              title="No active direct WebRTC connections"
              description="Direct links only appear when a paired, trusted device is genuinely connected. Nodus never simulates nearby peers."
              action={
                <Button size="sm" onClick={() => setTab("pair")}>
                  <QrCode className="h-4 w-4" />
                  Pair a device via QR
                </Button>
              }
            />
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2">
              {activePeers.map((p) => (
                <li
                  key={p.peerUserId}
                  className="rounded-xl border border-[var(--glass-border)] p-4 space-y-3"
                  style={{ background: "var(--input-bg)" }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-mono text-xs truncate">
                        {p.peerUserId}
                      </p>
                      <p className="text-[11px] capitalize" style={{ color: "var(--text-secondary)" }}>
                        {p.status} · {p.stats.candidateType ?? "negotiating"}
                      </p>
                    </div>
                    <TransportPill
                      mode={p.dataChannelOpen ? "nearby" : "offline"}
                      label={p.dataChannelOpen ? "Direct" : p.status}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px]" style={{ color: "var(--text-muted)" }}>
                    <span>RTT: {p.stats.rttMs != null ? `${p.stats.rttMs} ms` : "—"}</span>
                    <span>
                      TX {(p.stats.bytesSent / 1024).toFixed(1)} KB / RX {(p.stats.bytesReceived / 1024).toFixed(1)} KB
                    </span>
                  </div>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => disconnectPeer(p.peerUserId)}
                  >
                    <Unlink className="h-3.5 w-3.5" />
                    Disconnect
                  </Button>
                </li>
              ))}
            </ul>
          )
        )}

        {tab === "pair" && (
          <div className="space-y-6">
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant={pairMode === "online" ? "primary" : "glass"}
                onClick={() => setPairMode("online")}
              >
                Online-Assisted Pairing
              </Button>
              <Button
                size="sm"
                variant={pairMode === "offline" ? "primary" : "glass"}
                onClick={() => setPairMode("offline")}
              >
                Offline QR Exchange (No Server)
              </Button>
            </div>

            {pendingApproval && (
              <div
                className="rounded-2xl border p-4 space-y-3"
                style={{
                  borderColor: "var(--accent-500)",
                  background: "color-mix(in srgb, var(--accent-500) 10%, var(--input-bg))",
                }}
              >
                <p className="text-sm font-bold">Verify Device Before Approving</p>
                <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                  Device: <strong>{pendingApproval.deviceName}</strong> ({pendingApproval.platform})
                </p>
                <p className="font-mono text-xs" style={{ color: "var(--accent-400)" }}>
                  Fingerprint: {pendingApproval.fingerprint}
                </p>
                <div className="flex gap-2">
                  <Button size="sm" loading={busy} onClick={() => void respondOnlinePairing("approve")}>
                    Approve &amp; Pair
                  </Button>
                  <Button size="sm" variant="danger" loading={busy} onClick={() => void respondOnlinePairing("reject")}>
                    Reject
                  </Button>
                </div>
              </div>
            )}

            <div className="grid gap-6 lg:grid-cols-2">
              {/* Step A: Show QR */}
              <div className="space-y-4">
                <h2 className="font-display text-base font-bold">
                  {pairMode === "online"
                    ? "1. Generate Pairing Invitation"
                    : "1. Generate Offline SDP Offer QR"}
                </h2>
                <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  {pairMode === "online"
                    ? "Creates a one-time expiring invitation routed over authenticated Socket.IO signaling."
                    : "Gathers local host candidates with zero public STUN/TURN dependency. Multi-part QR frames handle large SDP payloads."}
                </p>

                {pairMode === "online" ? (
                  <>
                    <Button size="sm" loading={busy} onClick={() => void generateOnlineInvite()}>
                      <QrCode className="h-4 w-4" />
                      Generate invitation QR
                    </Button>
                    {onlineQr && (
                      <div className="space-y-2 pt-2">
                        <QrDisplay
                          chunks={onlineQr.chunks}
                          rawCopyText={onlineQr.encoded}
                          label="Online pairing invitation QR"
                        />
                        <p className="text-center text-[11px]" style={{ color: "var(--text-muted)" }}>
                          Expires {new Date(onlineQr.expiresAt).toLocaleTimeString()}
                        </p>
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <Button size="sm" loading={busy} onClick={() => void generateOfflineOfferQr()}>
                      <QrCode className="h-4 w-4" />
                      Generate offline offer QR
                    </Button>
                    {offlineOfferQr && (
                      <QrDisplay
                        chunks={offlineOfferQr.chunks}
                        rawCopyText={offlineOfferQr.encoded}
                        label="Offline WebRTC offer QR"
                      />
                    )}
                    {offlineAnswerQr && (
                      <div className="pt-3 border-t border-[var(--glass-border)] space-y-2">
                        <p className="text-xs font-semibold text-cyan-400">
                          Show this Answer QR back to Device 1:
                        </p>
                        <QrDisplay
                          chunks={offlineAnswerQr.chunks}
                          rawCopyText={offlineAnswerQr.encoded}
                          label="Offline WebRTC answer QR"
                        />
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* Step B: Scan / Paste QR */}
              <div className="space-y-4">
                <h2 className="font-display text-base font-bold">
                  2. Scan or Paste Peer&apos;s QR Code
                </h2>
                <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  Payloads are verified with SHA-256 checksums, expiry checks, and one-time replay protection. Scanning never grants automatic trust without approval.
                </p>
                <QrScannerInput onDecoded={(code) => void handleDecodedQr(code)} />
              </div>
            </div>
          </div>
        )}

        {tab === "trusted" && (
          pairedDevices.length === 0 ? (
            <EmptyState
              icon={<ShieldCheck className="h-7 w-7" />}
              title="No trusted paired devices"
              description="Devices you explicitly verify and approve via QR pairing appear here. You can revoke trust at any time."
            />
          ) : (
            <ul className="space-y-3">
              {pairedDevices.map((d) => (
                <li
                  key={d.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-[var(--glass-border)] p-4"
                  style={{ background: "var(--input-bg)" }}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold truncate">{d.peerDeviceName}</span>
                      <span className="text-[10px] uppercase rounded-full px-2 py-0.5 border border-[var(--glass-border)]">
                        {d.trustStatus}
                      </span>
                    </div>
                    <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                      {d.peerDisplayName ?? d.peerUsername ?? d.peerUserId} · {d.peerPlatform}
                    </p>
                    <p className="font-mono text-[11px]" style={{ color: "var(--accent-400)" }}>
                      {d.safetyFingerprint}
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-2 shrink-0">
                    {d.trustStatus === "trusted" && (
                      <Button
                        size="sm"
                        variant="glass"
                        onClick={async () => {
                          try {
                            await connectToPeer(d.peerUserId, d.peerDeviceId);
                            toast.info("Establishing direct WebRTC link...");
                            setTab("active");
                          } catch (err) {
                            toast.error(err instanceof Error ? err.message : "Connection failed.");
                          }
                        }}
                      >
                        <Link2 className="h-3.5 w-3.5" />
                        Connect
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={async () => {
                        if (!token) return;
                        await apiRequest(`/api/v1/nearby/paired-devices/${d.id}`, {
                          method: "DELETE",
                          token,
                        });
                        disconnectPeer(d.peerUserId);
                        toast.success("Device pairing revoked.");
                        void refreshPairedDevices();
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Revoke
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )
        )}

        {tab === "history" && (
          sessions.length === 0 ? (
            <EmptyState
              icon={<History className="h-7 w-7" />}
              title="No direct connection sessions logged yet"
              description="Lightweight metadata (candidate type, RTT, bytes transferred) appears here after direct sessions finish."
            />
          ) : (
            <ul className="space-y-2">
              {sessions.map((s) => (
                <li
                  key={s.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--glass-border)] px-4 py-3 text-xs"
                  style={{ background: "var(--input-bg)" }}
                >
                  <span className="font-mono">{s.peerDeviceId.slice(0, 8)}…</span>
                  <span>{s.candidateType ?? "webrtc_p2p"}</span>
                  <span>RTT: {s.rttMs ?? "—"} ms</span>
                  <span style={{ color: "var(--text-muted)" }}>
                    {new Date(s.startedAt).toLocaleString()}
                  </span>
                </li>
              ))}
            </ul>
          )
        )}
      </GlassPanel>
    </div>
  );
}
