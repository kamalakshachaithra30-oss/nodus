"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Bell, CheckCheck, Settings } from "lucide-react";
import { toast } from "sonner";
import type { NotificationRecord } from "@nodus/shared-types";
import { useAuth } from "@/components/auth/auth-provider";
import { Button } from "@/components/ui/button";
import { GlassPanel } from "@/components/ui/glass-panel";
import { EmptyState, Skeleton } from "@/components/ui/status";
import { apiRequest } from "@/lib/api-client";

type NotifTab = "all" | "mentions" | "security";

export default function NotificationsPage() {
  const { session, user } = useAuth();
  const token = session?.access_token ?? null;
  const [tab, setTab] = useState<NotifTab>("all");
  const [items, setItems] = useState<NotificationRecord[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const res = await apiRequest<{ notifications: NotificationRecord[] }>(
        "/api/v1/notifications",
        { token }
      );
      setItems(res.notifications);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load notifications.");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = items.filter((n) => {
    if (tab === "mentions") return n.type.includes("mention");
    if (tab === "security") return n.type.includes("security") || n.type.includes("session");
    return true;
  });

  const unreadCount = items.filter((n) => !n.isRead).length;

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight">Notifications</h1>
          <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
            Activity updates, contact requests, mentions, and security alerts.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {user && unreadCount > 0 && (
            <Button
              variant="glass"
              size="sm"
              onClick={async () => {
                if (!token) return;
                await apiRequest("/api/v1/notifications/read-all", {
                  method: "POST",
                  token,
                });
                setItems((prev) => prev.map((n) => ({ ...n, isRead: true })));
                toast.success("All marked as read.");
              }}
            >
              <CheckCheck className="h-3.5 w-3.5" /> Mark all read
            </Button>
          )}
          <Link
            href="/settings?tab=notifications"
            className="glass-panel glass-interactive inline-flex h-9 items-center gap-2 rounded-xl px-4 text-xs font-medium"
          >
            <Settings className="h-3.5 w-3.5" />
            Alert preferences
          </Link>
        </div>
      </div>

      <GlassPanel className="p-1.5 inline-flex flex-wrap gap-1">
        {(
          [
            { id: "all", label: "All" },
            { id: "mentions", label: "Mentions" },
            { id: "security", label: "Security" },
          ] as const
        ).map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              style={
                active
                  ? {
                      background:
                        "color-mix(in srgb, var(--accent-500) 18%, var(--glass-surface-strong))",
                      color: "var(--text-primary)",
                    }
                  : { color: "var(--text-secondary)" }
              }
              className="cursor-pointer rounded-xl px-4 py-2 text-xs font-medium transition-colors"
            >
              {item.label}
            </button>
          );
        })}
      </GlassPanel>

      <GlassPanel variant="strong" className="min-h-[340px] p-4 sm:p-5">
        {loading ? (
          <Skeleton className="h-24 w-full" />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={<Bell className="h-7 w-7" />}
            title="All caught up"
            description="No notifications yet. New contact requests, mentions, and device security alerts will appear here."
          />
        ) : (
          <ul className="space-y-2">
            {filtered.map((n) => (
              <li
                key={n.id}
                style={{
                  background: n.isRead
                    ? "var(--input-bg)"
                    : "color-mix(in srgb, var(--accent-500) 10%, var(--input-bg))",
                  borderColor: n.isRead
                    ? "var(--glass-border)"
                    : "color-mix(in srgb, var(--accent-500) 36%, transparent)",
                }}
                className="flex items-start justify-between gap-3 rounded-xl border p-3.5"
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold">{n.title}</p>
                  {n.body && (
                    <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
                      {n.body}
                    </p>
                  )}
                  <p className="mt-1 text-[10px]" style={{ color: "var(--text-muted)" }}>
                    {new Date(n.createdAt).toLocaleString()}
                  </p>
                </div>
                {!n.isRead && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      if (!token) return;
                      await apiRequest(`/api/v1/notifications/${n.id}/read`, {
                        method: "POST",
                        token,
                      });
                      setItems((prev) =>
                        prev.map((x) => (x.id === n.id ? { ...x, isRead: true } : x))
                      );
                    }}
                  >
                    Mark read
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </GlassPanel>
    </div>
  );
}
