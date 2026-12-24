"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import {
  NEARBY_SOCKET_EVENTS,
  type MessageRecord,
  type PairedDeviceRecord,
  type PairingRequestRecord,
  type WebRtcSignalPayload,
} from "@nodus/shared-types";
import { useAuth } from "@/components/auth/auth-provider";
import { apiRequest } from "@/lib/api-client";
import { getOrCreateDeviceId } from "@/lib/device";
import { getOfflineDb } from "@/lib/offline/db";
import { useOffline } from "@/lib/offline/offline-provider";
import { useSocket } from "@/lib/socket/socket-provider";
import { loadIceConfiguration } from "./ice-config";
import { getOrCreateDeviceIdentity, type DeviceIdentityBundle } from "./identity";
import {
  PeerConnectionManager,
  type ManagedPeerState,
} from "./peer-connection-manager";

interface NearbyContextValue {
  identity: DeviceIdentityBundle | null;
  pairedDevices: PairedDeviceRecord[];
  activePeers: ManagedPeerState[];
  connectToPeer: (peerUserId: string, peerDeviceId: string | null, pairingId?: string) => Promise<void>;
  disconnectPeer: (peerUserId: string) => void;
  sendDirectIfReady: (peerUserId: string, conversationId: string, message: MessageRecord) => boolean;
  isDirectReady: (peerUserId: string) => boolean;
  refreshPairedDevices: () => Promise<void>;
  createOfflineOffer: (peerUserId?: string) => Promise<string>;
  acceptOfflineOffer: (peerUserId: string, peerDeviceId: string | null, offerSdp: string) => Promise<string>;
  completeOfflineAnswer: (peerUserId: string, answerSdp: string) => Promise<void>;
}

const NearbyContext = createContext<NearbyContextValue | null>(null);

export function NearbyProvider({ children }: { children: React.ReactNode }) {
  const { user, session } = useAuth();
  const { socket } = useSocket();
  const { refreshCounts } = useOffline();

  const userId = user?.id ?? null;
  const token = session?.access_token ?? null;

  const [identity, setIdentity] = useState<DeviceIdentityBundle | null>(null);
  const [pairedDevices, setPairedDevices] = useState<PairedDeviceRecord[]>([]);
  const [activePeers, setActivePeers] = useState<ManagedPeerState[]>([]);

  const managerRef = useRef<PeerConnectionManager | null>(null);
  const tokenRef = useRef<string | null>(token);
  tokenRef.current = token;
  const socketRef = useRef(socket);
  socketRef.current = socket;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const deviceId = getOrCreateDeviceId();
    void getOrCreateDeviceIdentity(deviceId).then(setIdentity);
  }, []);

  const refreshPairedDevices = useCallback(async () => {
    if (!tokenRef.current) return;
    try {
      const res = await apiRequest<{ devices: PairedDeviceRecord[] }>(
        "/api/v1/nearby/paired-devices",
        { token: tokenRef.current }
      );
      setPairedDevices(res.devices);
    } catch {
      // Offline — keep existing local list
    }
  }, []);

  useEffect(() => {
    if (token) void refreshPairedDevices();
  }, [token, refreshPairedDevices]);

  // Instantiate PeerConnectionManager when signed in
  useEffect(() => {
    if (!userId || typeof RTCPeerConnection === "undefined") {
      managerRef.current?.destroyAll();
      managerRef.current = null;
      setActivePeers([]);
      return;
    }

    const deviceId = getOrCreateDeviceId();
    const mgr = new PeerConnectionManager(userId, deviceId, {
      sendSignal: (payload: WebRtcSignalPayload) => {
        socketRef.current?.emit(NEARBY_SOCKET_EVENTS.SIGNAL, payload);
      },
      onStateChange: (states) => {
        setActivePeers(states);
      },
      dataChannelHandlers: {
        // Persist incoming direct P2P messages into the EXACT SAME IndexedDB conversation!
        onMessageFrame: async (frame) => {
          const db = getOfflineDb();
          if (!db) return false;
          const nowIso = new Date().toISOString();
          const existing = await db.messages.get([
            userId,
            frame.conversationId,
            frame.message.clientMsgId,
          ]);
          if (existing) {
            return true; // Duplicate frame safely ignored, still ACK!
          }
          await db.messages.put({
            ownerUserId: userId,
            id: frame.message.clientMsgId,
            clientMsgId: frame.message.clientMsgId,
            conversationId: frame.conversationId,
            senderId: frame.message.senderId,
            senderDeviceId: frame.message.senderDeviceId,
            messageType: frame.message.messageType,
            body: frame.message.body,
            isEncrypted: false,
            originTransport: "webrtc_p2p",
            replyToId: frame.message.replyToId ?? null,
            replyPreview: null,
            forwardedFromId: null,
            isPinned: false,
            isBookmarked: false,
            editedAt: null,
            deletedForAllAt: null,
            clientCreatedAt: frame.message.clientCreatedAt,
            createdAt: nowIso,
            reactions: [],
            deliveryStatus: "accepted_nearby",
            isLocalOnly: true,
            cachedAt: nowIso,
          });
          // Notify open /chats view in same tab without creating a second inbox
          window.dispatchEvent(
            new CustomEvent("nodus:direct-message", {
              detail: { conversationId: frame.conversationId, clientMsgId: frame.message.clientMsgId },
            })
          );
          await refreshCounts();
          return true;
        },
        onAckFrame: async (ack) => {
          const db = getOfflineDb();
          if (!db) return;
          const existing = await db.messages.get([
            userId,
            ack.conversationId,
            ack.clientMsgId,
          ]);
          if (existing && existing.deliveryStatus !== "read" && existing.deliveryStatus !== "delivered") {
            await db.messages.update(
              [userId, ack.conversationId, ack.clientMsgId],
              { deliveryStatus: "accepted_nearby" }
            );
          }
          window.dispatchEvent(
            new CustomEvent("nodus:direct-ack", { detail: ack })
          );
          // Opportunistically record receipt on server when online
          if (tokenRef.current) {
            void apiRequest("/api/v1/nearby/receipts", {
              method: "POST",
              token: tokenRef.current,
              body: {
                messageId: ack.clientMsgId,
                conversationId: ack.conversationId,
                peerDeviceId: ack.peerDeviceId,
                state: ack.state,
                recordedAt: ack.recordedAt,
              },
            }).catch(() => undefined);
          }
        },
        onFileReceived: (meta) => {
          toast.success(`Received direct file: ${meta.fileName}`);
        },
      },
    });

    managerRef.current = mgr;
    return () => {
      mgr.destroyAll();
      managerRef.current = null;
    };
  }, [userId, refreshCounts]);

  // Listen for authenticated WebRTC signals & pairing/revocation events
  useEffect(() => {
    if (!socket || !userId) return;

    const onSignal = async (payload: {
      fromUserId: string;
      fromDeviceId: string | null;
      sessionId: string;
      pairingId: string | null;
      signal: WebRtcSignalPayload["signal"];
    }) => {
      if (!managerRef.current) return;
      const ice = await loadIceConfiguration(tokenRef.current);
      await managerRef.current.handleIncomingSignal(
        payload.fromUserId,
        payload.fromDeviceId,
        payload.sessionId,
        payload.pairingId,
        payload.signal,
        ice.iceServers
      );
    };

    const onPairingUpdated = (payload: {
      request: PairingRequestRecord;
      pairedDevice?: PairedDeviceRecord;
    }) => {
      if (payload.pairedDevice) {
        toast.success(`Paired with ${payload.pairedDevice.peerDeviceName}!`);
        void refreshPairedDevices();
      }
    };

    const onDeviceRevoked = (payload: { byUserId: string }) => {
      managerRef.current?.disconnect(payload.byUserId);
      toast.info("A peer revoked their trusted pairing.");
      void refreshPairedDevices();
    };

    socket.on(NEARBY_SOCKET_EVENTS.SIGNAL, onSignal);
    socket.on(NEARBY_SOCKET_EVENTS.PAIRING_UPDATED, onPairingUpdated);
    socket.on(NEARBY_SOCKET_EVENTS.DEVICE_REVOKED, onDeviceRevoked);

    return () => {
      socket.off(NEARBY_SOCKET_EVENTS.SIGNAL, onSignal);
      socket.off(NEARBY_SOCKET_EVENTS.PAIRING_UPDATED, onPairingUpdated);
      socket.off(NEARBY_SOCKET_EVENTS.DEVICE_REVOKED, onDeviceRevoked);
    };
  }, [socket, userId, refreshPairedDevices]);

  const connectToPeer = useCallback(
    async (peerUserId: string, peerDeviceId: string | null, pairingId?: string) => {
      if (!managerRef.current) {
        throw new Error("WebRTC is unavailable in this browser.");
      }
      const ice = await loadIceConfiguration(tokenRef.current);
      await managerRef.current.initiateConnection(
        peerUserId,
        peerDeviceId,
        ice.iceServers,
        pairingId
      );
    },
    []
  );

  const disconnectPeer = useCallback((peerUserId: string) => {
    managerRef.current?.disconnect(peerUserId);
  }, []);

  const isDirectReady = useCallback(
    (peerUserId: string) => {
      const trusted = pairedDevices.some(
        (d) => d.peerUserId === peerUserId && d.trustStatus === "trusted"
      );
      if (!trusted) return false;
      const state = activePeers.find((p) => p.peerUserId === peerUserId);
      return Boolean(state?.dataChannelOpen && state.status === "connected");
    },
    [pairedDevices, activePeers]
  );

  const sendDirectIfReady = useCallback(
    (peerUserId: string, conversationId: string, message: MessageRecord) => {
      if (!isDirectReady(peerUserId)) return false;
      return managerRef.current?.sendDirectMessage(peerUserId, conversationId, message) ?? false;
    },
    [isDirectReady]
  );

  const createOfflineOffer = useCallback(async (peerUserId = "offline-peer") => {
    if (!managerRef.current) throw new Error("WebRTC is unavailable in this browser.");
    return managerRef.current.createOfflineOffer(peerUserId, null);
  }, []);

  const acceptOfflineOffer = useCallback(
    async (peerUserId: string, peerDeviceId: string | null, offerSdp: string) => {
      if (!managerRef.current) throw new Error("WebRTC is unavailable in this browser.");
      return managerRef.current.acceptOfflineOfferAndCreateAnswer(
        peerUserId,
        peerDeviceId,
        offerSdp
      );
    },
    []
  );

  const completeOfflineAnswer = useCallback(
    async (peerUserId: string, answerSdp: string) => {
      if (!managerRef.current) throw new Error("WebRTC is unavailable in this browser.");
      await managerRef.current.completeOfflineWithAnswer(peerUserId, answerSdp);
    },
    []
  );

  const value = useMemo<NearbyContextValue>(
    () => ({
      identity,
      pairedDevices,
      activePeers,
      connectToPeer,
      disconnectPeer,
      sendDirectIfReady,
      isDirectReady,
      refreshPairedDevices,
      createOfflineOffer,
      acceptOfflineOffer,
      completeOfflineAnswer,
    }),
    [
      identity,
      pairedDevices,
      activePeers,
      connectToPeer,
      disconnectPeer,
      sendDirectIfReady,
      isDirectReady,
      refreshPairedDevices,
      createOfflineOffer,
      acceptOfflineOffer,
      completeOfflineAnswer,
    ]
  );

  return <NearbyContext.Provider value={value}>{children}</NearbyContext.Provider>;
}

export function useNearby() {
  const ctx = useContext(NearbyContext);
  if (!ctx) {
    throw new Error("useNearby must be used inside <NearbyProvider>.");
  }
  return ctx;
}
