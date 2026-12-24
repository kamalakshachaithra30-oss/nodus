"use client";

import React from "react";
import { motion } from "framer-motion";

interface TypingIndicatorBubbleProps {
  senderName?: string;
}

/**
 * WhatsApp-style incoming chat bubble with three smoothly waving dots.
 * Renders inside the active conversation timeline whenever the peer is typing.
 */
export function TypingIndicatorBubble({ senderName }: TypingIndicatorBubbleProps) {
  const label = senderName ? `${senderName} is typing` : "Typing";
  return (
    <motion.div
      layout="position"
      initial={{ opacity: 0, y: 8, scale: 0.94 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 6, scale: 0.94 }}
      transition={{ duration: 0.18, ease: "easeOut" }}
      className="flex items-end justify-start px-1 py-0.5"
      role="status"
      aria-live="polite"
      aria-label={label}
    >
      <div
        className="inline-flex h-10 items-center gap-1.5 rounded-2xl rounded-bl-md border px-4 shadow-sm"
        style={{
          background: "var(--bubble-incoming)",
          borderColor: "var(--glass-border)",
        }}
      >
        <span className="typing-dot" aria-hidden="true" />
        <span className="typing-dot" aria-hidden="true" />
        <span className="typing-dot" aria-hidden="true" />
      </div>
    </motion.div>
  );
}
