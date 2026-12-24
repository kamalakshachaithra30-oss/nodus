"use client";

import React, { useEffect, useState } from "react";
import { Flag, Forward, MessageSquarePlus, Search, X } from "lucide-react";
import { toast } from "sonner";
import type { ConversationSummary, MessageRecord } from "@nodus/shared-types";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/form-controls";
import { apiRequest } from "@/lib/api-client";

interface DiscoverUser {
  id: string;
  username: string;
  displayName: string;
  bio: string;
  avatarUrl: string | null;
  contactStatus: string;
  isBlockedByMe: boolean;
}

export function NewChatModal({
  open,
  token,
  onClose,
  onStartChat,
}: {
  open: boolean;
  token: string | null;
  onClose: () => void;
  onStartChat: (peerUserId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [users, setUsers] = useState<DiscoverUser[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setUsers([]);
      return;
    }
    const q = query.trim();
    if (!q || !token) {
      setUsers([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const res = await apiRequest<{ users: DiscoverUser[] }>(
          `/api/v1/contacts/discover?q=${encodeURIComponent(q)}&limit=15`,
          { token }
        );
        setUsers(res.users);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Search failed.");
      } finally {
        setLoading(false);
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [query, open, token]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="New conversation"
    >
      <div
        className="glass-panel-strong w-full max-w-md rounded-2xl p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <MessageSquarePlus className="h-5 w-5 text-[var(--accent-400)]" />
            <h2 className="font-display text-base font-bold">New Message</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="cursor-pointer rounded-lg p-1 hover:bg-[var(--glass-surface-hover)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2"
            style={{ color: "var(--text-muted)" }}
          />
          <Input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by @username or display name..."
            className="pl-9"
          />
        </div>

        <div className="max-h-72 overflow-y-auto space-y-1.5">
          {!token ? (
            <p className="py-6 text-center text-xs" style={{ color: "var(--text-secondary)" }}>
              Sign in with a configured Supabase account to search real users.
            </p>
          ) : loading ? (
            <p className="py-6 text-center text-xs" style={{ color: "var(--text-muted)" }}>
              Searching users...
            </p>
          ) : users.length === 0 ? (
            <p className="py-6 text-center text-xs" style={{ color: "var(--text-muted)" }}>
              {query.trim()
                ? "No matching discoverable users found."
                : "Type a username or name to start a conversation."}
            </p>
          ) : (
            users.map((u) => (
              <button
                key={u.id}
                type="button"
                disabled={u.isBlockedByMe}
                onClick={() => {
                  onStartChat(u.id);
                  onClose();
                }}
                className="flex w-full cursor-pointer items-center gap-3 rounded-xl p-2.5 text-left transition-colors hover:bg-[var(--glass-surface-hover)] disabled:opacity-45"
              >
                <Avatar name={u.displayName} src={u.avatarUrl} size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">{u.displayName}</p>
                  <p className="truncate font-mono text-xs" style={{ color: "var(--text-muted)" }}>
                    @{u.username}
                  </p>
                </div>
                {u.isBlockedByMe && (
                  <span className="text-[10px] text-red-400">Blocked</span>
                )}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

export function ForwardModal({
  message,
  conversations,
  onClose,
  onConfirm,
}: {
  message: MessageRecord | null;
  conversations: ConversationSummary[];
  onClose: () => void;
  onConfirm: (targetIds: string[]) => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);

  useEffect(() => {
    setSelected([]);
  }, [message]);

  if (!message) return null;

  const toggle = (id: string) =>
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Forward message"
    >
      <div
        className="glass-panel-strong w-full max-w-md rounded-2xl p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Forward className="h-4 w-4 text-[var(--accent-400)]" />
            <h2 className="font-display text-base font-bold">Forward Message</h2>
          </div>
          <button type="button" onClick={onClose} className="cursor-pointer p-1">
            <X className="h-4 w-4" />
          </button>
        </div>

        <p
          className="rounded-xl border border-[var(--glass-border)] p-3 text-xs truncate"
          style={{ background: "var(--input-bg)", color: "var(--text-secondary)" }}
        >
          {message.body}
        </p>

        <div className="max-h-60 overflow-y-auto space-y-1">
          {conversations.map((c) => {
            const label = c.peer?.displayName ?? c.title ?? "Conversation";
            const active = selected.includes(c.id);
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => toggle(c.id)}
                style={
                  active
                    ? {
                        background:
                          "color-mix(in srgb, var(--accent-500) 18%, var(--glass-surface-hover))",
                        borderColor: "var(--accent-500)",
                      }
                    : { borderColor: "transparent" }
                }
                className="flex w-full cursor-pointer items-center gap-3 rounded-xl border p-2.5 text-left hover:bg-[var(--glass-surface-hover)]"
              >
                <Avatar name={label} src={c.peer?.avatarUrl ?? c.avatarUrl} size="sm" />
                <span className="flex-1 truncate text-sm font-medium">{label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={selected.length === 0}
            onClick={() => onConfirm(selected)}
          >
            Forward ({selected.length})
          </Button>
        </div>
      </div>
    </div>
  );
}

export function ReportModal({
  target,
  onClose,
  onSubmit,
}: {
  target: { targetType: "user" | "message"; targetId: string; label: string } | null;
  onClose: () => void;
  onSubmit: (payload: {
    targetType: "user" | "message";
    targetId: string;
    reason: string;
    details?: string;
  }) => Promise<void>;
}) {
  const [reason, setReason] = useState("Spam or unwanted messages");
  const [details, setDetails] = useState("");
  const [submitting, setSubmitting] = useState(false);

  if (!target) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Submit report"
    >
      <div
        className="glass-panel-strong w-full max-w-md rounded-2xl p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-red-400">
            <Flag className="h-4 w-4" />
            <h2 className="font-display text-base font-bold">Report {target.label}</h2>
          </div>
          <button type="button" onClick={onClose} className="cursor-pointer p-1">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="report-reason">Reason</Label>
          <select
            id="report-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="h-11 w-full rounded-xl border border-[var(--glass-border)] px-3 text-sm outline-none"
            style={{ background: "var(--input-bg)", color: "var(--text-primary)" }}
          >
            <option>Spam or unwanted messages</option>
            <option>Harassment or abuse</option>
            <option>Impersonation or scam</option>
            <option>Harmful or illegal content</option>
            <option>Other</option>
          </select>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="report-details">Additional context (optional)</Label>
          <Textarea
            id="report-details"
            value={details}
            onChange={(e) => setDetails(e.target.value)}
            placeholder="Describe what happened..."
          />
        </div>

        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            size="sm"
            loading={submitting}
            onClick={async () => {
              setSubmitting(true);
              await onSubmit({
                targetType: target.targetType,
                targetId: target.targetId,
                reason,
                details: details.trim() || undefined,
              });
              setSubmitting(false);
              setDetails("");
              onClose();
            }}
          >
            Submit report
          </Button>
        </div>
      </div>
    </div>
  );
}
