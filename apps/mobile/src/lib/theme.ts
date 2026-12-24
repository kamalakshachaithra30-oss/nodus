import type { AccentColor } from "@nodus/shared-types";

export const ACCENT_PALETTES: Record<AccentColor, { main: string; deep: string; soft: string }> = {
  cobalt: { main: "#3b82f6", deep: "#2563eb", soft: "rgba(59,130,246,0.18)" },
  violet: { main: "#8b5cf6", deep: "#7c3aed", soft: "rgba(139,92,246,0.18)" },
  cyan: { main: "#06b6d4", deep: "#0891b2", soft: "rgba(6,182,212,0.18)" },
  emerald: { main: "#10b981", deep: "#059669", soft: "rgba(16,185,129,0.18)" },
  amber: { main: "#f59e0b", deep: "#d97706", soft: "rgba(245,158,11,0.18)" },
  rose: { main: "#f43f5e", deep: "#e11d48", soft: "rgba(244,63,94,0.18)" },
};

export interface MobileThemeTokens {
  isDark: boolean;
  bgGradient: [string, string, string];
  glassSurface: string;
  glassStrong: string;
  glassBorder: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  bubbleIncoming: string;
  inputBg: string;
  danger: string;
  success: string;
  warning: string;
  accent: { main: string; deep: string; soft: string };
}

export function buildMobileTheme(isDark: boolean, accentColor: AccentColor): MobileThemeTokens {
  const accent = ACCENT_PALETTES[accentColor] ?? ACCENT_PALETTES.cobalt;
  if (isDark) {
    return {
      isDark: true,
      bgGradient: ["#070b14", "#0e1526", "#0b1120"],
      glassSurface: "rgba(255,255,255,0.06)",
      glassStrong: "rgba(14,21,38,0.86)",
      glassBorder: "rgba(255,255,255,0.12)",
      textPrimary: "#f8fafc",
      textSecondary: "#cbd5e1",
      textMuted: "#64748b",
      bubbleIncoming: "rgba(255,255,255,0.09)",
      inputBg: "rgba(255,255,255,0.07)",
      danger: "#f87171",
      success: "#34d399",
      warning: "#fbbf24",
      accent,
    };
  }
  return {
    isDark: false,
    bgGradient: ["#eef2ff", "#f8fafc", "#e0f2fe"],
    glassSurface: "rgba(255,255,255,0.72)",
    glassStrong: "rgba(255,255,255,0.92)",
    glassBorder: "rgba(15,23,42,0.10)",
    textPrimary: "#0f172a",
    textSecondary: "#334155",
    textMuted: "#64748b",
    bubbleIncoming: "rgba(255,255,255,0.92)",
    inputBg: "rgba(15,23,42,0.05)",
    danger: "#dc2626",
    success: "#059669",
    warning: "#d97706",
    accent,
  };
}
