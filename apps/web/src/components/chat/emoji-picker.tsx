"use client";

import React from "react";

const EMOJI_GROUPS = [
  {
    label: "Quick",
    emojis: ["👍", "❤️", "😂", "🔥", "🎉", "🙏", "👏", "😮", "😢", "💯", "✨", "🚀"],
  },
  {
    label: "Faces",
    emojis: ["😀", "😄", "😁", "😊", "😉", "😍", "🤔", "😎", "🥳", "😴", "😅", "🤝"],
  },
  {
    label: "Symbols",
    emojis: ["✅", "⚡", "💡", "📌", "📎", "🔒", "🌐", "📡", "⏰", "🎯", "💬", "⭐"],
  },
];

export function EmojiPicker({
  onSelect,
  quickOnly = false,
}: {
  onSelect: (emoji: string) => void;
  quickOnly?: boolean;
}) {
  if (quickOnly) {
    return (
      <div className="glass-panel-strong flex items-center gap-1 rounded-full px-2 py-1">
        {EMOJI_GROUPS[0]!.emojis.slice(0, 6).map((emoji) => (
          <button
            key={emoji}
            type="button"
            onClick={() => onSelect(emoji)}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-base transition-transform hover:scale-125 hover:bg-[var(--glass-surface-hover)]"
            aria-label={`React with ${emoji}`}
          >
            {emoji}
          </button>
        ))}
      </div>
    );
  }

  return (
    <div className="glass-panel-strong w-64 rounded-2xl p-3 space-y-2.5">
      {EMOJI_GROUPS.map((group) => (
        <div key={group.label}>
          <p
            className="mb-1 text-[10px] font-semibold uppercase tracking-wider"
            style={{ color: "var(--text-muted)" }}
          >
            {group.label}
          </p>
          <div className="grid grid-cols-6 gap-1">
            {group.emojis.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => onSelect(emoji)}
                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-lg transition-transform hover:scale-110 hover:bg-[var(--glass-surface-hover)]"
                aria-label={`Insert ${emoji}`}
              >
                {emoji}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
