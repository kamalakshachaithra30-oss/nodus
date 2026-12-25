"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Info,
  MessageSquare,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Video,
} from "lucide-react";
import { toast } from "sonner";
import type {
  CallPrivacyOption,
  CallPrivacySettingsRecord,
  CallSessionRecord,
  SfuStatusResponse,
} from "@nodus/shared-types";
import { useAuth } from "@/components/auth/auth-provider";
import { ConfigurationNotice } from "@/components/layout/configuration-notice";
import { Button } from "@/components/ui/button";
import { GlassPanel } from "@/components/ui/glass-panel";
import { apiRequest } from "@/lib/api-client";
import {
  cacheCallHistory,
  getOfflineDb,
  loadCachedCallHistory,
} from "@/lib/offline/db";

export default function CallsPage() {
  const { configured, session, user } = useAuth();
  const [calls, setCalls] = useState<CallSessionRecord[]>([]);
  const [privacy, setPrivacy] = useState<CallPrivacySettingsRecord | null>(null);
  const [sfu, setSfu] = useState<SfuStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const loadData = useCallback(async () => {
    const db = getOfflineDb();
    if (db && user?.id) {
      const cached = await loadCachedCallHistory(db, user.id).catch(() => []);
      if (cached.length > 0) setCalls(cached);
    }
    if (!session) return;
    setLoading(true);
    try {
      const [h, p, s] = await Promise.all([
        apiRequest<{ calls: CallSessionRecord[] }>("/api/v1/calls/history", { token: session.access_token }),
        apiRequest<{ privacy: CallPrivacySettingsRecord }>("/api/v1/calls/privacy", { token: session.access_token }),
        apiRequest<SfuStatusResponse>("/api/v1/calls/sfu-status", { token: session.access_token }),
      ]);
      setCalls(h.calls);
      setPrivacy(p.privacy);
      setSfu(s);
      if (db && user?.id) {
        void cacheCallHistory(db, user.id, h.calls).catch(() => {});
      }
    } catch {
      // Migration 0008 may not be applied yet or offline (cached calls remain visible)
    } finally {
      setLoading(false);
    }
  }, [session, user?.id]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const updatePrivacy = async (patch: Partial<CallPrivacySettingsRecord>) => {
    if (!session) return;
    try {
      const res = await apiRequest<{ privacy: CallPrivacySettingsRecord }>("/api/v1/calls/privacy", {
        method: "PATCH",
        token: session.access_token,
        body: patch,
      });
      setPrivacy(res.privacy);
      toast.success("Call privacy updated.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update privacy.");
    }
  };

  return (
    <div className="space-y-4">
      {!configured && <ConfigurationNotice />}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold flex items-center gap-2">
            <Phone className="h-6 w-6" style={{ color: "var(--accent-400)" }} />
            Calls
          </h1>
          <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
            Unified voice & video call history linked to your existing conversations.
          </p>
        </div>
        <Button variant="glass" size="sm" onClick={() => void loadData()} disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Refresh
        </Button>
      </div>

      {sfu && (
        <GlassPanel className="flex items-start gap-3 p-4 text-xs" style={{ color: "var(--text-secondary)" }}>
          <Info className="h-5 w-5 shrink-0 mt-0.5" style={{ color: "var(--accent-400)" }} />
          <div>
            <p>
              <strong style={{ color: "var(--text-primary)" }}>
                Group SFU ({sfu.provider}): {sfu.configured ? "Configured" : "Not configured"}
              </strong>{" "}
              — {sfu.note}
            </p>
            <p className="mt-1">{sfu.e2eeNote}</p>
          </div>
        </GlassPanel>
      )}

      <div className="grid gap-4 lg:grid-cols-12">
        <GlassPanel className="p-5 space-y-3 lg:col-span-7">
          <h2 className="font-display text-base font-semibold">Recent Calls ({calls.length})</h2>
          {calls.length === 0 ? (
            <p className="text-xs" style={{ color: "var(--text-muted)" }}>
              No calls recorded yet. Open any conversation in <strong>Chats</strong> and click Voice or Video Call.
            </p>
          ) : (
            <div className="space-y-2">
              {calls.map((c) => {
                const isOut = c.initiatorUserId === user?.id;
                const isMissed = c.state === "MISSED" || c.state === "DECLINED";
                const Icon = isMissed ? PhoneMissed : isOut ? PhoneOutgoing : PhoneIncoming;
                return (
                  <div
                    key={c.id}
                    className="flex items-center justify-between gap-3 rounded-xl border p-3 text-xs"
                    style={{ borderColor: "var(--glass-border)", background: "var(--input-bg)" }}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <Icon className="h-4 w-4 shrink-0" style={{ color: isMissed ? "var(--color-danger)" : "var(--accent-400)" }} />
                      <div className="min-w-0">
                        <p className="truncate font-semibold flex items-center gap-1.5">
                          {c.peerDisplayName ?? c.callType}
                          {c.mediaKind === "video" && <Video className="h-3.5 w-3.5" />}
                        </p>
                        <p style={{ color: "var(--text-muted)" }}>
                          {c.state} · {new Date(c.startedAt).toLocaleString()}
                          {c.durationSec ? ` · ${c.durationSec}s` : ""}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Link
                        href={`/chats?c=${c.conversationId}`}
                        className="glass-panel glass-interactive inline-flex h-8 items-center gap-1 rounded-lg px-2.5"
                      >
                        <MessageSquare className="h-3.5 w-3.5" /> Chat
                      </Link>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!session) return;
                          await apiRequest(`/api/v1/calls/history/${c.id}`, {
                            method: "DELETE",
                            token: session.access_token,
                          });
                          if (user?.id) {
                            const db = getOfflineDb();
                            await db?.callHistory.delete([user.id, c.id]).catch(() => {});
                          }
                          void loadData();
                        }}
                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg hover:bg-red-500/10 text-red-400"
                        aria-label="Remove history entry"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </GlassPanel>

        <GlassPanel className="p-5 space-y-3 lg:col-span-5">
          <h2 className="font-display text-base font-semibold flex items-center gap-2">
            <ShieldCheck className="h-4 w-4" style={{ color: "var(--accent-400)" }} />
            Call Privacy
          </h2>
          {privacy && (
            <div className="space-y-3 text-xs">
              <label className="block space-y-1">
                <span style={{ color: "var(--text-muted)" }}>Who can call me</span>
                <select
                  value={privacy.allowCallsFrom}
                  onChange={(e) => void updatePrivacy({ allowCallsFrom: e.target.value as CallPrivacyOption })}
                  className="w-full rounded-xl border px-3 py-2"
                  style={{ background: "var(--input-bg)", borderColor: "var(--glass-border)", color: "var(--text-primary)" }}
                >
                  <option value="everyone">Everyone</option>
                  <option value="contacts">Contacts only</option>
                  <option value="conversation_members">Existing conversation members</option>
                  <option value="nobody">Nobody</option>
                </select>
              </label>
              <label className="flex items-center justify-between rounded-xl border p-3" style={{ borderColor: "var(--glass-border)", background: "var(--input-bg)" }}>
                <span>Allow group calls</span>
                <input type="checkbox" checked={privacy.allowGroupCalls} onChange={(e) => void updatePrivacy({ allowGroupCalls: e.target.checked })} />
              </label>
              <label className="flex items-center justify-between rounded-xl border p-3" style={{ borderColor: "var(--glass-border)", background: "var(--input-bg)" }}>
                <span>Allow community calls</span>
                <input type="checkbox" checked={privacy.allowCommunityCalls} onChange={(e) => void updatePrivacy({ allowCommunityCalls: e.target.checked })} />
              </label>
              <label className="flex items-center justify-between rounded-xl border p-3" style={{ borderColor: "var(--glass-border)", background: "var(--input-bg)" }}>
                <span>Do Not Disturb</span>
                <input type="checkbox" checked={privacy.doNotDisturb} onChange={(e) => void updatePrivacy({ doNotDisturb: e.target.checked })} />
              </label>
            </div>
          )}
        </GlassPanel>
      </div>
    </div>
  );
}
