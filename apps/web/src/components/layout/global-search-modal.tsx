"use client";

import React, { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowRight, Search, X } from "lucide-react";
import { useAuth } from "@/components/auth/auth-provider";
import { ALL_NAV_ITEMS } from "@/lib/navigation";
import { useUiStore } from "@/stores/ui-store";

const SETTINGS_SHORTCUTS = [
  { label: "Appearance & Theme", href: "/settings?tab=appearance", description: "Switch dark/light mode and accent color" },
  { label: "Privacy & Visibility", href: "/settings?tab=privacy", description: "Last seen, photo visibility, receipts" },
  { label: "Active Sessions & Devices", href: "/settings?tab=sessions", description: "Inspect and revoke signed-in devices" },
  { label: "Nearby & Mesh Relay", href: "/settings?tab=connectivity", description: "Opt-in relay limits & browser capabilities" },
  { label: "Storage & Offline", href: "/settings?tab=storage", description: "Local IndexedDB cache, pending queue, and quota" },
  { label: "AI Privacy Consent", href: "/settings?tab=ai", description: "Manage explicit opt-in AI permissions" },
];

export function GlobalSearchModal() {
  const { searchOpen, setSearchOpen } = useUiStore();
  const { user, profile } = useAuth();
  const [query, setQuery] = useState("");
  const router = useRouter();
  const isAdmin =
    profile?.role === "admin" ||
    (user?.app_metadata as { nodus_role?: string } | undefined)?.nodus_role === "admin";

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen(!searchOpen);
      } else if (e.key === "Escape" && searchOpen) {
        setSearchOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [searchOpen, setSearchOpen]);

  useEffect(() => {
    if (!searchOpen) setQuery("");
  }, [searchOpen]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const combined = [
      ...ALL_NAV_ITEMS.filter((item) => !item.adminOnly || isAdmin).map((item) => ({
        key: `nav-${item.id}`,
        group: "Navigation",
        label: item.label,
        description: item.description,
        href: item.href,
        badge: item.phaseBadge,
      })),
      ...SETTINGS_SHORTCUTS.map((s) => ({
        key: `set-${s.href}`,
        group: "Settings",
        label: s.label,
        description: s.description,
        href: s.href,
        badge: undefined,
      })),
    ];

    if (!q) return combined;
    return combined.filter(
      (r) =>
        r.label.toLowerCase().includes(q) ||
        r.description.toLowerCase().includes(q)
    );
  }, [query, isAdmin]);

  const navigate = (href: string) => {
    setSearchOpen(false);
    router.push(href);
  };

  return (
    <AnimatePresence>
      {searchOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh] bg-black/55 backdrop-blur-sm"
          onClick={() => setSearchOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Global search"
        >
          <motion.div
            initial={{ opacity: 0, y: -12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.98 }}
            transition={{ duration: 0.18 }}
            onClick={(e) => e.stopPropagation()}
            className="glass-panel-strong w-full max-w-xl rounded-2xl overflow-hidden"
          >
            <div className="flex items-center gap-3 border-b border-[var(--glass-border)] px-4 py-3.5">
              <Search className="h-4 w-4 shrink-0" style={{ color: "var(--text-muted)" }} />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Jump to pages, settings, or actions..."
                className="w-full bg-transparent text-sm outline-none placeholder:text-[var(--text-muted)]"
                style={{ color: "var(--text-primary)" }}
              />
              <button
                type="button"
                onClick={() => setSearchOpen(false)}
                aria-label="Close search"
                className="cursor-pointer rounded-lg p-1 hover:bg-[var(--glass-surface-hover)]"
                style={{ color: "var(--text-secondary)" }}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-[55vh] overflow-y-auto p-2">
              {results.length === 0 ? (
                <p
                  className="py-10 text-center text-sm"
                  style={{ color: "var(--text-muted)" }}
                >
                  No matching pages or settings found.
                </p>
              ) : (
                <ul className="space-y-1">
                  {results.map((item) => (
                    <li key={item.key}>
                      <button
                        type="button"
                        onClick={() => navigate(item.href)}
                        className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-[var(--glass-surface-hover)]"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span
                              className="text-sm font-medium truncate"
                              style={{ color: "var(--text-primary)" }}
                            >
                              {item.label}
                            </span>
                            {item.badge && (
                              <span
                                className="rounded-md px-1.5 py-0.5 text-[10px] font-semibold"
                                style={{
                                  background: "color-mix(in srgb, var(--accent-500) 16%, transparent)",
                                  color: "var(--accent-400)",
                                }}
                              >
                                {item.badge}
                              </span>
                            )}
                          </div>
                          <p
                            className="text-xs truncate"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {item.description}
                          </p>
                        </div>
                        <ArrowRight className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div
              className="flex items-center justify-between border-t border-[var(--glass-border)] px-4 py-2 text-[11px]"
              style={{ color: "var(--text-muted)" }}
            >
              <span>Message &amp; contact search arrives in Phase 2</span>
              <span>ESC to close</span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
