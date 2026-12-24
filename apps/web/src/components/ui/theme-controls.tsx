"use client";

import React from "react";
import { Monitor, Moon, Sun, Check } from "lucide-react";
import type { AccentColor, ThemeMode } from "@nodus/shared-types";
import { useUiStore } from "@/stores/ui-store";
import { cn } from "@/lib/utils";

const ACCENT_META: Array<{ id: AccentColor; label: string; swatch: string }> = [
  { id: "cobalt", label: "Cobalt", swatch: "#3B82F6" },
  { id: "violet", label: "Violet", swatch: "#8B5CF6" },
  { id: "cyan", label: "Cyan", swatch: "#06B6D4" },
  { id: "emerald", label: "Emerald", swatch: "#10B981" },
  { id: "amber", label: "Amber", swatch: "#F59E0B" },
  { id: "rose", label: "Rose", swatch: "#F43F5E" },
];

export function ThemeToggle({
  compact = false,
  onSelect,
}: {
  compact?: boolean;
  onSelect?: (mode: ThemeMode) => void;
}) {
  const { theme, setTheme } = useUiStore();

  const apply = (mode: ThemeMode) => {
    setTheme(mode);
    onSelect?.(mode);
  };

  if (compact) {
    const next: ThemeMode = theme === "dark" ? "light" : "dark";
    return (
      <button
        type="button"
        onClick={() => apply(next)}
        aria-label={`Switch to ${next} theme`}
        className="glass-panel glass-interactive flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl"
        style={{ color: "var(--text-primary)" }}
      >
        {theme === "light" ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
      </button>
    );
  }

  const options: Array<{ id: ThemeMode; label: string; Icon: typeof Moon }> = [
    { id: "dark", label: "Dark", Icon: Moon },
    { id: "light", label: "Light", Icon: Sun },
    { id: "system", label: "System", Icon: Monitor },
  ];

  return (
    <div
      className="inline-flex rounded-xl border border-[var(--glass-border)] p-1 gap-1"
      style={{ background: "var(--input-bg)" }}
      role="radiogroup"
      aria-label="Theme mode"
    >
      {options.map(({ id, label, Icon }) => {
        const active = theme === id;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => apply(id)}
            style={
              active
                ? {
                    background: "var(--glass-surface-strong)",
                    color: "var(--text-primary)",
                    borderColor: "var(--glass-border-strong)",
                  }
                : { color: "var(--text-secondary)", borderColor: "transparent" }
            }
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-all"
          >
            <Icon className="h-3.5 w-3.5" />
            <span>{label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function AccentPicker({
  onSelect,
}: {
  onSelect?: (accent: AccentColor) => void;
}) {
  const { accentColor, setAccentColor } = useUiStore();

  return (
    <div className="flex flex-wrap gap-2.5" role="radiogroup" aria-label="Accent color">
      {ACCENT_META.map(({ id, label, swatch }) => {
        const active = accentColor === id;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => {
              setAccentColor(id);
              onSelect?.(id);
            }}
            style={{
              borderColor: active ? swatch : "var(--glass-border)",
              background: active
                ? `color-mix(in srgb, ${swatch} 14%, var(--glass-surface))`
                : "var(--input-bg)",
              color: "var(--text-primary)",
            }}
            className={cn(
              "inline-flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium transition-all hover:scale-[1.02]"
            )}
          >
            <span
              style={{ backgroundColor: swatch }}
              className="flex h-4 w-4 items-center justify-center rounded-full"
            >
              {active && <Check className="h-2.5 w-2.5 text-white" />}
            </span>
            <span>{label}</span>
          </button>
        );
      })}
    </div>
  );
}
