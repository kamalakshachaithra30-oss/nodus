"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { motion } from "framer-motion";
import {
  AlertCircle,
  Bookmark,
  Check,
  CheckCheck,
  CheckSquare,
  Clock,
  Copy,
  Flag,
  Forward,
  MoreHorizontal,
  Pencil,
  Pin,
  RefreshCw,
  Reply,
  Smile,
  Square,
  Trash2,
} from "lucide-react";
import type { MessageRecord } from "@nodus/shared-types";
import { cn } from "@/lib/utils";
import { EmojiPicker } from "./emoji-picker";

function formatTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return "";
  }
}

function DeliveryTicks({ status }: { status: MessageRecord["deliveryStatus"] }) {
  switch (status) {
    case "saving_local":
      return (
        <span className="inline-flex items-center gap-0.5 opacity-75" title="Saving locally">
          <Clock className="h-3 w-3 animate-pulse" aria-label="Saving locally" />
        </span>
      );
    case "saved_local":
      return (
        <span className="inline-flex items-center gap-0.5 opacity-80" title="Saved locally on this device">
          <Clock className="h-3 w-3" aria-label="Saved locally" />
        </span>
      );
    case "waiting_connection":
    case "waiting_nearby":
    case "pending":
      return (
        <span className="inline-flex items-center gap-0.5 text-amber-200" title="Waiting for connection (queued offline)">
          <Clock className="h-3 w-3" aria-label="Waiting for connection" />
        </span>
      );
    case "establishing_direct":
    case "sending_direct":
    case "syncing":
    case "sending":
      return (
        <span className="inline-flex items-center gap-0.5 opacity-85" title="Sending / synchronizing">
          <RefreshCw className="h-3 w-3 animate-spin" aria-label="Sending" />
        </span>
      );
    case "accepted_nearby":
    case "waiting_server_sync":
      return (
        <span className="inline-flex items-center gap-0.5 text-cyan-200" title="Accepted directly by nearby device (awaiting server sync)">
          <Check className="h-3.5 w-3.5" aria-label="Accepted nearby" />
        </span>
      );
    case "server_stored":
    case "server_synced":
      return (
        <span className="inline-flex items-center gap-0.5 opacity-85" title="Accepted by server">
          <Check className="h-3.5 w-3.5" aria-label="Server accepted" />
        </span>
      );
    case "delivered":
      return (
        <span className="inline-flex items-center gap-0.5 opacity-95" title="Delivered to recipient device">
          <CheckCheck className="h-3.5 w-3.5" aria-label="Delivered" />
        </span>
      );
    case "read":
      return (
        <span className="inline-flex items-center gap-0.5 text-cyan-200" title="Read by recipient">
          <CheckCheck className="h-3.5 w-3.5" aria-label="Read" />
        </span>
      );
    case "failed":
      return (
        <span className="inline-flex items-center gap-0.5 text-red-300" title="Synchronization failed">
          <AlertCircle className="h-3.5 w-3.5" aria-label="Failed" />
        </span>
      );
  }
}

interface MessageBubbleProps {
  message: MessageRecord;
  isOwn: boolean;
  selectionMode: boolean;
  selected: boolean;
  onToggleSelect: (id: string) => void;
  onReply: (message: MessageRecord) => void;
  onEdit: (message: MessageRecord) => void;
  onDelete: (message: MessageRecord, scope: "me" | "everyone") => void;
  onForward: (message: MessageRecord) => void;
  onCopy: (message: MessageRecord) => void;
  onReact: (messageId: string, emoji: string) => void;
  onTogglePin: (message: MessageRecord) => void;
  onToggleBookmark: (message: MessageRecord) => void;
  onReport: (message: MessageRecord) => void;
  onRetry: (message: MessageRecord) => void;
}

interface PopoverCoords {
  top: number;
  left: number;
  maxHeight: number;
}

const VIEWPORT_PAD = 8;
const POPOVER_GAP = 6;

function findScrollBoundary(el: HTMLElement | null): { top: number; bottom: number } {
  const vwFallback = { top: VIEWPORT_PAD, bottom: window.innerHeight - VIEWPORT_PAD };
  let node = el?.parentElement ?? null;
  while (node && node !== document.body) {
    const style = window.getComputedStyle(node);
    const overflowY = style.overflowY;
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "clip") {
      const rect = node.getBoundingClientRect();
      return {
        top: Math.max(VIEWPORT_PAD, rect.top + VIEWPORT_PAD),
        bottom: Math.min(window.innerHeight - VIEWPORT_PAD, rect.bottom - VIEWPORT_PAD),
      };
    }
    node = node.parentElement;
  }
  return vwFallback;
}

function computePopoverCoords(
  triggerRect: DOMRect,
  popoverWidth: number,
  popoverHeight: number,
  alignEnd: boolean,
  bounds: { top: number; bottom: number }
): PopoverCoords {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const safeTop = Math.max(VIEWPORT_PAD, bounds.top);
  const safeBottom = Math.min(vh - VIEWPORT_PAD, bounds.bottom);
  const paneHeight = Math.max(120, safeBottom - safeTop);

  // Measure space strictly inside the scrollable message pane so the menu
  // never overlaps or slips behind the conversation header or composer.
  const spaceAboveInPane = Math.max(0, triggerRect.top - safeTop - POPOVER_GAP);
  const spaceBelowInPane = Math.max(0, safeBottom - triggerRect.bottom - POPOVER_GAP);

  let openBelow: boolean;
  if (spaceBelowInPane >= popoverHeight) {
    openBelow = true;
  } else if (spaceAboveInPane >= popoverHeight) {
    openBelow = false;
  } else {
    openBelow = spaceBelowInPane >= spaceAboveInPane;
  }

  const sideSpace = openBelow ? spaceBelowInPane : spaceAboveInPane;
  const maxHeight = Math.min(
    paneHeight,
    Math.max(sideSpace >= 120 ? sideSpace : paneHeight, 120)
  );
  const effectiveHeight = Math.min(popoverHeight, maxHeight);

  let top = openBelow
    ? triggerRect.bottom + POPOVER_GAP
    : triggerRect.top - POPOVER_GAP - effectiveHeight;

  // Strictly clamp within the visible message pane (and viewport fallback)
  top = Math.min(Math.max(safeTop, top), Math.max(safeTop, safeBottom - effectiveHeight));

  const preferredLeft = alignEnd
    ? triggerRect.right - popoverWidth
    : triggerRect.left;
  const left = Math.min(
    Math.max(VIEWPORT_PAD, preferredLeft),
    Math.max(VIEWPORT_PAD, vw - popoverWidth - VIEWPORT_PAD)
  );

  return { top, left, maxHeight };
}

export function MessageBubble({
  message,
  isOwn,
  selectionMode,
  selected,
  onToggleSelect,
  onReply,
  onEdit,
  onDelete,
  onForward,
  onCopy,
  onReact,
  onTogglePin,
  onToggleBookmark,
  onReport,
  onRetry,
}: MessageBubbleProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [reactOpen, setReactOpen] = useState(false);
  const [menuCoords, setMenuCoords] = useState<PopoverCoords | null>(null);
  const [reactCoords, setReactCoords] = useState<PopoverCoords | null>(null);

  const reactBtnRef = useRef<HTMLButtonElement | null>(null);
  const menuBtnRef = useRef<HTMLButtonElement | null>(null);
  const reactPopoverRef = useRef<HTMLDivElement | null>(null);
  const menuPopoverRef = useRef<HTMLDivElement | null>(null);

  const closeAll = useCallback(() => {
    setMenuOpen(false);
    setReactOpen(false);
  }, []);

  const updateMenuPosition = useCallback(() => {
    const btn = menuBtnRef.current;
    const pop = menuPopoverRef.current;
    if (!btn || !pop) return;
    const rect = btn.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    const bounds = findScrollBoundary(btn);
    setMenuCoords(
      computePopoverCoords(
        rect,
        popRect.width || 176,
        pop.scrollHeight || popRect.height || 260,
        isOwn,
        bounds
      )
    );
  }, [isOwn]);

  const updateReactPosition = useCallback(() => {
    const btn = reactBtnRef.current;
    const pop = reactPopoverRef.current;
    if (!btn || !pop) return;
    const rect = btn.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    const bounds = findScrollBoundary(btn);
    setReactCoords(
      computePopoverCoords(
        rect,
        popRect.width || 220,
        popRect.height || 40,
        isOwn,
        bounds
      )
    );
  }, [isOwn]);

  useLayoutEffect(() => {
    if (menuOpen) {
      updateMenuPosition();
    } else {
      setMenuCoords(null);
    }
  }, [menuOpen, updateMenuPosition]);

  useLayoutEffect(() => {
    if (reactOpen) {
      updateReactPosition();
    } else {
      setReactCoords(null);
    }
  }, [reactOpen, updateReactPosition]);

  useEffect(() => {
    if (!menuOpen && !reactOpen) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        menuBtnRef.current?.contains(target) ||
        menuPopoverRef.current?.contains(target) ||
        reactBtnRef.current?.contains(target) ||
        reactPopoverRef.current?.contains(target)
      ) {
        return;
      }
      closeAll();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeAll();
    };

    const handleScroll = (e: Event) => {
      // Allow scrolling inside the popover itself on short screens
      if (menuPopoverRef.current?.contains(e.target as Node)) return;
      closeAll();
    };

    const handleResize = () => closeAll();

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("resize", handleResize);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", handleResize);
    };
  }, [menuOpen, reactOpen, closeAll]);

  const isDeleted = Boolean(message.deletedForAllAt);
  const anyPopoverOpen = menuOpen || reactOpen;

  return (
    <motion.div
      layout="position"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.16 }}
      className={cn(
        "group relative flex items-end gap-2 px-1 py-0.5",
        isOwn ? "justify-end" : "justify-start",
        selected && "rounded-xl bg-[var(--glass-surface-hover)]"
      )}
      onClick={() => {
        if (selectionMode) onToggleSelect(message.id);
      }}
    >
      {selectionMode && (
        <button
          type="button"
          className="mb-2 cursor-pointer text-[var(--accent-400)] shrink-0"
          aria-label={selected ? "Deselect message" : "Select message"}
        >
          {selected ? <CheckSquare className="h-4 w-4" /> : <Square className="h-4 w-4" />}
        </button>
      )}

      {/* Action cluster on hover (Desktop) */}
      {!isDeleted && !selectionMode && (
        <div
          className={cn(
            "relative flex items-center gap-0.5 transition-opacity group-hover:opacity-100 focus-within:opacity-100",
            anyPopoverOpen ? "opacity-100" : "opacity-0",
            isOwn ? "order-first" : "order-last"
          )}
        >
          <button
            ref={reactBtnRef}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setReactOpen((v) => !v);
              setMenuOpen(false);
            }}
            aria-label="Add reaction"
            aria-expanded={reactOpen}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg hover:bg-[var(--glass-surface-hover)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <Smile className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onReply(message);
            }}
            aria-label="Reply"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg hover:bg-[var(--glass-surface-hover)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <Reply className="h-3.5 w-3.5" />
          </button>
          <button
            ref={menuBtnRef}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen((v) => !v);
              setReactOpen(false);
            }}
            aria-label="More message actions"
            aria-expanded={menuOpen}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg hover:bg-[var(--glass-surface-hover)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <MoreHorizontal className="h-3.5 w-3.5" />
          </button>

          {reactOpen &&
            typeof document !== "undefined" &&
            createPortal(
              <div
                ref={reactPopoverRef}
                className="fixed z-[999]"
                style={
                  reactCoords
                    ? { top: reactCoords.top, left: reactCoords.left }
                    : { top: -9999, left: -9999, visibility: "hidden" }
                }
                onClick={(e) => e.stopPropagation()}
              >
                <EmojiPicker
                  quickOnly
                  onSelect={(emoji) => {
                    onReact(message.id, emoji);
                    setReactOpen(false);
                  }}
                />
              </div>,
              document.body
            )}

          {menuOpen &&
            typeof document !== "undefined" &&
            createPortal(
              <div
                ref={menuPopoverRef}
                role="menu"
                className="glass-panel-strong fixed z-[999] w-44 overflow-y-auto rounded-xl p-1.5 text-xs shadow-xl"
                style={
                  menuCoords
                    ? {
                        top: menuCoords.top,
                        left: menuCoords.left,
                        maxHeight: menuCoords.maxHeight,
                      }
                    : { top: -9999, left: -9999, visibility: "hidden" }
                }
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  onClick={() => {
                    onCopy(message);
                    setMenuOpen(false);
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-[var(--glass-surface-hover)]"
                >
                  <Copy className="h-3.5 w-3.5" /> Copy text
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onForward(message);
                    setMenuOpen(false);
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-[var(--glass-surface-hover)]"
                >
                  <Forward className="h-3.5 w-3.5" /> Forward
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onTogglePin(message);
                    setMenuOpen(false);
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-[var(--glass-surface-hover)]"
                >
                  <Pin className="h-3.5 w-3.5" /> {message.isPinned ? "Unpin" : "Pin"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onToggleBookmark(message);
                    setMenuOpen(false);
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-[var(--glass-surface-hover)]"
                >
                  <Bookmark className="h-3.5 w-3.5" />{" "}
                  {message.isBookmarked ? "Remove bookmark" : "Bookmark"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onToggleSelect(message.id);
                    setMenuOpen(false);
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-[var(--glass-surface-hover)]"
                >
                  <CheckSquare className="h-3.5 w-3.5" /> Select
                </button>
                {isOwn && (
                  <button
                    type="button"
                    onClick={() => {
                      onEdit(message);
                      setMenuOpen(false);
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-[var(--glass-surface-hover)]"
                  >
                    <Pencil className="h-3.5 w-3.5" /> Edit
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    onDelete(message, "me");
                    setMenuOpen(false);
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-[var(--glass-surface-hover)]"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Delete for me
                </button>
                {isOwn && (
                  <button
                    type="button"
                    onClick={() => {
                      onDelete(message, "everyone");
                      setMenuOpen(false);
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-red-400 hover:bg-red-500/10"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Delete for everyone
                  </button>
                )}
                {!isOwn && (
                  <button
                    type="button"
                    onClick={() => {
                      onReport(message);
                      setMenuOpen(false);
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-red-400 hover:bg-red-500/10"
                  >
                    <Flag className="h-3.5 w-3.5" /> Report
                  </button>
                )}
              </div>,
              document.body
            )}
        </div>
      )}

      {/* Message Bubble */}
      <div className={cn("max-w-[82%] sm:max-w-[70%] space-y-1")}>
        <div
          style={
            isDeleted
              ? {
                  background: "var(--input-bg)",
                  borderColor: "var(--glass-border)",
                  color: "var(--text-muted)",
                }
              : isOwn
                ? {
                    background:
                      "linear-gradient(135deg, var(--accent-500), var(--accent-600))",
                    color: "#ffffff",
                    borderColor: "color-mix(in srgb, var(--accent-400) 40%, transparent)",
                  }
                : {
                    background: "var(--bubble-incoming)",
                    color: "var(--text-primary)",
                    borderColor: "var(--glass-border)",
                  }
          }
          className={cn(
            "relative rounded-2xl border px-3.5 py-2.5 shadow-sm",
            isOwn ? "rounded-br-md" : "rounded-bl-md"
          )}
        >
          {message.forwardedFromId && !isDeleted && (
            <p className="mb-1 flex items-center gap-1 text-[10px] font-medium opacity-75">
              <Forward className="h-3 w-3" /> Forwarded
            </p>
          )}

          {message.replyPreview && !isDeleted && (
            <div
              className="mb-2 rounded-xl border-l-2 px-2.5 py-1.5 text-[11px]"
              style={{
                borderColor: isOwn ? "rgba(255,255,255,0.65)" : "var(--accent-400)",
                background: isOwn ? "rgba(255,255,255,0.14)" : "var(--input-bg)",
              }}
            >
              <p className="font-semibold truncate">{message.replyPreview.senderName}</p>
              <p className="truncate opacity-80">
                {message.replyPreview.isDeleted
                  ? "Deleted message"
                  : message.replyPreview.body}
              </p>
            </div>
          )}

          <p className={cn("whitespace-pre-wrap break-words text-sm leading-relaxed", isDeleted && "italic text-xs")}>
            {isDeleted ? "This message was deleted." : message.body}
          </p>

          <div
            className={cn(
              "mt-1 flex items-center justify-end gap-1.5 text-[10px]",
              isOwn ? "text-white/80" : "text-[var(--text-muted)]"
            )}
          >
            {message.isPinned && <Pin className="h-2.5 w-2.5" aria-label="Pinned" />}
            {message.isBookmarked && (
              <Bookmark className="h-2.5 w-2.5" aria-label="Bookmarked" />
            )}
            {message.editedAt && !isDeleted && <span>edited</span>}
            <span>{formatTime(message.clientCreatedAt)}</span>
            {isOwn && !isDeleted && <DeliveryTicks status={message.deliveryStatus} />}
          </div>
        </div>

        {/* Retry button if send failed */}
        {isOwn && message.deliveryStatus === "failed" && (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => onRetry(message)}
              className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-red-400 hover:underline"
            >
              <RefreshCw className="h-3 w-3" /> Failed — tap to retry
            </button>
          </div>
        )}

        {/* Reactions */}
        {message.reactions.length > 0 && (
          <div className={cn("flex flex-wrap gap-1", isOwn ? "justify-end" : "justify-start")}>
            {message.reactions.map((r) => (
              <button
                key={r.emoji}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onReact(message.id, r.emoji);
                }}
                style={
                  r.reactedByMe
                    ? {
                        borderColor: "var(--accent-500)",
                        background:
                          "color-mix(in srgb, var(--accent-500) 18%, var(--glass-surface))",
                      }
                    : {
                        borderColor: "var(--glass-border)",
                        background: "var(--glass-surface)",
                      }
                }
                className="inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-transform active:scale-95"
              >
                <span>{r.emoji}</span>
                <span className="text-[11px] font-medium">{r.count}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </motion.div>
  );
}
