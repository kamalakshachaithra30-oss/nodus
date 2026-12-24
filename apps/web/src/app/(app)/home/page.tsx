"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  Bell,
  CheckCircle2,
  Cpu,
  MessageSquare,
  Settings,
  Shield,
  User,
  Users,
  UsersRound,
  XCircle,
} from "lucide-react";
import { useAuth } from "@/components/auth/auth-provider";
import { ConfigurationNotice } from "@/components/layout/configuration-notice";
import { GlassPanel } from "@/components/ui/glass-panel";
import { TransportPill } from "@/components/ui/status";
import {
  inspectBrowserCapabilities,
  type BrowserCapabilitySnapshot,
} from "@/lib/transport";

const QUICK_MODULES = [
  { href: "/chats", title: "Chats", desc: "Unified timeline (Phase 2 live)", Icon: MessageSquare },
  { href: "/contacts", title: "Contacts", desc: "Discovery, requests & blocks", Icon: Users },
  { href: "/groups", title: "Groups", desc: "Multi-member rooms (Phase 7)", Icon: UsersRound },
  { href: "/profile", title: "Profile", desc: "Edit identity & @username", Icon: User },
  { href: "/settings", title: "Settings", desc: "Themes, privacy & sessions", Icon: Settings },
  { href: "/notifications", title: "Notifications", desc: "Alerts & security events", Icon: Bell },
];

export default function HomeDashboardPage() {
  const { configured, user, profile, activeDevice, apiError } = useAuth();
  const [caps, setCaps] = useState<BrowserCapabilitySnapshot | null>(null);

  useEffect(() => {
    const refresh = () => setCaps(inspectBrowserCapabilities());
    refresh();
    window.addEventListener("online", refresh);
    window.addEventListener("offline", refresh);
    return () => {
      window.removeEventListener("online", refresh);
      window.removeEventListener("offline", refresh);
    };
  }, []);

  const greetingName =
    profile?.displayName ??
    (user?.user_metadata?.display_name as string | undefined) ??
    user?.email?.split("@")[0] ??
    "there";

  return (
    <div className="space-y-5">
      {!configured && <ConfigurationNotice />}
      {apiError && (
        <ConfigurationNotice
          title="API Connection Issue"
          description={apiError}
        />
      )}

      {/* Hero Greeting Card */}
      <GlassPanel variant="strong" className="p-5 sm:p-7">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1.5 min-w-0">
            <p
              className="text-xs font-semibold uppercase tracking-widest"
              style={{ color: "var(--accent-400)" }}
            >
              Unified Dashboard
            </p>
            <h1 className="font-display text-2xl font-bold tracking-tight sm:text-3xl truncate">
              Welcome, {greetingName}
            </h1>
            <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
              One account. One inbox. One conversation. Every connection.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <TransportPill
              mode={caps?.online === false ? "offline" : "cloud"}
              label={caps?.online === false ? "Browser Offline" : "Cloud Ready"}
            />
            {activeDevice && (
              <span
                className="rounded-full border border-[var(--glass-border)] px-2.5 py-1 text-[11px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                {activeDevice.deviceName}
              </span>
            )}
          </div>
        </div>
      </GlassPanel>

      {/* Live Browser Capability Diagnostics (Honest — never simulated) */}
      <div className="grid gap-4 lg:grid-cols-12">
        <GlassPanel className="p-5 lg:col-span-7 space-y-4">
          <div className="flex items-center gap-2.5">
            <Cpu className="h-4.5 w-4.5 text-[var(--accent-400)]" />
            <h2 className="font-display text-base font-bold">
              Adaptive Transport Diagnostics
            </h2>
          </div>
          <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            Real browser capability check for Nodus&apos;s unified transport engine. Background Bluetooth/Wi-Fi mesh requires the native Phase 5 mobile apps.
          </p>

          <div className="grid gap-2.5 sm:grid-cols-2">
            {[
              { label: "Internet Online", ok: caps?.online ?? true },
              { label: "IndexedDB (Offline Store)", ok: caps?.hasIndexedDb ?? false },
              { label: "Service Worker (PWA)", ok: caps?.hasServiceWorker ?? false },
              { label: "WebRTC Data Channels", ok: caps?.hasWebRtc ?? false },
              { label: "WebCrypto API", ok: caps?.hasWebCrypto ?? false },
              { label: "Native Background Mesh", ok: false },
            ].map((item) => (
              <div
                key={item.label}
                className="flex items-center justify-between gap-2 rounded-xl border border-[var(--glass-border)] px-3.5 py-2.5 text-xs"
                style={{ background: "var(--input-bg)" }}
              >
                <span className="truncate font-medium">{item.label}</span>
                {item.ok ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                ) : (
                  <XCircle className="h-4 w-4 shrink-0 text-slate-500" />
                )}
              </div>
            ))}
          </div>
        </GlassPanel>

        <GlassPanel className="p-5 lg:col-span-5 space-y-4">
          <div className="flex items-center gap-2.5">
            <Shield className="h-4.5 w-4.5 text-[var(--accent-400)]" />
            <h2 className="font-display text-base font-bold">Account Status</h2>
          </div>
          <dl className="space-y-3 text-xs">
            <div className="flex items-center justify-between border-b border-[var(--glass-border)] pb-2.5">
              <dt style={{ color: "var(--text-secondary)" }}>Authentication</dt>
              <dd className="font-semibold">
                {user ? "Signed in" : configured ? "Signed out" : "Pending setup"}
              </dd>
            </div>
            <div className="flex items-center justify-between border-b border-[var(--glass-border)] pb-2.5">
              <dt style={{ color: "var(--text-secondary)" }}>Username</dt>
              <dd className="font-mono">{profile ? `@${profile.username}` : "—"}</dd>
            </div>
            <div className="flex items-center justify-between border-b border-[var(--glass-border)] pb-2.5">
              <dt style={{ color: "var(--text-secondary)" }}>Account Status</dt>
              <dd className="capitalize font-medium">
                {profile?.accountStatus ?? "—"}
              </dd>
            </div>
            <div className="flex items-center justify-between">
              <dt style={{ color: "var(--text-secondary)" }}>Current Phase</dt>
              <dd className="font-semibold" style={{ color: "var(--accent-400)" }}>
                Phase 1 Foundation
              </dd>
            </div>
          </dl>
          <div className="pt-1 flex flex-wrap gap-2">
            <Link
              href="/profile"
              className="glass-panel glass-interactive inline-flex h-9 items-center rounded-xl px-3.5 text-xs font-medium"
            >
              Manage profile
            </Link>
            <Link
              href="/settings?tab=sessions"
              className="glass-panel glass-interactive inline-flex h-9 items-center rounded-xl px-3.5 text-xs font-medium"
            >
              Active sessions
            </Link>
          </div>
        </GlassPanel>
      </div>

      {/* Module Navigation Grid */}
      <section className="space-y-3">
        <h2 className="font-display text-base font-bold">Workspace Modules</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {QUICK_MODULES.map(({ href, title, desc, Icon }) => (
            <Link key={href} href={href} className="group">
              <GlassPanel interactive className="flex h-full items-start justify-between gap-3 p-4">
                <div className="flex items-start gap-3 min-w-0">
                  <div
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
                    style={{
                      background: "color-mix(in srgb, var(--accent-500) 14%, transparent)",
                      color: "var(--accent-400)",
                    }}
                  >
                    <Icon className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold">{title}</h3>
                    <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
                      {desc}
                    </p>
                  </div>
                </div>
                <ArrowUpRight
                  className="h-4 w-4 shrink-0 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
                  style={{ color: "var(--text-muted)" }}
                />
              </GlassPanel>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
