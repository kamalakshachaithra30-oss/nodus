"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Check,
  MessageSquare,
  Search,
  ShieldBan,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { toast } from "sonner";
import type {
  BlockedUserRecord,
  ContactRecord,
  ConversationSummary,
} from "@nodus/shared-types";
import { useAuth } from "@/components/auth/auth-provider";
import { ConfigurationNotice } from "@/components/layout/configuration-notice";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form-controls";
import { GlassPanel } from "@/components/ui/glass-panel";
import { EmptyState, Skeleton } from "@/components/ui/status";
import { apiRequest } from "@/lib/api-client";

type Tab = "all" | "requests" | "blocked" | "discover";

interface DiscoverUser {
  id: string;
  username: string;
  displayName: string;
  bio: string;
  avatarUrl: string | null;
  contactStatus: "none" | "pending_outgoing" | "pending_incoming" | "accepted";
  contactRecordId: string | null;
  isBlockedByMe: boolean;
}

export default function ContactsPage() {
  const router = useRouter();
  const { configured, session, user } = useAuth();
  const token = session?.access_token ?? null;

  const [tab, setTab] = useState<Tab>("all");
  const [contacts, setContacts] = useState<ContactRecord[]>([]);
  const [blocks, setBlocks] = useState<BlockedUserRecord[]>([]);
  const [loading, setLoading] = useState(false);

  const [query, setQuery] = useState("");
  const [discovered, setDiscovered] = useState<DiscoverUser[]>([]);
  const [searching, setSearching] = useState(false);

  const loadData = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const [cRes, bRes] = await Promise.all([
        apiRequest<{ contacts: ContactRecord[] }>("/api/v1/contacts", { token }),
        apiRequest<{ blocks: BlockedUserRecord[] }>("/api/v1/blocks", { token }),
      ]);
      setContacts(cRes.contacts);
      setBlocks(bRes.blocks);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load contacts.");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    const q = query.trim();
    if (!q || !token || tab !== "discover") {
      setDiscovered([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await apiRequest<{ users: DiscoverUser[] }>(
          `/api/v1/contacts/discover?q=${encodeURIComponent(q)}&limit=20`,
          { token }
        );
        setDiscovered(res.users);
      } catch {
        setDiscovered([]);
      } finally {
        setSearching(false);
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [query, token, tab]);

  const startChat = async (peerUserId: string) => {
    if (!token) return;
    try {
      const res = await apiRequest<{ conversation: ConversationSummary }>(
        "/api/v1/conversations/direct",
        { method: "POST", token, body: { peerUserId } }
      );
      router.push(`/chats?c=${res.conversation.id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not start chat.");
    }
  };

  const accepted = contacts.filter((c) => c.status === "accepted");
  const pending = contacts.filter((c) => c.status === "pending");

  const tabs: Array<{ id: Tab; label: string; Icon: typeof Users; count?: number }> = [
    { id: "all", label: "Contacts", Icon: UserCheck, count: accepted.length },
    { id: "requests", label: "Requests", Icon: UserPlus, count: pending.length },
    { id: "discover", label: "Discover", Icon: Search },
    { id: "blocked", label: "Blocked", Icon: ShieldBan, count: blocks.length },
  ];

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight">Contacts</h1>
        <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
          Find people by @username or name, manage requests, start chats, and control blocks.
        </p>
      </div>

      {!configured && <ConfigurationNotice />}

      <GlassPanel className="p-1.5 inline-flex flex-wrap gap-1">
        {tabs.map(({ id, label, Icon, count }) => {
          const active = tab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              style={
                active
                  ? {
                      background:
                        "color-mix(in srgb, var(--accent-500) 18%, var(--glass-surface-strong))",
                      color: "var(--text-primary)",
                    }
                  : { color: "var(--text-secondary)" }
              }
              className="inline-flex cursor-pointer items-center gap-2 rounded-xl px-4 py-2 text-xs font-medium transition-colors"
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{label}</span>
              {typeof count === "number" && count > 0 && (
                <span className="rounded-full bg-[var(--glass-surface-hover)] px-1.5 py-0.5 text-[10px]">
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </GlassPanel>

      <GlassPanel variant="strong" className="min-h-[360px] p-4 sm:p-5">
        {tab === "discover" && (
          <div className="space-y-4">
            <div className="relative max-w-md">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2"
                style={{ color: "var(--text-muted)" }}
              />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search users by @username or display name..."
                className="pl-9"
              />
            </div>

            {searching ? (
              <Skeleton className="h-20 w-full" />
            ) : discovered.length === 0 ? (
              <EmptyState
                icon={<Search className="h-6 w-6" />}
                title={query.trim() ? "No matching users" : "Search for people on Nodus"}
                description="Type a username or display name to connect or start a private chat."
              />
            ) : (
              <ul className="grid gap-3 sm:grid-cols-2">
                {discovered.map((u) => (
                  <li
                    key={u.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-[var(--glass-border)] p-3.5"
                    style={{ background: "var(--input-bg)" }}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <Avatar name={u.displayName} src={u.avatarUrl} size="md" />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold">{u.displayName}</p>
                        <p className="truncate font-mono text-xs" style={{ color: "var(--text-muted)" }}>
                          @{u.username}
                        </p>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {!u.isBlockedByMe && (
                        <Button size="sm" variant="glass" onClick={() => void startChat(u.id)}>
                          <MessageSquare className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      {u.contactStatus === "none" && !u.isBlockedByMe && (
                        <Button
                          size="sm"
                          onClick={async () => {
                            if (!token) return;
                            try {
                              await apiRequest("/api/v1/contacts/requests", {
                                method: "POST",
                                token,
                                body: { targetUserId: u.id },
                              });
                              toast.success("Contact request sent.");
                              void loadData();
                              setDiscovered((prev) =>
                                prev.map((x) =>
                                  x.id === u.id
                                    ? { ...x, contactStatus: "pending_outgoing" }
                                    : x
                                )
                              );
                            } catch (err) {
                              toast.error(err instanceof Error ? err.message : "Failed.");
                            }
                          }}
                        >
                          Add
                        </Button>
                      )}
                      {u.contactStatus === "pending_outgoing" && (
                        <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                          Pending
                        </span>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {tab === "all" && (
          loading ? (
            <Skeleton className="h-24 w-full" />
          ) : accepted.length === 0 ? (
            <EmptyState
              icon={<Users className="h-7 w-7" />}
              title={user ? "No contacts yet" : "Sign in to view contacts"}
              description="Use the Discover tab to find registered users by @username or display name."
              action={
                user ? (
                  <Button size="sm" onClick={() => setTab("discover")}>
                    Discover people
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2">
              {accepted.map((c) => (
                <li
                  key={c.id}
                  className="flex items-center justify-between gap-3 rounded-xl border border-[var(--glass-border)] p-3.5"
                  style={{ background: "var(--input-bg)" }}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Avatar
                      name={c.peer.displayName}
                      src={c.peer.avatarUrl}
                      size="md"
                      presence={c.peer.isOnline ? "online" : "offline"}
                    />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold">{c.peer.displayName}</p>
                      <p className="truncate font-mono text-xs" style={{ color: "var(--text-muted)" }}>
                        @{c.peer.username}
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button size="sm" variant="primary" onClick={() => void startChat(c.peer.id)}>
                      <MessageSquare className="h-3.5 w-3.5" /> Chat
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-9 w-9"
                      aria-label="Remove contact"
                      onClick={async () => {
                        if (!token) return;
                        await apiRequest(`/api/v1/contacts/${c.id}`, {
                          method: "DELETE",
                          token,
                        });
                        toast.success("Contact removed.");
                        void loadData();
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )
        )}

        {tab === "requests" && (
          pending.length === 0 ? (
            <EmptyState
              icon={<UserPlus className="h-7 w-7" />}
              title="No pending requests"
              description="Incoming and outgoing contact requests will appear here."
            />
          ) : (
            <ul className="space-y-2.5">
              {pending.map((c) => (
                <li
                  key={c.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-[var(--glass-border)] p-3.5"
                  style={{ background: "var(--input-bg)" }}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Avatar name={c.peer.displayName} src={c.peer.avatarUrl} size="md" />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold">{c.peer.displayName}</p>
                      <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                        @{c.peer.username} · {c.isOutgoing ? "Sent by you" : "Incoming request"}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {!c.isOutgoing && (
                      <>
                        <Button
                          size="sm"
                          onClick={async () => {
                            if (!token) return;
                            await apiRequest(`/api/v1/contacts/requests/${c.id}`, {
                              method: "PATCH",
                              token,
                              body: { action: "accept" },
                            });
                            toast.success("Contact accepted.");
                            void loadData();
                          }}
                        >
                          <Check className="h-3.5 w-3.5" /> Accept
                        </Button>
                        <Button
                          size="sm"
                          variant="glass"
                          onClick={async () => {
                            if (!token) return;
                            await apiRequest(`/api/v1/contacts/requests/${c.id}`, {
                              method: "PATCH",
                              token,
                              body: { action: "decline" },
                            });
                            toast.info("Request declined.");
                            void loadData();
                          }}
                        >
                          <X className="h-3.5 w-3.5" /> Decline
                        </Button>
                      </>
                    )}
                    {c.isOutgoing && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={async () => {
                          if (!token) return;
                          await apiRequest(`/api/v1/contacts/${c.id}`, {
                            method: "DELETE",
                            token,
                          });
                          toast.info("Request cancelled.");
                          void loadData();
                        }}
                      >
                        Cancel
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )
        )}

        {tab === "blocked" && (
          blocks.length === 0 ? (
            <EmptyState
              icon={<ShieldBan className="h-7 w-7" />}
              title="No blocked users"
              description="Users you block cannot send messages, contact requests, or view your online status."
            />
          ) : (
            <ul className="space-y-2.5">
              {blocks.map((b) => (
                <li
                  key={b.blockedId}
                  className="flex items-center justify-between gap-3 rounded-xl border border-[var(--glass-border)] p-3.5"
                  style={{ background: "var(--input-bg)" }}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Avatar name={b.user.displayName} src={b.user.avatarUrl} size="md" />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold">{b.user.displayName}</p>
                      <p className="font-mono text-xs" style={{ color: "var(--text-muted)" }}>
                        @{b.user.username}
                      </p>
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="glass"
                    onClick={async () => {
                      if (!token) return;
                      await apiRequest(`/api/v1/blocks/${b.blockedId}`, {
                        method: "DELETE",
                        token,
                      });
                      toast.success("User unblocked.");
                      void loadData();
                    }}
                  >
                    Unblock
                  </Button>
                </li>
              ))}
            </ul>
          )
        )}
      </GlassPanel>
    </div>
  );
}
