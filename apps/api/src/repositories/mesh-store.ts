export interface MeshRelayPreferencesRecord {
  userId: string;
  enabled: boolean;
  relayOnlyWhenCharging: boolean;
  relayOnlyOnWifi: boolean;
  allowTextBundles: boolean;
  allowAttachmentBundles: boolean;
  maxStorageMb: number;
  maxDailyBandwidthMb: number;
  maxStoredBundles: number;
  maxSimultaneousPeers: number;
  maxTtlHours: number;
  maxHops: number;
  routingStrategy: "direct_delivery" | "epidemic" | "spray_and_wait" | "adaptive";
  updatedAt: string;
}

export interface MeshBundleRecord {
  bundleId: string;
  originalMessageId: string;
  conversationId: string;
  senderTag: string;
  senderDeviceId: string;
  recipientTag: string;
  recipientDeviceId: string | null;
  protocolVersion: number;
  priority: "critical" | "high" | "normal" | "low";
  kind: "text" | "attachment_manifest" | "ack";
  hopCount: number;
  maxHops: number;
  remainingCopies: number;
  payloadBytes: number;
  encryptedPayload: Record<string, unknown>;
  integritySha256: string;
  expiresAt: string;
  createdAt: string;
}

export interface MeshForwardingEventRecord {
  id: string;
  bundleId: string;
  originalMessageId: string;
  eventType: string;
  fromDeviceTag: string | null;
  toDeviceTag: string | null;
  hopIndex: number;
  transport: string;
  reason: string | null;
  recordedAt: string;
}

export interface MeshAckRecord {
  ackId: string;
  bundleId: string;
  originalMessageId: string;
  conversationId: string;
  ackType: string;
  fromDeviceTag: string;
  recipientTag: string;
  recordedAt: string;
  expiresAt: string;
}

export interface MeshDiagnosticsRecord {
  activeRelayBundles: number;
  totalForwardedEvents: number;
  totalDeliveredAcks: number;
  totalRelayBytes: number;
  lastForwardAt: string | null;
}

export interface MeshStore {
  getPreferences(userId: string): Promise<MeshRelayPreferencesRecord>;
  updatePreferences(
    userId: string,
    patch: Partial<Omit<MeshRelayPreferencesRecord, "userId" | "updatedAt">>
  ): Promise<MeshRelayPreferencesRecord>;
  submitBundle(userId: string, bundle: Omit<MeshBundleRecord, "createdAt">): Promise<{ duplicate: boolean }>;
  listInboxBundles(recipientTag: string, limit?: number): Promise<MeshBundleRecord[]>;
  recordAck(userId: string, ack: MeshAckRecord): Promise<{ duplicate: boolean }>;
  getRouteHistory(userId: string, originalMessageId: string): Promise<{
    events: MeshForwardingEventRecord[];
    acknowledgements: MeshAckRecord[];
  }>;
  getDiagnostics(userId: string): Promise<MeshDiagnosticsRecord>;
}
