"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { AccentColor, ThemeMode } from "@nodus/shared-types";

interface UiState {
  theme: ThemeMode;
  accentColor: AccentColor;
  reducedMotion: boolean;
  sidebarCollapsed: boolean;
  searchOpen: boolean;
  mobileMenuOpen: boolean;
  setTheme: (theme: ThemeMode) => void;
  setAccentColor: (accent: AccentColor) => void;
  setReducedMotion: (reduced: boolean) => void;
  toggleSidebar: () => void;
  setSearchOpen: (open: boolean) => void;
  setMobileMenuOpen: (open: boolean) => void;
}

export const useUiStore = create<UiState>()(
  persist(
    (set) => ({
      theme: "dark",
      accentColor: "cobalt",
      reducedMotion: false,
      sidebarCollapsed: false,
      searchOpen: false,
      mobileMenuOpen: false,
      setTheme: (theme) => set({ theme }),
      setAccentColor: (accentColor) => set({ accentColor }),
      setReducedMotion: (reducedMotion) => set({ reducedMotion }),
      toggleSidebar: () =>
        set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
      setSearchOpen: (searchOpen) => set({ searchOpen }),
      setMobileMenuOpen: (mobileMenuOpen) => set({ mobileMenuOpen }),
    }),
    {
      name: "nodus-ui-prefs",
      partialize: (state) => ({
        theme: state.theme,
        accentColor: state.accentColor,
        reducedMotion: state.reducedMotion,
        sidebarCollapsed: state.sidebarCollapsed,
      }),
    }
  )
);
