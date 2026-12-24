import React, { createContext, useContext, useMemo, useState } from "react";
import { useColorScheme } from "react-native";
import type { AccentColor, ThemeMode } from "@nodus/shared-types";
import { buildMobileTheme, type MobileThemeTokens } from "@/lib/theme";

interface ThemeContextValue {
  mode: ThemeMode;
  accentColor: AccentColor;
  tokens: MobileThemeTokens;
  setMode: (mode: ThemeMode) => void;
  setAccentColor: (accent: AccentColor) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const system = useColorScheme();
  const [mode, setMode] = useState<ThemeMode>("dark");
  const [accentColor, setAccentColor] = useState<AccentColor>("cobalt");

  const isDark = mode === "system" ? system !== "light" : mode === "dark";
  const tokens = useMemo(() => buildMobileTheme(isDark, accentColor), [isDark, accentColor]);

  const value = useMemo(
    () => ({ mode, accentColor, tokens, setMode, setAccentColor }),
    [mode, accentColor, tokens]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside ThemeProvider.");
  return ctx;
}
