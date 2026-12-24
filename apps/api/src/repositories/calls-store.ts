import type {
  CallMediaKind,
  CallPrivacySettingsRecord,
  CallSessionRecord,
  CallState,
  CallType,
  GroupCallRoomRecord,
} from "@nodus/shared-types";

export interface CallsStore {
  getPrivacySettings(userId: string): Promise<CallPrivacySettingsRecord>;
  updatePrivacySettings(
    userId: string,
    patch: Partial<Omit<CallPrivacySettingsRecord, "userId" | "updatedAt">>
  ): Promise<CallPrivacySettingsRecord>;

  listCallHistory(userId: string, conversationId?: string, limit?: number): Promise<CallSessionRecord[]>;
  getCall(callId: string, userId: string): Promise<CallSessionRecord | null>;
  isCallParticipant(callId: string, userId: string): Promise<boolean>;

  initiateCall(params: {
    conversationId: string;
    initiatorUserId: string;
    peerUserId: string | null;
    callType: CallType;
    mediaKind: CallMediaKind;
    route: "internet_webrtc" | "nearby_local" | "sfu_livekit";
  }): Promise<CallSessionRecord>;

  transitionCallState(params: {
    callId: string;
    actorUserId: string;
    nextState: CallState;
    endReason?: string;
  }): Promise<CallSessionRecord>;

  hideCallHistoryEntry(callId: string, userId: string): Promise<void>;

  createGroupRoom(params: {
    conversationId: string;
    hostUserId: string;
    mediaKind: CallMediaKind;
    title: string;
    locked: boolean;
  }): Promise<GroupCallRoomRecord>;

  listActiveRoomsForConversation(conversationId: string, userId: string): Promise<GroupCallRoomRecord[]>;
  endGroupRoom(roomId: string, actorUserId: string): Promise<void>;
}
