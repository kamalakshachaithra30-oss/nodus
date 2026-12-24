import type {
  PairedDeviceRecord,
  PairingRequestRecord,
  PeerConnectionSessionRecord,
  TrustStatus,
} from "@nodus/shared-types";

export interface NearbyStore {
  listPairedDevices(userId: string): Promise<PairedDeviceRecord[]>;
  updatePairedDevice(
    userId: string,
    id: string,
    patch: { peerDeviceName?: string; trustStatus?: "trusted" | "blocked" }
  ): Promise<PairedDeviceRecord>;
  revokePairedDevice(
    userId: string,
    id: string
  ): Promise<{ peerUserId: string; peerDeviceId: string } | null>;
  isTrustedPeerPair(userA: string, userB: string): Promise<boolean>;

  listPairingRequests(userId: string): Promise<PairingRequestRecord[]>;
  createPairingRequest(params: {
    inviterUserId: string;
    inviterDeviceId: string;
    inviterDeviceName: string;
    inviterPublicKeySpki?: string;
    inviterFingerprint: string;
    ttlSeconds: number;
  }): Promise<PairingRequestRecord>;
  respondPairingRequest(params: {
    requestId: string;
    inviteeUserId: string;
    inviteeDeviceId: string;
    inviteeDeviceName: string;
    inviteePlatform: "web" | "pwa" | "android" | "ios" | "desktop";
    inviteePublicKeySpki?: string;
    inviteeFingerprint: string;
    nonce: string;
    action: "approve" | "reject";
  }): Promise<{
    request: PairingRequestRecord;
    pairedForInviter?: PairedDeviceRecord;
    pairedForInvitee?: PairedDeviceRecord;
  }>;
  hasActivePairingBetween(userA: string, userB: string, pairingId?: string): Promise<boolean>;

  listSessions(userId: string): Promise<PeerConnectionSessionRecord[]>;
  logSession(
    userId: string,
    input: {
      pairedDeviceId?: string | null;
      peerDeviceId: string;
      candidateType?: string | null;
      rttMs?: number | null;
      bytesSent: number;
      bytesReceived: number;
      disconnectReason?: string | null;
      endedAt?: string | null;
    }
  ): Promise<PeerConnectionSessionRecord>;

  recordDirectReceipt(params: {
    messageId: string;
    conversationId: string;
    senderUserId: string;
    peerDeviceId: string;
    state: "accepted_nearby" | "delivered" | "read";
    recordedAt?: string;
  }): Promise<void>;
}
