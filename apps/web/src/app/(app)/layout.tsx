import React from "react";
import { CallProvider } from "@/components/calls/call-provider";
import { AppShell } from "@/components/layout/app-shell";

export default function AuthenticatedAppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <CallProvider>
      <AppShell>{children}</AppShell>
    </CallProvider>
  );
}
