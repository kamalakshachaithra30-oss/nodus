"use client";

import React from "react";
import { AlertCircle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GlassPanel } from "@/components/ui/glass-panel";

export default function ErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="flex min-h-[60vh] items-center justify-center p-6">
      <GlassPanel variant="strong" className="max-w-md w-full p-6 text-center">
        <div
          className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl"
          style={{ background: "rgba(239, 68, 68, 0.14)", color: "#f87171" }}
        >
          <AlertCircle className="h-6 w-6" />
        </div>
        <h2 className="font-display text-lg font-bold">Something went wrong</h2>
        <p className="mt-2 text-sm" style={{ color: "var(--text-secondary)" }}>
          {error.message || "An unexpected error occurred while rendering this view."}
        </p>
        <div className="mt-5 flex justify-center">
          <Button onClick={reset}>
            <RefreshCw className="h-4 w-4" />
            Try again
          </Button>
        </div>
      </GlassPanel>
    </div>
  );
}
