"use client";

import React, { useEffect, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig } from "framer-motion";
import { Toaster } from "sonner";
import { AuthProvider } from "@/components/auth/auth-provider";
import { NearbyProvider } from "@/lib/nearby/nearby-provider";
import { OfflineProvider } from "@/lib/offline/offline-provider";
import { SocketProvider } from "@/lib/socket/socket-provider";
import { useUiStore } from "@/stores/ui-store";

function ThemeSync() {
  const { theme, accentColor, reducedMotion } = useUiStore();

  useEffect(() => {
    const root = document.documentElement;
    const applyResolvedTheme = () => {
      const resolved =
        theme === "system"
          ? window.matchMedia("(prefers-color-scheme: light)").matches
            ? "light"
            : "dark"
          : theme;
      root.setAttribute("data-theme", resolved);
    };

    applyResolvedTheme();
    root.setAttribute("data-accent", accentColor);
    root.setAttribute("data-reduced-motion", reducedMotion ? "true" : "false");

    if (theme === "system") {
      const mql = window.matchMedia("(prefers-color-scheme: light)");
      mql.addEventListener("change", applyResolvedTheme);
      return () => mql.removeEventListener("change", applyResolvedTheme);
    }
  }, [theme, accentColor, reducedMotion]);

  return null;
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            retry: 1,
            refetchOnWindowFocus: false,
          },
        },
      })
  );

  const reducedMotion = useUiStore((s) => s.reducedMotion);

  return (
    <QueryClientProvider client={queryClient}>
      <MotionConfig reducedMotion={reducedMotion ? "always" : "user"}>
        <ThemeSync />
        <AuthProvider>
          <SocketProvider>
            <OfflineProvider>
              <NearbyProvider>
                {children}
              </NearbyProvider>
            </OfflineProvider>
          </SocketProvider>
          <Toaster
            position="bottom-right"
            richColors
            toastOptions={{
              style: {
                background: "var(--glass-surface-strong)",
                border: "1px solid var(--glass-border-strong)",
                color: "var(--text-primary)",
                backdropFilter: "blur(20px)",
              },
            }}
          />
        </AuthProvider>
      </MotionConfig>
    </QueryClientProvider>
  );
}
