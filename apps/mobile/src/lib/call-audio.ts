import { requireOptionalNativeModule } from "expo-modules-core";
import { Platform } from "react-native";

export type CallAudioRoute = "earpiece" | "speaker" | "bluetooth" | "wired_headset";

export interface CallAudioStatus {
  activeRoute: CallAudioRoute;
  availableRoutes: CallAudioRoute[];
  speakerOn: boolean;
}

interface NativeCallAudioModule {
  callAudioStart?(preferSpeaker: boolean): Promise<CallAudioStatus>;
  callAudioSetRoute?(route: string): Promise<CallAudioStatus>;
  callAudioGetStatus?(): Promise<CallAudioStatus>;
  callAudioStartRingtone?(): Promise<void>;
  callAudioStartRingback?(): Promise<void>;
  callAudioStopRingtone?(): Promise<void>;
  callAudioStop?(): Promise<void>;
  syncAuthSession?(apiUrl: string, accessToken: string, deviceId: string): Promise<boolean>;
  clearAuthSession?(): Promise<boolean>;
  registerCallAccount?(): Promise<boolean>;
  canUseFullScreenIntent?(): Promise<boolean>;
  openFullScreenIntentSettings?(): Promise<boolean>;
}

let cachedMod: NativeCallAudioModule | null | undefined;

function getNative(): NativeCallAudioModule | null {
  if (Platform.OS !== "android") return null;
  if (cachedMod === undefined) {
    try {
      cachedMod = requireOptionalNativeModule("NodusNearby") as NativeCallAudioModule | null;
    } catch {
      cachedMod = null;
    }
  }
  return cachedMod;
}

export function isNativeCallAudioAvailable(): boolean {
  return Boolean(getNative()?.callAudioStart);
}

export async function startNativeCallAudio(preferSpeaker: boolean): Promise<CallAudioStatus | null> {
  try {
    return (await getNative()?.callAudioStart?.(preferSpeaker)) ?? null;
  } catch {
    return null;
  }
}

export async function setNativeCallAudioRoute(route: CallAudioRoute): Promise<CallAudioStatus | null> {
  try {
    return (await getNative()?.callAudioSetRoute?.(route)) ?? null;
  } catch {
    return null;
  }
}

export async function getNativeCallAudioStatus(): Promise<CallAudioStatus | null> {
  try {
    return (await getNative()?.callAudioGetStatus?.()) ?? null;
  } catch {
    return null;
  }
}

export async function startNativeIncomingRingtone(): Promise<void> {
  try {
    await getNative()?.callAudioStartRingtone?.();
  } catch {
    // Non-fatal
  }
}

export async function startNativeOutgoingRingback(): Promise<void> {
  try {
    await getNative()?.callAudioStartRingback?.();
  } catch {
    // Non-fatal
  }
}

export async function stopNativeRingtone(): Promise<void> {
  try {
    await getNative()?.callAudioStopRingtone?.();
  } catch {
    // Non-fatal
  }
}

export async function stopNativeCallAudio(): Promise<void> {
  try {
    await getNative()?.callAudioStop?.();
  } catch {
    // Non-fatal
  }
}

export async function syncNativeAuthSession(
  apiUrl: string,
  accessToken: string,
  deviceId: string
): Promise<void> {
  try {
    await getNative()?.syncAuthSession?.(apiUrl, accessToken, deviceId);
  } catch {
    // Non-fatal
  }
}

export async function clearNativeAuthSession(): Promise<void> {
  try {
    await getNative()?.clearAuthSession?.();
  } catch {
    // Non-fatal
  }
}

export async function registerNativeCallAccount(): Promise<void> {
  try {
    await getNative()?.registerCallAccount?.();
  } catch {
    // Non-fatal
  }
}

export async function canUseNativeFullScreenIntent(): Promise<boolean> {
  try {
    return (await getNative()?.canUseFullScreenIntent?.()) ?? true;
  } catch {
    return true;
  }
}

export async function openNativeFullScreenIntentSettings(): Promise<void> {
  try {
    await getNative()?.openFullScreenIntentSettings?.();
  } catch {
    // Non-fatal
  }
}
