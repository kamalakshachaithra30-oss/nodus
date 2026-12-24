"use client";

import React from "react";
import {
  Archive,
  Bell,
  BellOff,
  Eraser,
  Flag,
  Pin,
  Search,
  ShieldBan,
  Trash2,
  X,
} from "lucide-react";
import type { ConversationSummary, MessageRecord } from "@nodus/shared-types";
import { Avatar } from "@/components/ui/avatar";
import { Input } from "@/components/ui/form-controls";
import { TransportPill } from "@/components/ui/status";

function formatLastSeen(iso: string | null): string {
  if (!iso) return "Offline";
  try {
    return `Last seen ${new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(iso))}`;
  } catch {
    return "Offline";
  }
}

export function ConversationDetailsPanel({
  conversation,
  pinnedMessages,
  searchQuery,
  searchResults,
  onSearchChange,
  onClose,
  onToggleMute,
  onToggleArchive,
  onClearHistory,
  onDeleteConversation,
  onToggleBlock,
  onReportUser,
}: {
  conversation: ConversationSummary;
  pinnedMessages: MessageRecord[];
  searchQuery: string;
  searchResults: MessageRecord[];
  onSearchChange: (q: string) => void;
  onClose: () => void;
  onToggleMute: () => void;
  onToggleArchive: () => void;
  onClearHistory: () => void;
  onDeleteConversation: () => void;
  onToggleBlock: () => void;
  onReportUser: () => void;
}) {
  const peer = conversation.peer;
  const isMuted =
    Boolean(conversation.mutedUntil) &&
    new Date(conversation.mutedUntil!).getTime() > Date.now();

  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto p-4">
      <div className="flex items-center justify-between border-b border-[var(--glass-border)] pb-3">
        <h3 className="font-display text-sm font-bold">Conversation Info</h3>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close details panel"
          className="cursor-pointer rounded-lg p-1 hover:bg-[var(--glass-surface-hover)]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Peer Profile */}
      <div className="flex flex-col items-center text-center gap-2 py-2">
        <Avatar
          name={peer?.displayName ?? conversation.title ?? "Chat"}
          src={peer?.avatarUrl ?? conversation.avatarUrl}
          size="xl"
          presence={peer?.isOnline ? "online" : "offline"}
        />
        <div>
          <p className="font-display text-base font-bold">
            {peer?.displayName ?? conversation.title ?? "Conversation"}
          </p>
          {peer && (
            <p className="font-mono text-xs" style={{ color: "var(--accent-400)" }}>
              @{peer.username}
            </p>
          )}
          <p className="mt-1 text-xs" style={{ color: "var(--text-secondary)" }}>
            {peer?.isOnline ? "Online" : formatLastSeen(peer?.lastSeenAt ?? null)}
          </p>
        </div>
        {peer?.bio && (
          <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            {peer.bio}
          </p>
        )}
        <TransportPill mode="cloud" label="Unified Timeline" />
      </div>

      {/* Search within Conversation */}
      <div className="space-y-2">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2"
            style={{ color: "var(--text-muted)" }}
          />
          <Input
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search in conversation..."
            className="h-9 pl-8 text-xs"
          />
        </div>
        {searchQuery.trim() && (
          <div className="max-h-36 overflow-y-auto space-y-1 rounded-xl border border-[var(--glass-border)] p-2" style={{ background: "var(--input-bg)" }}>
            {searchResults.length === 0 ? (
              <p className="text-[11px] text-center py-2" style={{ color: "var(--text-muted)" }}>
                No matches
              </p>
            ) : (
              searchResults.map((m) => (
                <p key={m.id} className="truncate text-[11px] py-1 border-b border-[var(--glass-border)] last:border-0">
                  {m.body}
                </p>
              ))
            )}
          </div>
        )}
      </div>

      {/* Pinned Messages */}
      <div className="space-y-2">
        <p
          className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-muted)" }}
        >
          <Pin className="h-3 w-3" /> Pinned ({pinnedMessages.length})
        </p>
        {pinnedMessages.length === 0 ? (
          <p className="text-xs" style={{ color: "var(--text-muted)" }}>
            No pinned messages yet.
          </p>
        ) : (
          <ul className="space-y-1.5">
            {pinnedMessages.map((pm) => (
              <li
                key={pm.id}
                className="rounded-xl border border-[var(--glass-border)] p-2.5 text-xs truncate"
                style={{ background: "var(--input-bg)" }}
              >
                {pm.body}
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Conversation Actions */}
      <div className="space-y-1 border-t border-[var(--glass-border)] pt-3 text-xs">
        <button
          type="button"
          onClick={onToggleMute}
          className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 hover:bg-[var(--glass-surface-hover)]"
        >
          {isMuted ? <Bell className="h-4 w-4" /> : <BellOff className="h-4 w-4" />}
          <span>{isMuted ? "Unmute notifications" : "Mute notifications"}</span>
        </button>
        <button
          type="button"
          onClick={onToggleArchive}
          className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 hover:bg-[var(--glass-surface-hover)]"
        >
          <Archive className="h-4 w-4" />
          <span>{conversation.isArchived ? "Unarchive chat" : "Archive chat"}</span>
        </button>
        <button
          type="button"
          onClick={onClearHistory}
          className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 hover:bg-[var(--glass-surface-hover)]"
        >
          <Eraser className="h-4 w-4" />
          <span>Clear chat history</span>
        </button>
        <button
          type="button"
          onClick={onDeleteConversation}
          className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-red-400 hover:bg-red-500/10"
        >
          <Trash2 className="h-4 w-4" />
          <span>Delete from inbox</span>
        </button>
        {peer && (
          <>
            <button
              type="button"
              onClick={onToggleBlock}
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-red-400 hover:bg-red-500/10"
            >
              <ShieldBan className="h-4 w-4" />
              <span>{peer.isBlockedByMe ? "Unblock user" : "Block user"}</span>
            </button>
            <button
              type="button"
              onClick={onReportUser}
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-red-400 hover:bg-red-500/10"
            >
              <Flag className="h-4 w-4" />
              <span>Report user</span>
            </button>
          </>
        )}
      </div>

      {/* Honest Encryption Notice */}
      <div
        className="mt-auto rounded-xl border border-[var(--glass-border)] p-3 text-[11px] leading-relaxed"
        style={{ background: "var(--input-bg)", color: "var(--text-muted)" }}
      >
        Messages use TLS/WSS transport security and strict access control today. Full device-to-device E2EE arrives in Phases 4–6.
      </div>
    </div>
  );
}
