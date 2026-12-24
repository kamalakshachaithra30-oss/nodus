import React from "react";
import Link from "next/link";
import {
  ArrowRight,
  Cloud,
  Layers,
  Lock,
  Radio,
  ShieldCheck,
  Sparkles,
  Wifi,
  WifiOff,
} from "lucide-react";
import { NodusLogo } from "@/components/brand/nodus-logo";
import { AmbientBackground } from "@/components/layout/ambient-background";
import { GlassPanel } from "@/components/ui/glass-panel";
import { TransportPill } from "@/components/ui/status";
import { AccentPicker, ThemeToggle } from "@/components/ui/theme-controls";

const TRANSPORTS = [
  {
    mode: "cloud" as const,
    title: "Internet (Cloud)",
    phase: "Phase 2",
    description:
      "Real-time WebSocket delivery, persistent PostgreSQL history, multi-device sync, and presence.",
    Icon: Cloud,
  },
  {
    mode: "offline" as const,
    title: "Offline Queue",
    phase: "Phase 3",
    description:
      "Service Worker shell, IndexedDB history, drafts, and automatic outbox flush with zero duplicates.",
    Icon: WifiOff,
  },
  {
    mode: "nearby" as const,
    title: "Nearby Direct P2P",
    phase: "Phases 4–5",
    description:
      "WebRTC Data Channels & QR pairing on web; native Kotlin & Swift discovery on mobile devices.",
    Icon: Wifi,
  },
  {
    mode: "mesh" as const,
    title: "Store-and-Forward Mesh",
    phase: "Phase 6",
    description:
      "Opt-in encrypted multi-hop envelopes with hop limits, expiry, and verified delivery ACKs.",
    Icon: Radio,
  },
];

const PILLARS = [
  {
    Icon: Layers,
    title: "One Unified Timeline",
    body: "Online, offline, direct nearby, and mesh are transport routes underneath a single conversation — never separate inboxes.",
  },
  {
    Icon: Lock,
    title: "Security by Architecture",
    body: "Row Level Security, revocable device sessions, Zod input validation, and vetted E2EE protocols built from Phase 0.",
  },
  {
    Icon: Sparkles,
    title: "Calm Productivity & AI",
    body: "Turn messages into linked tasks, notes, and events — with optional AI tools strictly gated by explicit user consent.",
  },
];

export default function LandingPage() {
  return (
    <div className="relative min-h-screen w-full overflow-x-clip">
      <AmbientBackground />

      {/* Top Navigation */}
      <header className="sticky top-0 z-30 border-b border-[var(--glass-border)] glass-panel rounded-none border-x-0 border-t-0">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <Link href="/" className="shrink-0">
            <NodusLogo size={30} />
          </Link>

          <div className="flex items-center gap-2 sm:gap-3">
            <ThemeToggle compact />
            <Link
              href="/login"
              className="glass-panel glass-interactive inline-flex h-9 items-center rounded-xl px-3.5 text-xs sm:text-sm font-medium whitespace-nowrap"
            >
              Sign in
            </Link>
            <Link
              href="/register"
              className="accent-gradient accent-glow inline-flex h-9 items-center gap-1.5 rounded-xl px-3.5 sm:px-4 text-xs sm:text-sm font-semibold text-white whitespace-nowrap transition-transform hover:brightness-110 active:scale-[0.98]"
            >
              <span>Get started</span>
              <ArrowRight className="h-3.5 w-3.5 hidden sm:inline" />
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-20 space-y-16 sm:space-y-24">
        {/* Hero */}
        <section className="grid items-center gap-10 lg:grid-cols-12">
          <div className="lg:col-span-7 space-y-6">
            <span
              className="inline-flex items-center gap-2 rounded-full border px-3 py-1 text-[11px] font-semibold uppercase tracking-wider"
              style={{
                borderColor: "color-mix(in srgb, var(--accent-500) 40%, transparent)",
                background: "color-mix(in srgb, var(--accent-500) 12%, transparent)",
                color: "var(--accent-400)",
              }}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              Phase 1 Foundation Live · Adaptive Architecture
            </span>

            <h1 className="font-display text-4xl font-extrabold leading-[1.08] tracking-tight sm:text-5xl lg:text-6xl">
              One Account.{" "}
              <span className="accent-gradient-text">One Inbox.</span>{" "}
              Every Connection.
            </h1>

            <p
              className="max-w-xl text-base leading-relaxed sm:text-lg"
              style={{ color: "var(--text-secondary)" }}
            >
              Nodus is a next-generation communication platform built to keep one
              continuous conversation alive across internet, offline queues,
              local peer-to-peer links, and future multi-hop mesh networks.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Link
                href="/register"
                className="accent-gradient accent-glow inline-flex h-12 items-center gap-2 rounded-2xl px-6 text-sm font-semibold text-white transition-transform hover:brightness-110 active:scale-[0.98]"
              >
                Create your account
                <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                href="/home"
                className="glass-panel glass-interactive inline-flex h-12 items-center rounded-2xl px-6 text-sm font-semibold"
              >
                Explore workspace shell
              </Link>
            </div>
          </div>

          {/* Interactive Frosted Lens Live Preview */}
          <div className="lg:col-span-5">
            <GlassPanel variant="strong" className="p-5 sm:p-6 space-y-5">
              <div className="flex items-center justify-between gap-2 border-b border-[var(--glass-border)] pb-4">
                <div>
                  <p className="font-display text-sm font-bold">Frosted Lens Studio</p>
                  <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                    Try the live adaptive glass theme
                  </p>
                </div>
                <ThemeToggle compact />
              </div>

              <div className="space-y-2.5">
                <p
                  className="text-[11px] font-semibold uppercase tracking-wider"
                  style={{ color: "var(--text-muted)" }}
                >
                  Choose accent
                </p>
                <AccentPicker />
              </div>

              <div
                className="rounded-xl border border-[var(--glass-border)] p-4 space-y-3"
                style={{ background: "var(--input-bg)" }}
              >
                <p className="text-xs font-semibold" style={{ color: "var(--text-primary)" }}>
                  Adaptive transport routes (1 timeline)
                </p>
                <div className="flex flex-wrap gap-2">
                  <TransportPill mode="cloud" />
                  <TransportPill mode="nearby" />
                  <TransportPill mode="mesh" />
                  <TransportPill mode="offline" />
                </div>
              </div>
            </GlassPanel>
          </div>
        </section>

        {/* Four Transport Layers */}
        <section className="space-y-6">
          <div className="max-w-2xl">
            <h2 className="font-display text-2xl font-bold sm:text-3xl">
              Four transports. One conversation.
            </h2>
            <p className="mt-2 text-sm sm:text-base" style={{ color: "var(--text-secondary)" }}>
              Delivered progressively across validated engineering phases — zero fake simulations, honest browser vs. native capabilities.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {TRANSPORTS.map(({ mode, title, phase, description }) => (
              <GlassPanel key={mode} interactive className="p-5 flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <TransportPill mode={mode} />
                  <span
                    className="font-mono text-[10px] font-medium"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {phase}
                  </span>
                </div>
                <h3 className="font-display text-base font-bold">{title}</h3>
                <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  {description}
                </p>
              </GlassPanel>
            ))}
          </div>
        </section>

        {/* Core Pillars */}
        <section className="grid gap-4 md:grid-cols-3">
          {PILLARS.map(({ Icon, title, body }) => (
            <GlassPanel key={title} className="p-6 space-y-3">
              <div
                className="flex h-10 w-10 items-center justify-center rounded-xl"
                style={{
                  background: "color-mix(in srgb, var(--accent-500) 14%, transparent)",
                  color: "var(--accent-400)",
                }}
              >
                <Icon className="h-5 w-5" />
              </div>
              <h3 className="font-display text-base font-bold">{title}</h3>
              <p className="text-sm leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                {body}
              </p>
            </GlassPanel>
          ))}
        </section>
      </main>

      <footer className="border-t border-[var(--glass-border)] py-8">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-3 px-4 text-xs sm:flex-row sm:px-6" style={{ color: "var(--text-muted)" }}>
          <div className="flex items-center gap-2.5">
            <NodusLogo size={22} />
            <span>· One Account. One Inbox. One Conversation. Every Connection.</span>
          </div>
          <div className="flex items-center gap-4">
            <Link href="/login" className="hover:underline">Sign in</Link>
            <Link href="/register" className="hover:underline">Register</Link>
            <Link href="/home" className="hover:underline">Workspace</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
