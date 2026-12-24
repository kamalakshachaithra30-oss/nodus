import React from "react";
import Link from "next/link";
import { AmbientBackground } from "@/components/layout/ambient-background";
import { NodusLogo } from "@/components/brand/nodus-logo";
import { GlassPanel } from "@/components/ui/glass-panel";

export default function NotFoundPage() {
  return (
    <main className="relative flex min-h-screen flex-col items-center justify-center px-4 py-12">
      <AmbientBackground />
      <GlassPanel variant="strong" className="max-w-md w-full p-8 text-center">
        <div className="mb-6 flex justify-center">
          <NodusLogo size={36} />
        </div>
        <p className="font-mono text-xs uppercase tracking-widest" style={{ color: "var(--accent-400)" }}>
          404 · Not Found
        </p>
        <h1 className="mt-2 font-display text-2xl font-bold">This route doesn&apos;t exist</h1>
        <p className="mt-2 text-sm" style={{ color: "var(--text-secondary)" }}>
          Return to your unified workspace or the Nodus home page.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link
            href="/home"
            className="accent-gradient inline-flex h-10 items-center rounded-xl px-5 text-sm font-medium text-white"
          >
            Go to workspace
          </Link>
          <Link
            href="/"
            className="glass-panel glass-interactive inline-flex h-10 items-center rounded-xl px-5 text-sm font-medium"
          >
            Home
          </Link>
        </div>
      </GlassPanel>
    </main>
  );
}
