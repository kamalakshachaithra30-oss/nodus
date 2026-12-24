"use client";

import React, { useEffect, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function PwaManager({ pendingOutboxCount = 0 }: { pendingOutboxCount?: number }) {
  const [waitingWorker, setWaitingWorker] = useState<ServiceWorker | null>(null);
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallEvent(e as BeforeInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstall);

    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") {
      let refreshing = false;
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (!refreshing) {
          refreshing = true;
          window.location.reload();
        }
      });

      navigator.serviceWorker
        .register("/sw.js", { scope: "/" })
        .then((registration) => {
          if (registration.waiting) {
            setWaitingWorker(registration.waiting);
          }
          registration.addEventListener("updatefound", () => {
            const installing = registration.installing;
            if (!installing) return;
            installing.addEventListener("statechange", () => {
              if (
                installing.state === "installed" &&
                navigator.serviceWorker.controller
              ) {
                setWaitingWorker(installing);
              }
            });
          });
        })
        .catch(() => {
          // Non-fatal in restricted browsing contexts
        });
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
    };
  }, []);

  const applyUpdate = () => {
    if (!waitingWorker) return;
    if (pendingOutboxCount > 0) {
      toast.warning(
        `${pendingOutboxCount} pending message(s) remain safely in IndexedDB and will resume syncing after reload.`
      );
    }
    waitingWorker.postMessage({ type: "SKIP_WAITING" });
  };

  const triggerInstall = async () => {
    if (!installEvent) return;
    await installEvent.prompt();
    await installEvent.userChoice.catch(() => undefined);
    setInstallEvent(null);
  };

  if (!waitingWorker && !installEvent) return null;

  return (
    <div className="fixed bottom-20 left-3 z-40 flex flex-col gap-2 sm:bottom-4 sm:left-4 md:left-[88px]">
      {waitingWorker && (
        <div className="glass-panel-strong flex items-center gap-3 rounded-2xl px-4 py-2.5 text-xs">
          <span>Update ready</span>
          <Button size="sm" onClick={applyUpdate}>
            <RefreshCw className="h-3.5 w-3.5" />
            Reload
          </Button>
        </div>
      )}
      {installEvent && !waitingWorker && (
        <div className="glass-panel-strong flex items-center gap-3 rounded-2xl px-4 py-2.5 text-xs">
          <span>Install Nodus for offline access</span>
          <Button size="sm" variant="glass" onClick={() => void triggerInstall()}>
            <Download className="h-3.5 w-3.5" />
            Install
          </Button>
        </div>
      )}
    </div>
  );
}
