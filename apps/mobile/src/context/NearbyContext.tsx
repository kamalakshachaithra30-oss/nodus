import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { generateUuidV7, sha256Hex, type CanonicalMessageEnvelope, type NearbyRadioStatus, type NearbyWireFrame, type NormalizedNearbyError } from "@nodus/protocol";
import type { DiscoveredNearbyPeer, IncomingConnectionRequestEvent, NativeNearbyTransportAdapter, NearbyTopologyStrategy } from "@nodus/native-nearby";
import type { MessageRecord, PairedDeviceRecord } from "@nodus/shared-types";
import { mobileApiRequest } from "@/lib/api-client";
import { savePairedDevices, updateMessageStatus, upsertMessage } from "@/lib/db/sqlite";
import { getOrRotateAnonymousTag } from "@/lib/device";
import { emitNearbyBusEvent } from "@/lib/local-bus";
import { createMobileNearbyAdapter } from "@/lib/nearby-bridge";
import { useAuth } from "./AuthContext";

interface NearbyContextValue {
  isNativeAvailable: boolean;
  radioStatus: NearbyRadioStatus | null;
  advertising: boolean;
  discovering: boolean;
  foregroundSession: boolean;
  discoveredPeers: DiscoveredNearbyPeer[];
  pairedDevices: PairedDeviceRecord[];
  pendingRequest: IncomingConnectionRequestEvent | null;
  identityFingerprint: string | null;
  lastError: NormalizedNearbyError | null;
  refreshRadioStatus: () => Promise<void>;
  requestPermissions: () => Promise<void>;
  openSettings: (target: "bluetooth" | "wifi" | "app_settings" | "location") => Promise<void>;
  startAdvertising: (useForeground?: boolean, strategy?: NearbyTopologyStrategy) => Promise<void>;
  stopAdvertising: () => Promise<void>;
  startDiscovery: (batterySaver?: boolean, strategy?: NearbyTopologyStrategy) => Promise<void>;
  stopDiscovery: () => Promise<void>;
  connectToPeer: (endpointId: string) => Promise<void>;
  respondToRequest: (accept: boolean) => Promise<void>;
  disconnectAll: () => Promise<void>;
  sendDirectMessage: (endpointId: string, message: MessageRecord) => Promise<boolean>;
  revokePairedDevice: (id: string) => Promise<void>;
  refreshPairedDevices: () => Promise<void>;
}

const NearbyContext = createContext<NearbyContextValue | null>(null);

export function NearbyProvider({ children }: { children: React.ReactNode }) {
  const { user, session, deviceId } = useAuth();
  const adapterRef = useRef<NativeNearbyTransportAdapter | null>(null);
  const userIdRef = useRef<string | null>(user?.id ?? null);
  userIdRef.current = user?.id ?? null;
  const deviceIdRef = useRef<string | null>(deviceId);
  deviceIdRef.current = deviceId;

  const [radioStatus, setRadioStatus] = useState<NearbyRadioStatus | null>(null);
  const [advertising, setAdvertising] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [foregroundSession, setForegroundSession] = useState(false);
  const [discoveredPeers, setDiscoveredPeers] = useState<DiscoveredNearbyPeer[]>([]);
  const [pairedDevices, setPairedDevices] = useState<PairedDeviceRecord[]>([]);
  const [pendingRequest, setPendingRequest] = useState<IncomingConnectionRequestEvent | null>(null);
  const [identityFingerprint, setIdentityFingerprint] = useState<string | null>(null);
  const [lastError, setLastError] = useState<NormalizedNearbyError | null>(null);

  const handleIncomingFrame = useCallback(
    async (endpointId: string, frame: NearbyWireFrame) => {
      const activeUserId = userIdRef.current;
      const activeDeviceId = deviceIdRef.current;
      if (!activeUserId) return;
      if (frame.type === "message") {
        // Verify integrity hash before persisting or acknowledging
        const digest = await sha256Hex(frame.envelope.body ?? "");
        if (digest !== frame.integritySha256) {
          await adapterRef.current?.sendFrame(endpointId, {
            type: "message_ack",
            v: 1,
            frameId: frame.frameId,
            clientMsgId: frame.envelope.clientMsgId,
            conversationId: frame.envelope.conversationId,
            status: "rejected",
            recipientDeviceId: activeDeviceId ?? "unknown",
            persistedAt: new Date().toISOString(),
            reason: "INTEGRITY_MISMATCH",
          });
          return;
        }

        const localMsg: MessageRecord = {
          id: frame.envelope.id,
          clientMsgId: frame.envelope.clientMsgId,
          conversationId: frame.envelope.conversationId,
          senderId: frame.envelope.senderId,
          senderDeviceId: frame.envelope.senderDeviceId,
          messageType: frame.envelope.messageType,
          body: frame.envelope.body,
          isEncrypted: frame.envelope.isEncrypted,
          originTransport: "nearby_native",
          replyToId: frame.envelope.replyToId,
          replyPreview: null,
          forwardedFromId: null,
          isPinned: false,
          isBookmarked: false,
          editedAt: null,
          deletedForAllAt: null,
          clientCreatedAt: frame.envelope.clientCreatedAt,
          createdAt: new Date().toISOString(),
          reactions: [],
          deliveryStatus: "delivered",
        };
        const { duplicate } = await upsertMessage(activeUserId, localMsg);
        // Push live into open ChatContext timelines without waiting for cloud sync
        emitNearbyBusEvent({ type: "message_upsert", message: localMsg });

        // Emit ACK ONLY after SQLite transaction commits durably
        await adapterRef.current?.sendFrame(endpointId, {
          type: "message_ack",
          v: 1,
          frameId: frame.frameId,
          clientMsgId: frame.envelope.clientMsgId,
          conversationId: frame.envelope.conversationId,
          status: duplicate ? "duplicate" : "persisted",
          recipientDeviceId: activeDeviceId ?? "unknown",
          persistedAt: new Date().toISOString(),
        });
      } else if (frame.type === "message_ack" && frame.status !== "rejected") {
        // Recipient confirmed durable local persist — update ONLY delivery status
        // without overwriting the sender's message body!
        const updated = await updateMessageStatus(
          activeUserId,
          frame.clientMsgId,
          "accepted_nearby",
          null
        );
        if (updated) {
          emitNearbyBusEvent({
            type: "status_update",
            conversationId: updated.conversationId,
            message: updated,
          });
        }
      }
    },
    []
  );

  useEffect(() => {
    const bridge = createMobileNearbyAdapter({
      onPeerFound: () => setDiscoveredPeers(bridge.adapter.getDiscoveredPeers()),
      onPeerLost: () => setDiscoveredPeers(bridge.adapter.getDiscoveredPeers()),
      onConnectionRequested: (ev) => setPendingRequest(ev),
      onConnectionStateChanged: () => setDiscoveredPeers(bridge.adapter.getDiscoveredPeers()),
      onFrameReceived: ({ endpointId, frame }) => {
        void handleIncomingFrame(endpointId, frame);
      },
      onRadioStatusChanged: (st) => {
        setRadioStatus(st);
        setForegroundSession(st.foregroundServiceActive);
      },
      onError: (err) => setLastError(err),
    });
    adapterRef.current = bridge.adapter;

    void bridge.adapter.getRadioStatus().then(setRadioStatus);
    if (bridge.adapter.isNativeAvailable()) {
      void bridge.adapter
        .getOrCreateIdentityKey()
        .then((k) => setIdentityFingerprint(k.fingerprint))
        .catch(() => {});
    }

    return () => {
      void bridge.adapter.disconnectAll();
      bridge.dispose();
    };
  }, [handleIncomingFrame]);

  const refreshRadioStatus = useCallback(async () => {
    if (!adapterRef.current) return;
    setRadioStatus(await adapterRef.current.getRadioStatus());
  }, []);

  const requestPermissions = useCallback(async () => {
    if (!adapterRef.current) return;
    setLastError(null);
    setRadioStatus(await adapterRef.current.requestRequiredPermissions());
  }, []);

  const openSettings = useCallback(async (target: "bluetooth" | "wifi" | "app_settings" | "location") => {
    await adapterRef.current?.openRadioSettings(target);
  }, []);

  const startAdvertising = useCallback(async (useForeground = false, strategy: NearbyTopologyStrategy = "cluster") => {
    if (!adapterRef.current) return;
    setLastError(null);
    const tag = await getOrRotateAnonymousTag();
    await adapterRef.current.startAdvertising({ randomTagHex: tag, strategy, useForegroundService: useForeground });
    setAdvertising(true);
    setForegroundSession(useForeground);
  }, []);

  const stopAdvertising = useCallback(async () => {
    await adapterRef.current?.stopAdvertising();
    setAdvertising(false);
    setForegroundSession(false);
  }, []);

  const startDiscovery = useCallback(async (batterySaver = true, strategy: NearbyTopologyStrategy = "cluster") => {
    if (!adapterRef.current) return;
    setLastError(null);
    await adapterRef.current.startDiscovery({ strategy, batterySaver });
    setDiscovering(true);
  }, []);

  const stopDiscovery = useCallback(async () => {
    await adapterRef.current?.stopDiscovery();
    setDiscovering(false);
  }, []);

  const connectToPeer = useCallback(async (endpointId: string) => {
    if (!adapterRef.current) return;
    const tag = await getOrRotateAnonymousTag();
    await adapterRef.current.requestConnection(endpointId, tag);
  }, []);

  const respondToRequest = useCallback(async (accept: boolean) => {
    if (!pendingRequest || !adapterRef.current) return;
    if (accept) {
      await adapterRef.current.acceptConnection(pendingRequest.endpointId);
    } else {
      await adapterRef.current.rejectConnection(pendingRequest.endpointId);
    }
    setPendingRequest(null);
  }, [pendingRequest]);

  const disconnectAll = useCallback(async () => {
    await adapterRef.current?.disconnectAll();
    setAdvertising(false);
    setDiscovering(false);
    setForegroundSession(false);
    setDiscoveredPeers([]);
  }, []);

  const sendDirectMessage = useCallback(async (endpointId: string, message: MessageRecord) => {
    if (!adapterRef.current) return false;
    const envelope: CanonicalMessageEnvelope = {
      id: message.id,
      clientMsgId: message.clientMsgId,
      conversationId: message.conversationId,
      senderId: message.senderId,
      senderDeviceId: message.senderDeviceId,
      messageType: message.messageType,
      body: message.body,
      isEncrypted: message.isEncrypted,
      originTransport: "nearby_native",
      deliveryState: "queued_local",
      replyToId: message.replyToId,
      clientCreatedAt: message.clientCreatedAt,
      serverCreatedAt: null,
    };
    const integrity = await sha256Hex(message.body ?? "");
    const res = await adapterRef.current.sendMessage(endpointId, generateUuidV7(), envelope, integrity);
    return res.queued;
  }, []);

  const refreshPairedDevices = useCallback(async () => {
    if (!session || !user) return;
    try {
      const data = await mobileApiRequest<{ devices: PairedDeviceRecord[] }>("/api/v1/nearby/paired-devices", {
        token: session.access_token,
        deviceId,
      });
      setPairedDevices(data.devices);
      await savePairedDevices(user.id, data.devices);
    } catch {
      // keep cached
    }
  }, [session, user, deviceId]);

  const revokePairedDevice = useCallback(async (id: string) => {
    if (!session) return;
    await mobileApiRequest(`/api/v1/nearby/paired-devices/${id}`, {
      method: "DELETE",
      token: session.access_token,
      deviceId,
    });
    await refreshPairedDevices();
  }, [session, deviceId, refreshPairedDevices]);

  useEffect(() => {
    if (session && user) void refreshPairedDevices();
  }, [session, user, refreshPairedDevices]);

  const value = useMemo<NearbyContextValue>(
    () => ({
      isNativeAvailable: Boolean(adapterRef.current?.isNativeAvailable()),
      radioStatus,
      advertising,
      discovering,
      foregroundSession,
      discoveredPeers,
      pairedDevices,
      pendingRequest,
      identityFingerprint,
      lastError,
      refreshRadioStatus,
      requestPermissions,
      openSettings,
      startAdvertising,
      stopAdvertising,
      startDiscovery,
      stopDiscovery,
      connectToPeer,
      respondToRequest,
      disconnectAll,
      sendDirectMessage,
      revokePairedDevice,
      refreshPairedDevices,
    }),
    [
      radioStatus,
      advertising,
      discovering,
      foregroundSession,
      discoveredPeers,
      pairedDevices,
      pendingRequest,
      identityFingerprint,
      lastError,
      refreshRadioStatus,
      requestPermissions,
      openSettings,
      startAdvertising,
      stopAdvertising,
      startDiscovery,
      stopDiscovery,
      connectToPeer,
      respondToRequest,
      disconnectAll,
      sendDirectMessage,
      revokePairedDevice,
      refreshPairedDevices,
    ]
  );

  return <NearbyContext.Provider value={value}>{children}</NearbyContext.Provider>;
}

export function useNearby() {
  const ctx = useContext(NearbyContext);
  if (!ctx) throw new Error("useNearby must be used inside NearbyProvider.");
  return ctx;
}
