"use client";

import React from "react";
import Link from "next/link";
import { RefreshCw, WifiOff } from "lucide-react";
import { NodusLogo } from "@/components/brand/nodus-logo";
import { AmbientBackground } from "@/components/layout/ambient-background";
import { Button } from "@/components/ui/button";
import { GlassPanel } from "@/components/ui/glass-panel";

export default function OfflineFallbackPage() {
  return (
    <main className="relative flex min-h-dvh-safe items-center justify-center p-4">
      <AmbientBackground />
      <GlassPanel variant="strong" className="max-w-md w-full p-7 text-center space-y-5">
        <div className="flex justify-center">
          <NodusLogo size={36} />
        </div>
        <div
          className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--glass-border-strong)]"
          style={{ background: "rgba(100, 116, 139, 0.16)", color: "var(--text-secondary)" }}
        >
          <WifiOff className="h-7 w-7" />
        </div>
        <div className="space-y-1.5">
          <h1 className="font-display text-2xl font-bold">You&apos;re offline</h1>
          <p className="text-sm leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            This page hasn&apos;t been cached on your device yet. Your previously
            synchronized chats and pending drafts remain safe in local storage.
          </p>
        </div>
        <div className="flex flex-wrap justify-center gap-2.5">
          <Link
            href="/chats"
            className="accent-gradient inline-flex h-10 items-center rounded-xl px-5 text-sm font-medium text-white"
          >
            Open cached Chats
          </Link>
          <Button
            variant="glass"
            onClick={() => window.location.reload()}
          >
            <RefreshCw className="h-4 w-4" />
            Retry
          </Button>
        </div>
      </GlassPanel>
    </main>
  );
}
