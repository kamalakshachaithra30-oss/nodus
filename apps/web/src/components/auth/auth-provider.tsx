"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { Session, User } from "@supabase/supabase-js";
import type {
  DeviceRecord,
  DeviceSessionRecord,
  Profile,
  UserSettings,
} from "@nodus/shared-types";
import { apiRequest } from "@/lib/api-client";
import {
  detectDeviceName,
  detectPlatform,
  getOrCreateDeviceId,
} from "@/lib/device";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { useUiStore } from "@/stores/ui-store";

interface AuthContextValue {
  configured: boolean;
  loading: boolean;
  user: User | null;
  session: Session | null;
  profile: Profile | null;
  settings: UserSettings | null;
  activeDevice: DeviceRecord | null;
  apiError: string | null;
  refreshAccount: () => Promise<void>;
  setProfile: (profile: Profile) => void;
  setSettings: (settings: UserSettings) => void;
  signOut: () => Promise<void>;
  listSessions: () => Promise<DeviceSessionRecord[]>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const configured = isSupabaseConfigured();
  const [loading, setLoading] = useState(configured);
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [settings, setSettingsState] = useState<UserSettings | null>(null);
  const [activeDevice, setActiveDevice] = useState<DeviceRecord | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);

  const applySettingsToUi = useCallback((s: UserSettings) => {
    setSettingsState(s);
    const ui = useUiStore.getState();
    ui.setTheme(s.theme);
    ui.setAccentColor(s.accentColor);
    ui.setReducedMotion(s.reducedMotion);
  }, []);

  const bootstrapWithApi = useCallback(
    async (activeSession: Session) => {
      try {
        setApiError(null);
        const deviceId = getOrCreateDeviceId();
        const data = await apiRequest<{
          profile: Profile;
          settings: UserSettings;
          device: DeviceRecord;
          session: DeviceSessionRecord;
        }>("/api/v1/auth/bootstrap", {
          method: "POST",
          token: activeSession.access_token,
          body: {
            deviceId,
            deviceName: detectDeviceName(),
            platform: detectPlatform(),
            appVersion: "0.1.0",
            preferredUsername:
              typeof activeSession.user.user_metadata?.username === "string"
                ? activeSession.user.user_metadata.username
                : undefined,
            preferredDisplayName:
              typeof activeSession.user.user_metadata?.display_name === "string"
                ? activeSession.user.user_metadata.display_name
                : undefined,
            capabilities: {
              webrtc: typeof window !== "undefined" && "RTCPeerConnection" in window,
              indexeddb: typeof window !== "undefined" && "indexedDB" in window,
              nearbyNative: false,
              meshRelay: false,
            },
          },
        });
        setProfile(data.profile);
        applySettingsToUi(data.settings);
        setActiveDevice(data.device);
        if (typeof window !== "undefined" && data.device?.id) {
          window.localStorage.setItem("nodus_device_id", data.device.id);
        }
      } catch (err) {
        setApiError(
          err instanceof Error
            ? err.message
            : "Could not synchronize profile with Nodus API."
        );
      }
    },
    [applySettingsToUi]
  );

  useEffect(() => {
    if (!configured) {
      setLoading(false);
      return;
    }

    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setLoading(false);
      return;
    }

    let active = true;

    supabase.auth.getSession().then(async ({ data }) => {
      if (!active) return;
      const current = data.session ?? null;
      setSession(current);
      setUser(current?.user ?? null);
      if (current) {
        await bootstrapWithApi(current);
      }
      if (active) setLoading(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return;
      setSession(nextSession);
      setUser(nextSession?.user ?? null);
      if (nextSession) {
        void bootstrapWithApi(nextSession);
      } else {
        setProfile(null);
        setSettingsState(null);
        setActiveDevice(null);
        setApiError(null);
      }
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [configured, bootstrapWithApi]);

  const refreshAccount = useCallback(async () => {
    if (!session) return;
    await bootstrapWithApi(session);
  }, [session, bootstrapWithApi]);

  const signOut = useCallback(async () => {
    const supabase = getSupabaseBrowserClient();
    if (session?.access_token) {
      await apiRequest("/api/v1/auth/logout", {
        method: "POST",
        token: session.access_token,
      }).catch(() => undefined);
    }
    if (supabase) {
      await supabase.auth.signOut();
    }
    setUser(null);
    setSession(null);
    setProfile(null);
    setSettingsState(null);
    setActiveDevice(null);
  }, [session]);

  const listSessions = useCallback(async () => {
    if (!session?.access_token) return [];
    const data = await apiRequest<{ sessions: DeviceSessionRecord[] }>(
      "/api/v1/auth/sessions",
      { token: session.access_token }
    );
    return data.sessions;
  }, [session]);

  const value = useMemo<AuthContextValue>(
    () => ({
      configured,
      loading,
      user,
      session,
      profile,
      settings,
      activeDevice,
      apiError,
      refreshAccount,
      setProfile,
      setSettings: applySettingsToUi,
      signOut,
      listSessions,
    }),
    [
      configured,
      loading,
      user,
      session,
      profile,
      settings,
      activeDevice,
      apiError,
      refreshAccount,
      applySettingsToUi,
      signOut,
      listSessions,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside <AuthProvider>.");
  }
  return ctx;
}
