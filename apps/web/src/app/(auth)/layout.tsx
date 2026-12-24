import React from "react";
import Link from "next/link";
import { AmbientBackground } from "@/components/layout/ambient-background";
import { NodusLogo } from "@/components/brand/nodus-logo";
import { ThemeToggle } from "@/components/ui/theme-controls";

export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="relative flex min-h-dvh-safe flex-col overflow-x-clip">
      <AmbientBackground />

      <header className="flex h-16 shrink-0 items-center justify-between px-4 sm:px-6">
        <Link href="/">
          <NodusLogo size={30} />
        </Link>
        <ThemeToggle compact />
      </header>

      <main className="flex flex-1 items-center justify-center px-4 py-8 pb-safe">
        <div className="w-full max-w-md">{children}</div>
      </main>
    </div>
  );
}
