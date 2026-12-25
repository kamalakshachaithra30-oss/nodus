import type {
  BootstrapAuthInput,
  DeviceRecord,
  DeviceSessionRecord,
  Profile,
  PublicProfile,
  PushTokenRecord,
  RegisterPushTokenInput,
  UpdateProfileInput,
  UpdateSettingsInput,
  UserSettings,
} from "@nodus/shared-types";

export interface BootstrapResult {
  profile: Profile;
  settings: UserSettings;
  device: DeviceRecord;
  session: DeviceSessionRecord;
}

export interface NodusStore {
  isConfigured(): boolean;
  pingDb(): Promise<boolean>;

  bootstrapAccount(params: {
    userId: string;
    email?: string;
    authSessionId?: string;
    ipPrefix: string | null;
    userAgent: string | null;
    input: BootstrapAuthInput;
  }): Promise<BootstrapResult>;

  isAuthSessionRevoked(authSessionId: string): Promise<boolean>;
  listSessions(userId: string, currentAuthSessionId?: string): Promise<DeviceSessionRecord[]>;
  revokeSession(userId: string, sessionId: string, ipPrefix: string | null): Promise<boolean>;
  revokeCurrentSession(userId: string, authSessionId?: string, deviceId?: string): Promise<boolean>;

  getProfileById(userId: string): Promise<Profile | null>;
  getPublicProfile(idOrUsername: string): Promise<PublicProfile | null>;
  isUsernameAvailable(username: string, excludeUserId?: string): Promise<boolean>;
  updateProfile(userId: string, patch: UpdateProfileInput & { avatarUrl?: string | null }): Promise<Profile>;

  getSettings(userId: string): Promise<UserSettings>;
  updateSettings(userId: string, patch: UpdateSettingsInput): Promise<UserSettings>;

  listDevices(userId: string): Promise<DeviceRecord[]>;
  revokeDevice(userId: string, deviceId: string, ipPrefix: string | null): Promise<boolean>;

  upsertPushToken(userId: string, input: RegisterPushTokenInput): Promise<PushTokenRecord>;
  deletePushToken(userId: string, deviceId: string): Promise<boolean>;
}
