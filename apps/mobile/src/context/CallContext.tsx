import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Alert, PermissionsAndroid, Platform } from "react-native";
import { useRouter } from "expo-router";
import * as Notifications from "expo-notifications";
import {
  CALL_SOCKET_EVENTS,
  classifyCallQuality,
  type CallMediaKind,
  type CallQualityLevel,
  type CallSessionRecord,
  type CallSignalPayload,
  type IceConfigurationResponse,
} from "@nodus/shared-types";
import { mobileApiRequest } from "@/lib/api-client";
import { cacheCallHistory, getCachedPeerDisplayName } from "@/lib/db/sqlite";
import { useAuth } from "./AuthContext";
import { useChat } from "./ChatContext";

// Lazy load react-native-webrtc so Node/Vitest tests and non-native environments stay safe
let webrtcMod: typeof import("react-native-webrtc") | null = null;
function getWebRtc() {
  if (!webrtcMod) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      webrtcMod = require("react-native-webrtc") as typeof import("react-native-webrtc");
    } catch {
      webrtcMod = null;
    }
  }
  return webrtcMod;
}

export type MobileCallStatus =
  | "Initiating"
  | "Ringing"
  | "Incoming"
  | "Connecting"
  | "Connected"
  | "Reconnecting"
  | "Ended"
  | "Rejected"
  | "Missed"
  | "Failed";

export interface ActiveMobileCall {
  call: CallSessionRecord;
  peerName: string;
  direction: "incoming" | "outgoing";
  status: MobileCallStatus;
  audioEnabled: boolean;
  videoEnabled: boolean;
  speakerOn: boolean;
  quality: CallQualityLevel;
  durationSec: number;
  localStreamUrl: string | null;
  remoteStreamUrl: string | null;
}

interface CallContextValue {
  activeCall: ActiveMobileCall | null;
  webrtcAvailable: boolean;
  startCall: (params: {
    conversationId: string;
    peerUserId: string;
    peerName: string;
    mediaKind: CallMediaKind;
  }) => Promise<void>;
  acceptIncoming: () => Promise<void>;
  declineIncoming: () => Promise<void>;
  endCall: () => Promise<void>;
  toggleMute: () => void;
  toggleVideo: () => Promise<void>;
  switchCamera: () => void;
  toggleSpeakerHint: () => void;
}

const CallContext = createContext<CallContextValue | null>(null);

async function requestCallPermissions(wantVideo: boolean): Promise<boolean> {
  if (Platform.OS !== "android") return true;
  const perms = [
    PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
    ...(wantVideo ? [PermissionsAndroid.PERMISSIONS.CAMERA] : []),
  ].filter((p): p is NonNullable<typeof p> => Boolean(p));
  const results = await PermissionsAndroid.requestMultiple(perms);
  return perms.every((p) => results[p] === PermissionsAndroid.RESULTS.GRANTED);
}

export function CallProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const { user, session, deviceId } = useAuth();
  const { socket, conversations } = useChat();
  const conversationsRef = useRef(conversations);
  conversationsRef.current = conversations;

  const [active, setActive] = useState<ActiveMobileCall | null>(null);
  const webrtcAvailable = Boolean(getWebRtc()?.RTCPeerConnection);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pcRef = useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const localStreamRef = useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const remoteStreamRef = useRef<any>(null);
  const pendingIceRef = useRef<Array<{ candidate?: string; sdpMid?: string | null; sdpMLineIndex?: number | null }>>([]);
  const pendingOfferRef = useRef<{ callId: string; fromUserId: string; sdp: string } | null>(null);
  const pendingAcceptedRef = useRef<{ callId: string; byUserId: string } | null>(null);
  const activeCallIdRef = useRef<string | null>(null);
  const durationTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const statsTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const ringTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const userId = user?.id ?? null;
  const token = session?.access_token ?? null;
  const tokenRef = useRef<string | null>(token);
  tokenRef.current = token;

  const cleanupMedia = useCallback(() => {
    if (durationTimerRef.current) clearInterval(durationTimerRef.current);
    if (statsTimerRef.current) clearInterval(statsTimerRef.current);
    if (ringTimerRef.current) clearTimeout(ringTimerRef.current);
    durationTimerRef.current = null;
    statsTimerRef.current = null;
    ringTimerRef.current = null;

    pendingIceRef.current = [];
    pendingOfferRef.current = null;
    pendingAcceptedRef.current = null;
    activeCallIdRef.current = null;

    try {
      localStreamRef.current?.getTracks?.().forEach((t: { stop: () => void }) => t.stop());
    } catch {
      // ignore
    }
    try {
      pcRef.current?.close?.();
    } catch {
      // ignore
    }
    localStreamRef.current = null;
    remoteStreamRef.current = null;
    pcRef.current = null;
  }, []);

  const flushPendingIce = useCallback(async (pc: { remoteDescription?: unknown; addIceCandidate: (c: unknown) => Promise<void> }) => {
    const rtc = getWebRtc();
    if (!rtc || !pc.remoteDescription || pendingIceRef.current.length === 0) return;
    const queued = pendingIceRef.current.splice(0, pendingIceRef.current.length);
    for (const c of queued) {
      try {
        await pc.addIceCandidate(new rtc.RTCIceCandidate(c));
      } catch {
        // ignore stale ICE candidate
      }
    }
  }, []);

  const sendOffer = useCallback(
    async (
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      pc: any,
      callId: string,
      targetUserId: string
    ) => {
      if (!socket) return;
      const offer = await pc.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: true,
      });
      await pc.setLocalDescription(offer);
      socket.emit(CALL_SOCKET_EVENTS.SIGNAL, {
        callId,
        targetUserId,
        signal: { type: "offer", sdp: offer.sdp },
      } satisfies CallSignalPayload);
    },
    [socket]
  );

  const handleRemoteOffer = useCallback(
    async (
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      pc: any,
      callId: string,
      fromUserId: string,
      sdp: string
    ) => {
      const rtc = getWebRtc();
      if (!rtc || !socket) return;
      if (pc.signalingState === "have-local-offer") {
        await pc.setLocalDescription({ type: "rollback" }).catch(() => {});
      }
      await pc.setRemoteDescription(new rtc.RTCSessionDescription({ type: "offer", sdp }));
      await flushPendingIce(pc);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      socket.emit(CALL_SOCKET_EVENTS.SIGNAL, {
        callId,
        targetUserId: fromUserId,
        signal: { type: "answer", sdp: answer.sdp },
      } satisfies CallSignalPayload);
    },
    [socket, flushPendingIce]
  );

  const createPeerConnection = useCallback(
    async (callId: string, targetUserId: string) => {
      const rtc = getWebRtc();
      if (!rtc) {
        throw new Error("Native WebRTC module is not installed in this build.");
      }

      let iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }> = [
        { urls: "stun:stun.l.google.com:19302" },
      ];
      if (tokenRef.current) {
        try {
          const ice = await mobileApiRequest<IceConfigurationResponse>("/api/v1/nearby/ice-servers", {
            token: tokenRef.current,
            deviceId,
          });
          if (ice.iceServers?.length > 0) {
            iceServers = ice.iceServers;
          }
        } catch {
          // Fall back to public STUN if ICE config request temporarily fails
        }
      }

      const pc = new rtc.RTCPeerConnection({ iceServers });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (pc as any).onaddstream = (ev: { stream?: any }) => {
        if (ev.stream) {
          remoteStreamRef.current = ev.stream;
          setActive((prev) =>
            prev ? { ...prev, remoteStreamUrl: ev.stream.toURL?.() ?? null } : prev
          );
        }
      };

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (pc as any).ontrack = (ev: { streams?: any[]; track?: any }) => {
        const stream = ev.streams?.[0];
        if (stream) {
          remoteStreamRef.current = stream;
          setActive((prev) =>
            prev ? { ...prev, remoteStreamUrl: stream.toURL?.() ?? null } : prev
          );
        }
      };

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (pc as any).onicecandidate = (ev: { candidate?: any }) => {
        if (ev.candidate && socket) {
          socket.emit(CALL_SOCKET_EVENTS.SIGNAL, {
            callId,
            targetUserId,
            signal: {
              type: "ice",
              candidate: {
                candidate: ev.candidate.candidate,
                sdpMid: ev.candidate.sdpMid,
                sdpMLineIndex: ev.candidate.sdpMLineIndex,
              },
            },
          } satisfies CallSignalPayload);
        }
      };

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (pc as any).onconnectionstatechange = () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const state = (pc as any).connectionState as string | undefined;
        if (state === "connected") {
          if (ringTimerRef.current) {
            clearTimeout(ringTimerRef.current);
            ringTimerRef.current = null;
          }
          setActive((prev) => (prev ? { ...prev, status: "Connected" } : prev));
          if (!durationTimerRef.current) {
            durationTimerRef.current = setInterval(() => {
              setActive((prev) => (prev ? { ...prev, durationSec: prev.durationSec + 1 } : prev));
            }, 1000);
          }
          if (!statsTimerRef.current) {
            statsTimerRef.current = setInterval(async () => {
              try {
                const stats = await pc.getStats();
                let rttMs: number | null = null;
                let lossPct: number | null = null;
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                stats.forEach((report: any) => {
                  if (report.type === "candidate-pair" && report.state === "succeeded") {
                    if (typeof report.currentRoundTripTime === "number") {
                      rttMs = Math.round(report.currentRoundTripTime * 1000);
                    }
                  }
                  if (report.type === "inbound-rtp" && report.kind === "audio") {
                    const lost = Number(report.packetsLost ?? 0);
                    const recv = Number(report.packetsReceived ?? 0);
                    if (lost + recv > 0) lossPct = (lost / (lost + recv)) * 100;
                  }
                });
                const liveState = (pc as { connectionState?: string }).connectionState;
                const q = classifyCallQuality({
                  rttMs,
                  packetLossPct: lossPct,
                  reconnecting: liveState === "disconnected",
                });
                setActive((prev) => (prev ? { ...prev, quality: q } : prev));
              } catch {
                // Ignore transient stats error
              }
            }, 3000);
          }
          if (tokenRef.current) {
            void mobileApiRequest(`/api/v1/calls/${callId}/connected`, {
              method: "POST",
              token: tokenRef.current,
              deviceId,
            }).catch(() => {});
          }
        } else if (state === "disconnected") {
          setActive((prev) =>
            prev ? { ...prev, status: "Reconnecting", quality: "reconnecting" } : prev
          );
        } else if (state === "failed") {
          setActive((prev) => (prev ? { ...prev, status: "Failed" } : prev));
        }
      };

      pcRef.current = pc;
      return pc;
    },
    [deviceId, socket]
  );

  const startCall = useCallback(
    async (params: {
      conversationId: string;
      peerUserId: string;
      peerName: string;
      mediaKind: CallMediaKind;
    }) => {
      const rtc = getWebRtc();
      if (!rtc) {
        Alert.alert(
          "WebRTC Unavailable",
          "Native voice/video calls require a compiled Nodus dev/release build with react-native-webrtc."
        );
        return;
      }
      if (!tokenRef.current || !userId) {
        Alert.alert("Sign in required", "Please sign in to place a call.");
        return;
      }
      if (active) {
        Alert.alert("Call active", "End the current call before starting a new one.");
        return;
      }

      const wantVideo = params.mediaKind === "video";
      const ok = await requestCallPermissions(wantVideo);
      if (!ok) {
        Alert.alert("Permission required", "Allow microphone (and camera for video calls) to call.");
        return;
      }

      try {
        const stream = await rtc.mediaDevices.getUserMedia({
          audio: true,
          video: wantVideo ? { facingMode: "user", width: 640, height: 480, frameRate: 24 } : false,
        });
        localStreamRef.current = stream;

        const { call } = await mobileApiRequest<{ call: CallSessionRecord }>("/api/v1/calls", {
          method: "POST",
          token: tokenRef.current,
          deviceId,
          body: {
            conversationId: params.conversationId,
            recipientUserId: params.peerUserId,
            mediaKind: params.mediaKind,
            callType: "direct",
            route: "internet_webrtc",
          },
        });

        activeCallIdRef.current = call.id;
        setActive({
          call,
          peerName: params.peerName,
          direction: "outgoing",
          status: "Ringing",
          audioEnabled: true,
          videoEnabled: wantVideo,
          speakerOn: wantVideo,
          quality: "good",
          durationSec: 0,
          localStreamUrl: stream.toURL?.() ?? null,
          remoteStreamUrl: null,
        });
        void cacheCallHistory(userId, [{ ...call, peerDisplayName: params.peerName }]).catch(() => {});
        router.push("/call");

        const pc = await createPeerConnection(call.id, params.peerUserId);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        stream.getTracks().forEach((t: any) => pc.addTrack(t, stream));

        // 45s unanswered ring timeout
        ringTimerRef.current = setTimeout(() => {
          ringTimerRef.current = null;
          if (activeCallIdRef.current !== call.id) return;
          cleanupMedia();
          setActive(null);
          if (tokenRef.current) {
            void mobileApiRequest(`/api/v1/calls/${call.id}/missed`, {
              method: "POST",
              token: tokenRef.current,
              deviceId,
              body: { reason: "ring_timeout" },
            }).catch(() => {});
          }
          router.back();
        }, 45_000);

        if (pendingAcceptedRef.current && pendingAcceptedRef.current.callId === call.id) {
          const accepted = pendingAcceptedRef.current;
          pendingAcceptedRef.current = null;
          setActive((prev) => (prev ? { ...prev, status: "Connecting" } : prev));
          await sendOffer(pc, accepted.callId, accepted.byUserId);
        }
      } catch (err) {
        cleanupMedia();
        setActive(null);
        Alert.alert("Call failed", err instanceof Error ? err.message : "Could not start call.");
      }
    },
    [active, userId, deviceId, router, createPeerConnection, cleanupMedia, sendOffer]
  );

  const acceptIncoming = useCallback(async () => {
    const rtc = getWebRtc();
    if (!active || !rtc || !tokenRef.current) return;
    const callId = active.call.id;
    const initiatorUserId = active.call.initiatorUserId;
    const wantVideo = active.call.mediaKind === "video";

    const ok = await requestCallPermissions(wantVideo);
    if (!ok) {
      Alert.alert("Permission required", "Allow microphone/camera permission to answer this call.");
      return;
    }

    try {
      const stream = await rtc.mediaDevices.getUserMedia({
        audio: true,
        video: wantVideo ? { facingMode: "user", width: 640, height: 480, frameRate: 24 } : false,
      });
      localStreamRef.current = stream;

      // CRITICAL: Create PeerConnection & attach local tracks BEFORE calling /accept
      // so the caller's immediate SDP offer is never dropped!
      const pc = await createPeerConnection(callId, initiatorUserId);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      stream.getTracks().forEach((t: any) => pc.addTrack(t, stream));
      activeCallIdRef.current = callId;
      setActive((prev) =>
        prev
          ? {
              ...prev,
              status: "Connecting",
              videoEnabled: wantVideo,
              localStreamUrl: stream.toURL?.() ?? null,
            }
          : prev
      );

      await mobileApiRequest(`/api/v1/calls/${callId}/accept`, {
        method: "POST",
        token: tokenRef.current,
        deviceId,
      });

      if (pendingOfferRef.current && pendingOfferRef.current.callId === callId) {
        const offer = pendingOfferRef.current;
        pendingOfferRef.current = null;
        await handleRemoteOffer(pc, offer.callId, offer.fromUserId, offer.sdp);
      }
    } catch (err) {
      cleanupMedia();
      setActive(null);
      Alert.alert("Could not answer", err instanceof Error ? err.message : "Error accepting call.");
    }
  }, [active, deviceId, createPeerConnection, handleRemoteOffer, cleanupMedia]);

  const declineIncoming = useCallback(async () => {
    const callId = active?.call.id;
    cleanupMedia();
    setActive(null);
    if (callId && tokenRef.current) {
      await mobileApiRequest(`/api/v1/calls/${callId}/decline`, {
        method: "POST",
        token: tokenRef.current,
        deviceId,
      }).catch(() => {});
    }
    if (router.canGoBack()) router.back();
  }, [active, deviceId, cleanupMedia, router]);

  const endCall = useCallback(async () => {
    const callId = active?.call.id;
    cleanupMedia();
    setActive(null);
    if (callId && tokenRef.current) {
      await mobileApiRequest(`/api/v1/calls/${callId}/end`, {
        method: "POST",
        token: tokenRef.current,
        deviceId,
        body: { reason: "user_hung_up" },
      }).catch(() => {});
    }
    if (router.canGoBack()) router.back();
  }, [active, deviceId, cleanupMedia, router]);

  const toggleMute = useCallback(() => {
    const next = !(active?.audioEnabled ?? true);
    localStreamRef.current?.getAudioTracks?.().forEach((t: { enabled: boolean }) => {
      t.enabled = next;
    });
    setActive((prev) => (prev ? { ...prev, audioEnabled: next } : prev));
  }, [active?.audioEnabled]);

  const toggleVideo = useCallback(async () => {
    const rtc = getWebRtc();
    if (!active || !pcRef.current || !rtc || !socket) return;
    const peerId =
      active.direction === "outgoing" ? active.call.peerUserId : active.call.initiatorUserId;
    if (!peerId) return;

    const existing = localStreamRef.current?.getVideoTracks?.() ?? [];
    if (existing.length > 0) {
      const next = !active.videoEnabled;
      existing.forEach((t: { enabled: boolean }) => {
        t.enabled = next;
      });
      setActive((prev) => (prev ? { ...prev, videoEnabled: next } : prev));
      return;
    }

    const ok = await requestCallPermissions(true);
    if (!ok) {
      Alert.alert("Permission required", "Allow camera permission to enable video.");
      return;
    }
    try {
      const camStream = await rtc.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: 640, height: 480, frameRate: 24 },
      });
      const vTrack = camStream.getVideoTracks()[0];
      if (!vTrack) return;
      localStreamRef.current?.addTrack?.(vTrack);
      pcRef.current.addTrack(vTrack, localStreamRef.current ?? camStream);
      await sendOffer(pcRef.current, active.call.id, peerId);
      setActive((prev) =>
        prev
          ? {
              ...prev,
              videoEnabled: true,
              localStreamUrl: (localStreamRef.current ?? camStream).toURL?.() ?? null,
            }
          : prev
      );
    } catch {
      Alert.alert("Camera error", "Could not start camera.");
    }
  }, [active, socket, sendOffer]);

  const switchCamera = useCallback(() => {
    const tracks = localStreamRef.current?.getVideoTracks?.() ?? [];
    if (tracks[0]?._switchCamera) {
      tracks[0]._switchCamera();
    }
  }, []);

  const toggleSpeakerHint = useCallback(() => {
    setActive((prev) => (prev ? { ...prev, speakerOn: !prev.speakerOn } : prev));
  }, []);

  // Wire authenticated call signaling listeners on shared ChatContext socket
  useEffect(() => {
    if (!socket || !userId) return;

    const resolveCallerNameSync = (call: CallSessionRecord, peerId?: string | null): string => {
      if (call.peerDisplayName?.trim()) return call.peerDisplayName.trim();
      if (call.peerUsername?.trim()) return `@${call.peerUsername.trim()}`;
      const match = conversationsRef.current.find(
        (c) => c.id === call.conversationId || (peerId && c.peer?.id === peerId)
      );
      if (match?.peer?.displayName) return match.peer.displayName;
      if (match?.peer?.username) return `@${match.peer.username}`;
      return "Incoming call";
    };

    const onInvite = (payload: { call: CallSessionRecord; fromUserId: string }) => {
      if (payload.fromUserId === userId) return;
      const peerName = resolveCallerNameSync(payload.call, payload.fromUserId);
      setActive((prev) => {
        if (prev) return prev;
        void Notifications.scheduleNotificationAsync({
          content: {
            title: payload.call.mediaKind === "video" ? "Incoming video call" : "Incoming voice call",
            body: peerName,
            data: { callId: payload.call.id, type: "call_invite" },
            ...(Platform.OS === "android" ? { channelId: "nodus_calls" } : {}),
          },
          trigger: null,
        }).catch(() => {});
        router.push("/call");
        return {
          call: payload.call,
          peerName,
          direction: "incoming",
          status: "Incoming",
          audioEnabled: true,
          videoEnabled: payload.call.mediaKind === "video",
          speakerOn: payload.call.mediaKind === "video",
          quality: "good",
          durationSec: 0,
          localStreamUrl: null,
          remoteStreamUrl: null,
        };
      });
      if (!payload.call.peerDisplayName?.trim() && peerName === "Incoming call") {
        void getCachedPeerDisplayName(userId, payload.fromUserId).then((cachedName) => {
          if (!cachedName) return;
          setActive((prev) =>
            prev && prev.call.id === payload.call.id ? { ...prev, peerName: cachedName } : prev
          );
        });
      }
    };

    const onAccepted = async (payload: { call: CallSessionRecord; byUserId: string }) => {
      if (payload.byUserId === userId) return;
      if (ringTimerRef.current) {
        clearTimeout(ringTimerRef.current);
        ringTimerRef.current = null;
      }
      const pc = pcRef.current;
      if (!pc) {
        pendingAcceptedRef.current = { callId: payload.call.id, byUserId: payload.byUserId };
        return;
      }
      setActive((prev) => (prev ? { ...prev, status: "Connecting" } : prev));
      try {
        await sendOffer(pc, payload.call.id, payload.byUserId);
      } catch {
        setActive((prev) => (prev ? { ...prev, status: "Failed" } : prev));
      }
    };

    const onSignal = async (payload: {
      callId: string;
      fromUserId: string;
      signal: CallSignalPayload["signal"];
    }) => {
      const rtc = getWebRtc();
      const pc = pcRef.current;
      if (!pc || !rtc) {
        if (payload.signal.type === "offer" && payload.signal.sdp) {
          pendingOfferRef.current = {
            callId: payload.callId,
            fromUserId: payload.fromUserId,
            sdp: payload.signal.sdp,
          };
        } else if (payload.signal.type === "ice" && payload.signal.candidate) {
          pendingIceRef.current.push(payload.signal.candidate);
        }
        return;
      }
      try {
        if (payload.signal.type === "offer" && payload.signal.sdp) {
          await handleRemoteOffer(pc, payload.callId, payload.fromUserId, payload.signal.sdp);
        } else if (payload.signal.type === "answer" && payload.signal.sdp) {
          if (pc.signalingState === "have-local-offer") {
            await pc.setRemoteDescription(
              new rtc.RTCSessionDescription({ type: "answer", sdp: payload.signal.sdp })
            );
            await flushPendingIce(pc);
          }
        } else if (payload.signal.type === "ice" && payload.signal.candidate) {
          if (pc.remoteDescription) {
            await pc.addIceCandidate(new rtc.RTCIceCandidate(payload.signal.candidate));
          } else {
            pendingIceRef.current.push(payload.signal.candidate);
          }
        }
      } catch {
        // Ignore stale signaling frame
      }
    };

    const onEnded = (payload?: { call?: CallSessionRecord }) => {
      if (payload?.call && userId) {
        void cacheCallHistory(userId, [payload.call]).catch(() => {});
      }
      cleanupMedia();
      setActive(null);
      if (router.canGoBack()) router.back();
    };

    const onTimeout = (payload?: { call?: CallSessionRecord }) => {
      const peerId = payload?.call
        ? payload.call.initiatorUserId === userId
          ? payload.call.peerUserId
          : payload.call.initiatorUserId
        : null;
      const missedName = payload?.call
        ? resolveCallerNameSync(payload.call, peerId)
        : "Missed call";
      void Notifications.scheduleNotificationAsync({
        content: {
          title: "Missed call",
          body: missedName,
          data: { type: "call_missed" },
          ...(Platform.OS === "android" ? { channelId: "nodus_calls" } : {}),
        },
        trigger: null,
      }).catch(() => {});
      onEnded(payload);
    };

    socket.on(CALL_SOCKET_EVENTS.INVITE, onInvite);
    socket.on(CALL_SOCKET_EVENTS.ACCEPTED, onAccepted);
    socket.on(CALL_SOCKET_EVENTS.SIGNAL, onSignal);
    socket.on(CALL_SOCKET_EVENTS.REJECTED, onEnded);
    socket.on(CALL_SOCKET_EVENTS.ENDED, onEnded);
    socket.on(CALL_SOCKET_EVENTS.TIMEOUT, onTimeout);

    return () => {
      socket.off(CALL_SOCKET_EVENTS.INVITE, onInvite);
      socket.off(CALL_SOCKET_EVENTS.ACCEPTED, onAccepted);
      socket.off(CALL_SOCKET_EVENTS.SIGNAL, onSignal);
      socket.off(CALL_SOCKET_EVENTS.REJECTED, onEnded);
      socket.off(CALL_SOCKET_EVENTS.ENDED, onEnded);
      socket.off(CALL_SOCKET_EVENTS.TIMEOUT, onTimeout);
    };
  }, [socket, userId, router, cleanupMedia, sendOffer, handleRemoteOffer, flushPendingIce]);

  const value = useMemo<CallContextValue>(
    () => ({
      activeCall: active,
      webrtcAvailable,
      startCall,
      acceptIncoming,
      declineIncoming,
      endCall,
      toggleMute,
      toggleVideo,
      switchCamera,
      toggleSpeakerHint,
    }),
    [
      active,
      webrtcAvailable,
      startCall,
      acceptIncoming,
      declineIncoming,
      endCall,
      toggleMute,
      toggleVideo,
      switchCamera,
      toggleSpeakerHint,
    ]
  );

  return <CallContext.Provider value={value}>{children}</CallContext.Provider>;
}

export function useMobileCalls() {
  const ctx = useContext(CallContext);
  if (!ctx) throw new Error("useMobileCalls must be used inside CallProvider.");
  return ctx;
}
