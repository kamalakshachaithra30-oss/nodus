import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { Session, User } from "@supabase/supabase-js";
import type { DeviceRecord, Profile, UserSettings } from "@nodus/shared-types";
import { mobileApiRequest } from "@/lib/api-client";
import { clearNativeAuthSession, syncNativeAuthSession } from "@/lib/call-audio";
import { MOBILE_CONFIG, isSupabaseMobileConfigured } from "@/lib/config";
import { wipeUserAttachments } from "@/lib/attachment-security";
import { clearUserScope } from "@/lib/db/sqlite";
import {
  detectMobileDeviceName,
  detectMobilePlatform,
  getOrCreateMobileDeviceId,
  saveMobileDeviceId,
} from "@/lib/device";
import {
  registerForPushNotificationsAsync,
  unregisterPushTokenAsync,
} from "@/lib/notifications";
import { getSupabaseMobileClient } from "@/lib/supabase";
import { useTheme } from "./ThemeContext";

interface AuthContextValue {
  configured: boolean;
  loading: boolean;
  session: Session | null;
  user: User | null;
  profile: Profile | null;
  settings: UserSettings | null;
  deviceId: string | null;
  activeDevice: DeviceRecord | null;
  apiError: string | null;
  refreshAccount: () => Promise<void>;
  signOut: (wipeLocal?: boolean) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const configured = isSupabaseMobileConfigured();
  const { setMode, setAccentColor } = useTheme();
  const [loading, setLoading] = useState(configured);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [activeDevice, setActiveDevice] = useState<DeviceRecord | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);

  const bootstrap = useCallback(
    async (activeSession: Session) => {
      try {
        setApiError(null);
        const localDeviceId = await getOrCreateMobileDeviceId();
        setDeviceId(localDeviceId);

        const data = await mobileApiRequest<{
          profile: Profile;
          settings: UserSettings;
          device: DeviceRecord;
        }>("/api/v1/auth/bootstrap", {
          method: "POST",
          token: activeSession.access_token,
          deviceId: localDeviceId,
          body: {
            deviceId: localDeviceId,
            deviceName: detectMobileDeviceName(),
            platform: detectMobilePlatform(),
            appVersion: MOBILE_CONFIG.appVersion,
            capabilities: {
              webrtc: true,
              indexeddb: false,
              nearbyNative: true,
              meshRelay: false,
            },
          },
        });
        setProfile(data.profile);
        setSettings(data.settings);
        setActiveDevice(data.device);
        setMode(data.settings.theme);
        setAccentColor(data.settings.accentColor);
        await saveMobileDeviceId(data.device.id);
        setDeviceId(data.device.id);
        void syncNativeAuthSession(MOBILE_CONFIG.apiUrl, activeSession.access_token, data.device.id);
        void registerForPushNotificationsAsync(activeSession.access_token, data.device.id);
      } catch (err) {
        setApiError(err instanceof Error ? err.message : "Could not reach Nodus API.");
      }
    },
    [setAccentColor, setMode]
  );

  useEffect(() => {
    const supabase = getSupabaseMobileClient();
    if (!supabase) {
      setLoading(false);
      return;
    }

    let mounted = true;
    supabase.auth.getSession().then(async ({ data }) => {
      if (!mounted) return;
      setSession(data.session);
      if (data.session) await bootstrap(data.session);
      setLoading(false);
    });

    const { data: sub } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next);
      if (next) {
        void bootstrap(next);
      } else {
        setProfile(null);
        setSettings(null);
        setActiveDevice(null);
      }
    });

    return () => {
      mounted = false;
      sub.subscription.unsubscribe();
    };
  }, [bootstrap]);

  const refreshAccount = useCallback(async () => {
    if (session) await bootstrap(session);
  }, [session, bootstrap]);

  const signOut = useCallback(
    async (wipeLocal = false) => {
      const supabase = getSupabaseMobileClient();
      void clearNativeAuthSession();
      if (session && deviceId) {
        await unregisterPushTokenAsync(session.access_token, deviceId);
      }
      if (wipeLocal && session?.user?.id) {
        await clearUserScope(session.user.id);
        await wipeUserAttachments(session.user.id);
      }
      await supabase?.auth.signOut();
    },
    [session, deviceId]
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      configured,
      loading,
      session,
      user: session?.user ?? null,
      profile,
      settings,
      deviceId,
      activeDevice,
      apiError,
      refreshAccount,
      signOut,
    }),
    [configured, loading, session, profile, settings, deviceId, activeDevice, apiError, refreshAccount, signOut]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider.");
  return ctx;
}
