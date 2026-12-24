"use client";

import React, { useEffect, useRef, useState } from "react";
import { Paperclip, Send, Smile, X } from "lucide-react";
import { toast } from "sonner";
import { MAX_MESSAGE_LENGTH, type MessageRecord } from "@nodus/shared-types";
import { validateAttachmentDraft } from "@/lib/offline/attachment-store";
import { EmojiPicker } from "./emoji-picker";

interface MessageComposerProps {
  conversationId: string;
  initialDraft?: string | null;
  disabled?: boolean;
  disabledReason?: string;
  replyTo: MessageRecord | null;
  editingMessage: MessageRecord | null;
  onCancelReply: () => void;
  onCancelEdit: () => void;
  onSend: (text: string) => void;
  onSaveEdit: (messageId: string, text: string) => void;
  onDraftChange: (text: string) => void;
  onTypingChange: (isTyping: boolean) => void;
}

export function MessageComposer({
  conversationId,
  initialDraft,
  disabled,
  disabledReason,
  replyTo,
  editingMessage,
  onCancelReply,
  onCancelEdit,
  onSend,
  onSaveEdit,
  onDraftChange,
  onTypingChange,
}: MessageComposerProps) {
  const [text, setText] = useState(initialDraft ?? "");
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [draftAttachment, setDraftAttachment] = useState<File | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const typingTimerRef = useRef<number | null>(null);
  const isTypingRef = useRef(false);

  // Restore draft when switching conversations
  useEffect(() => {
    const saved =
      typeof window !== "undefined"
        ? window.localStorage.getItem(`nodus_draft_${conversationId}`)
        : null;
    setText(saved ?? initialDraft ?? "");
  }, [conversationId, initialDraft]);

  // Populate edit text
  useEffect(() => {
    if (editingMessage) {
      setText(editingMessage.body ?? "");
      textareaRef.current?.focus();
    }
  }, [editingMessage]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [text]);

  const stopTyping = () => {
    if (typingTimerRef.current) {
      window.clearTimeout(typingTimerRef.current);
      typingTimerRef.current = null;
    }
    if (isTypingRef.current) {
      isTypingRef.current = false;
      onTypingChange(false);
    }
  };

  const handleChange = (val: string) => {
    if (val.length > MAX_MESSAGE_LENGTH) return;
    setText(val);
    if (!editingMessage) {
      if (typeof window !== "undefined") {
        if (val.trim()) {
          window.localStorage.setItem(`nodus_draft_${conversationId}`, val);
        } else {
          window.localStorage.removeItem(`nodus_draft_${conversationId}`);
        }
      }
      onDraftChange(val);

      if (val.trim()) {
        if (!isTypingRef.current) {
          isTypingRef.current = true;
          onTypingChange(true);
        }
        if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current);
        typingTimerRef.current = window.setTimeout(stopTyping, 2500);
      } else {
        stopTyping();
      }
    }
  };

  const submit = () => {
    const trimmed = text.trim();
    if (!trimmed || disabled) return;
    stopTyping();

    if (editingMessage) {
      onSaveEdit(editingMessage.id, trimmed);
      setText("");
      return;
    }

    onSend(trimmed);
    setText("");
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(`nodus_draft_${conversationId}`);
    }
    onDraftChange("");
    setEmojiOpen(false);
  };

  const remaining = MAX_MESSAGE_LENGTH - text.length;

  return (
    <div className="relative border-t border-[var(--glass-border)] px-3 py-2.5 sm:px-4 pb-safe">
      {/* Reply / Edit Banner */}
      {(replyTo || editingMessage) && (
        <div
          className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-[var(--glass-border-strong)] px-3 py-2 text-xs"
          style={{ background: "var(--input-bg)" }}
        >
          <div className="min-w-0">
            <p className="font-semibold" style={{ color: "var(--accent-400)" }}>
              {editingMessage ? "Editing message" : "Replying to message"}
            </p>
            <p className="truncate" style={{ color: "var(--text-secondary)" }}>
              {(editingMessage ?? replyTo)?.body ?? "Message"}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (editingMessage) {
                onCancelEdit();
                setText("");
              } else {
                onCancelReply();
              }
            }}
            aria-label="Cancel"
            className="cursor-pointer rounded-lg p-1 hover:bg-[var(--glass-surface-hover)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {draftAttachment && (
        <div
          className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-[var(--glass-border)] px-3 py-1.5 text-xs"
          style={{ background: "var(--input-bg)" }}
        >
          <span className="truncate">
            {draftAttachment.name} ({Math.max(1, Math.round(draftAttachment.size / 1024))} KB · local only, upload in Phase 8)
          </span>
          <button
            type="button"
            onClick={() => setDraftAttachment(null)}
            className="cursor-pointer p-0.5"
            aria-label="Remove attachment preview"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {disabledReason && (
        <p className="mb-2 text-center text-xs text-amber-400">{disabledReason}</p>
      )}

      {/* Emoji Popover */}
      {emojiOpen && (
        <div className="absolute bottom-16 left-3 z-30">
          <EmojiPicker
            onSelect={(emoji) => {
              handleChange(`${text}${emoji}`);
              textareaRef.current?.focus();
            }}
          />
        </div>
      )}

      <div
        className="flex items-end gap-2 rounded-2xl border border-[var(--glass-border)] px-2 py-1.5"
        style={{ background: "var(--input-bg)" }}
      >
        <button
          type="button"
          onClick={() => setEmojiOpen((v) => !v)}
          disabled={disabled}
          aria-label="Toggle emoji picker"
          className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-xl hover:bg-[var(--glass-surface-hover)] disabled:opacity-40"
          style={{ color: "var(--text-secondary)" }}
        >
          <Smile className="h-5 w-5" />
        </button>

        <input
          ref={fileInputRef}
          type="file"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            const check = validateAttachmentDraft(file);
            if (!check.ok) {
              toast.error(check.error ?? "Invalid file.");
              return;
            }
            setDraftAttachment(file);
            toast.info(
              `${file.name} validated locally. Full server attachment upload arrives in Phase 8.`
            );
          }}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={disabled}
          aria-label="Select attachment (local preparation)"
          className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-xl hover:bg-[var(--glass-surface-hover)] disabled:opacity-40"
          style={{ color: "var(--text-secondary)" }}
        >
          <Paperclip className="h-4.5 w-4.5" />
        </button>

        <textarea
          ref={textareaRef}
          rows={1}
          value={text}
          disabled={disabled}
          onChange={(e) => handleChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={disabled ? "Messaging unavailable" : "Write a message..."}
          aria-label="Message input"
          className="max-h-36 min-h-[36px] flex-1 resize-none bg-transparent py-2 text-sm outline-none placeholder:text-[var(--text-muted)] disabled:cursor-not-allowed"
          style={{ color: "var(--text-primary)" }}
        />

        <button
          type="button"
          onClick={submit}
          disabled={disabled || !text.trim()}
          aria-label={editingMessage ? "Save edit" : "Send message"}
          style={{
            background: text.trim()
              ? "linear-gradient(135deg, var(--accent-500), var(--accent-600))"
              : "var(--glass-surface)",
            color: text.trim() ? "#fff" : "var(--text-muted)",
          }}
          className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-xl transition-transform active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Send className="h-4 w-4" />
        </button>
      </div>

      {remaining < 400 && (
        <p
          className="mt-1 text-right text-[10px]"
          style={{ color: remaining < 50 ? "var(--color-danger)" : "var(--text-muted)" }}
        >
          {remaining} characters remaining
        </p>
      )}
    </div>
  );
}
