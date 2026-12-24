import type {
  DataExportJobRecord,
  KeyTransparencyRecord,
  KeyVerificationRecord,
  MfaMethodRecord,
  PasskeyRecord,
  SecurityAlertRecord,
  SecurityEventRecord,
  SecurityOverviewResponse,
} from "@nodus/shared-types";

export interface SecurityStore {
  getOverview(userId: string): Promise<SecurityOverviewResponse>;
  listPasskeys(userId: string): Promise<PasskeyRecord[]>;
  revokePasskey(userId: string, passkeyId: string): Promise<boolean>;

  listMfaMethods(userId: string): Promise<MfaMethodRecord[]>;
  replaceRecoveryCodes(userId: string, codeHashes: string[]): Promise<void>;
  consumeRecoveryCode(userId: string, codeHash: string): Promise<boolean>;

  listKeyVerifications(userId: string): Promise<KeyVerificationRecord[]>;
  recordKeyVerification(
    userId: string,
    input: { peerUserId: string; peerDeviceId?: string; fingerprintHex: string; method: "qr_scan" | "safety_number" | "manual" }
  ): Promise<KeyVerificationRecord>;
  listKeyTransparency(targetUserId: string): Promise<KeyTransparencyRecord[]>;

  recordBackupMetadata(
    userId: string,
    input: { version: number; kdfAlgorithm: string; cipherAlgorithm: string; saltBase64: string; sizeBytes: number; sha256Hex: string }
  ): Promise<{ id: string; createdAt: string }>;

  listSecurityEvents(userId: string): Promise<SecurityEventRecord[]>;
  listSecurityAlerts(userId: string): Promise<SecurityAlertRecord[]>;
  acknowledgeAlert(userId: string, alertId: string): Promise<boolean>;
  logEvent(
    userId: string,
    eventType: string,
    riskLevel: "low" | "medium" | "high" | "critical",
    outcome: "success" | "blocked" | "failed",
    summary: string
  ): Promise<void>;

  requestDataExport(userId: string): Promise<DataExportJobRecord>;
  listDataExports(userId: string): Promise<DataExportJobRecord[]>;
  scheduleAccountDeletion(userId: string, reason?: string): Promise<{ id: string; scheduledAt: string }>;
}
