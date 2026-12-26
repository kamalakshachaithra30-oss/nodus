import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Modal,
  PermissionsAndroid,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import * as Notifications from "expo-notifications";
import { AlertCircle, PhoneOff, RefreshCw, ShieldAlert } from "lucide-react-native";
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
import {
  registerNativeCallAccount,
  setNativeCallAudioRoute,
  startNativeCallAudio,
  startNativeIncomingRingtone,
  startNativeOutgoingRingback,
  stopNativeCallAudio,
  stopNativeRingtone,
  type CallAudioRoute,
} from "@/lib/call-audio";
import { cacheCallHistory, getCachedPeerDisplayName } from "@/lib/db/sqlite";
import { claimCallNotificationSlot, dismissCallNotification } from "@/lib/notifications";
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
  peerAvatarUrl: string | null;
  direction: "incoming" | "outgoing";
  status: MobileCallStatus;
  errorHint: string | null;
  audioEnabled: boolean;
  videoEnabled: boolean;
  hasRemoteVideo: boolean;
  speakerOn: boolean;
  audioRoute: CallAudioRoute;
  availableAudioRoutes: CallAudioRoute[];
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
  hydrateIncomingCall: (callId: string, autoAccept?: boolean) => Promise<void>;
  acceptIncoming: () => Promise<void>;
  declineIncoming: () => Promise<void>;
  declineCallById: (callId: string) => Promise<void>;
  endCall: () => Promise<void>;
  toggleMute: () => void;
  toggleVideo: () => Promise<void>;
  switchCamera: () => void;
  selectAudioRoute: (route: CallAudioRoute) => Promise<void>;
  toggleSpeakerHint: () => void;
}

type CallNoticeKind = "ended" | "reconnecting" | "permission" | "error";

interface CallNoticeState {
  kind: CallNoticeKind;
  title: string;
  message: string;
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
  const [notice, setNotice] = useState<CallNoticeState | null>(null);
  const webrtcAvailable = Boolean(getWebRtc()?.RTCPeerConnection);

  const showNotice = useCallback((kind: CallNoticeKind, title: string, message: string) => {
    setNotice({ kind, title, message });
  }, []);

  const socketRef = useRef(socket);
  socketRef.current = socket;

  useEffect(() => {
    void registerNativeCallAccount();
  }, []);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pcRef = useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const localStreamRef = useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const remoteStreamRef = useRef<any>(null);
  const pendingIceRef = useRef<
    Array<{
      callId: string;
      candidate: { candidate?: string; sdpMid?: string | null; sdpMLineIndex?: number | null };
    }>
  >([]);
  const pendingOfferRef = useRef<{ callId: string; fromUserId: string; sdp: string } | null>(null);
  const pendingAcceptedRef = useRef<{ callId: string; byUserId: string } | null>(null);
  const activeCallIdRef = useRef<string | null>(null);
  const iceRestartedRef = useRef<boolean>(false);
  const hasTurnRef = useRef<boolean>(false);
  const connectedOnceRef = useRef<boolean>(false);
  const durationTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const statsTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const ringTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const userId = user?.id ?? null;
  const token = session?.access_token ?? null;
  const tokenRef = useRef<string | null>(token);
  tokenRef.current = token;

  const cleanupMedia = useCallback(() => {
    const prevCallId = activeCallIdRef.current;
    if (prevCallId) void dismissCallNotification(prevCallId);
    void stopNativeRingtone();
    void stopNativeCallAudio();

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
    iceRestartedRef.current = false;
    hasTurnRef.current = false;
    connectedOnceRef.current = false;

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

  const emitSignal = useCallback((payload: CallSignalPayload) => {
    const activeSocket = socketRef.current;
    if (!activeSocket || !activeSocket.connected) return;
    activeSocket.emit(
      CALL_SOCKET_EVENTS.SIGNAL,
      payload,
      (ack?: { ok?: boolean; error?: string }) => {
        if (ack && ack.ok === false && ack.error) {
          console.warn("[Nodus Mobile Call] Signal rejected:", ack.error, payload.signal.type);
        }
      }
    );
  }, []);

  const flushPendingIce = useCallback(
    async (
      pc: { remoteDescription?: unknown; addIceCandidate: (c: unknown) => Promise<void> },
      callId: string
    ) => {
      const rtc = getWebRtc();
      if (!rtc || !pc.remoteDescription || pendingIceRef.current.length === 0) return;
      const queued = pendingIceRef.current.filter((item) => item.callId === callId);
      pendingIceRef.current = pendingIceRef.current.filter((item) => item.callId !== callId);
      for (const item of queued) {
        try {
          await pc.addIceCandidate(new rtc.RTCIceCandidate(item.candidate));
        } catch {
          // ignore stale ICE candidate
        }
      }
    },
    []
  );

  const sendOffer = useCallback(
    async (
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      pc: any,
      callId: string,
      targetUserId: string,
      opts?: { iceRestart?: boolean }
    ) => {
      const offer = await pc.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: true,
        ...(opts?.iceRestart ? { iceRestart: true } : {}),
      });
      await pc.setLocalDescription(offer);
      emitSignal({
        callId,
        targetUserId,
        signal: { type: "offer", sdp: offer.sdp },
      });
    },
    [emitSignal]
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
      if (!rtc) return;
      if (pc.signalingState === "have-local-offer") {
        const isPolite = Boolean(userId && userId < fromUserId);
        if (!isPolite) {
          return;
        }
        await pc.setLocalDescription({ type: "rollback" }).catch(() => {});
      }
      await pc.setRemoteDescription(new rtc.RTCSessionDescription({ type: "offer", sdp }));
      await flushPendingIce(pc, callId);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      emitSignal({
        callId,
        targetUserId: fromUserId,
        signal: { type: "answer", sdp: answer.sdp },
      });
    },
    [userId, emitSignal, flushPendingIce]
  );

  const sanitizeIceServers = (
    raw: Array<{ urls: string | string[]; username?: string; credential?: string }>
  ) => {
    const schemeRe = /^(stuns?|turns?):/i;
    const valid: Array<{ urls: string | string[]; username?: string; credential?: string }> = [];
    for (const entry of raw) {
      const urls = (Array.isArray(entry.urls) ? entry.urls : [entry.urls])
        .map((u) => (typeof u === "string" ? u.trim() : ""))
        .filter((u) => schemeRe.test(u));
      if (urls.length === 0) continue;
      valid.push({
        ...entry,
        urls: urls.length === 1 ? urls[0]! : urls,
      });
    }
    if (valid.length === 0) {
      return [
        {
          urls: [
            "stun:stun.l.google.com:19302",
            "stun:stun1.l.google.com:19302",
            "stun:stun2.l.google.com:19302",
          ],
        },
      ];
    }
    return valid;
  };

  const createPeerConnection = useCallback(
    async (callId: string, targetUserId: string, isInitiator: boolean) => {
      const rtc = getWebRtc();
      if (!rtc) {
        throw new Error("Native WebRTC module is not installed in this build.");
      }

      let iceServers = sanitizeIceServers([]);
      let hasTurn = false;
      if (tokenRef.current) {
        try {
          const ice = await mobileApiRequest<IceConfigurationResponse>("/api/v1/nearby/ice-servers", {
            token: tokenRef.current,
            deviceId,
          });
          if (ice.iceServers?.length > 0) {
            iceServers = sanitizeIceServers(ice.iceServers);
            hasTurn = Boolean(ice.hasTurn);
          }
        } catch {
          // Fall back to public STUN if ICE config request temporarily fails
        }
      }
      hasTurnRef.current = hasTurn;

      const pc = new rtc.RTCPeerConnection({ iceServers });

      const syncRemoteStream = (
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        stream: any
      ) => {
        if (!stream) return;
        remoteStreamRef.current = stream;
        const hasVideoTrack = Boolean(
          stream.getVideoTracks?.().some((t: { readyState?: string }) => t.readyState !== "ended")
        );
        setActive((prev) =>
          prev
            ? {
                ...prev,
                remoteStreamUrl: stream.toURL?.() ?? prev.remoteStreamUrl,
                hasRemoteVideo: hasVideoTrack || prev.hasRemoteVideo,
              }
            : prev
        );
      };

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (pc as any).onaddstream = (ev: { stream?: any }) => {
        syncRemoteStream(ev.stream);
      };

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (pc as any).ontrack = (ev: { streams?: any[]; track?: any }) => {
        if (ev.streams?.[0]) {
          syncRemoteStream(ev.streams[0]);
        } else if (ev.track) {
          // Fallback for Unified Plan streams arriving without ev.streams[0]
          const existing = remoteStreamRef.current ?? new rtc.MediaStream();
          const alreadyHas = existing
            .getTracks?.()
            .some((t: { id?: string }) => t.id === ev.track.id);
          if (!alreadyHas && existing.addTrack) {
            existing.addTrack(ev.track);
          }
          syncRemoteStream(existing);
        }
      };

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (pc as any).onicecandidate = (ev: { candidate?: any }) => {
        if (ev.candidate) {
          emitSignal({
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
          });
        }
      };

      const markConnected = () => {
        void stopNativeRingtone();
        if (ringTimerRef.current) {
          clearTimeout(ringTimerRef.current);
          ringTimerRef.current = null;
        }
        iceRestartedRef.current = false;
        setActive((prev) =>
          prev ? { ...prev, status: "Connected", errorHint: null } : prev
        );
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
        if (!connectedOnceRef.current && tokenRef.current) {
          connectedOnceRef.current = true;
          void mobileApiRequest(`/api/v1/calls/${callId}/connected`, {
            method: "POST",
            token: tokenRef.current,
            deviceId,
          }).catch(() => {});
        }
      };

      const handleFailure = () => {
        if (isInitiator && !iceRestartedRef.current && pc.signalingState === "stable") {
          iceRestartedRef.current = true;
          setActive((prev) =>
            prev
              ? {
                  ...prev,
                  status: "Reconnecting",
                  quality: "reconnecting",
                  errorHint: null,
                }
              : prev
          );
          void sendOffer(pc, callId, targetUserId, { iceRestart: true }).catch(() => {
            setActive((prev) =>
              prev
                ? {
                    ...prev,
                    status: "Failed",
                    errorHint: hasTurnRef.current
                      ? "Media connection failed. Check your network and try again."
                      : "TURN relay is not configured on the server — required for Wi-Fi ↔ mobile data or strict NATs.",
                  }
                : prev
            );
          });
          return;
        }
        setActive((prev) =>
          prev
            ? {
                ...prev,
                status: "Failed",
                errorHint: hasTurnRef.current
                  ? "Media connection failed. Check your network and try again."
                  : "TURN relay is not configured on the server — required for Wi-Fi ↔ mobile data or strict NATs.",
              }
            : prev
        );
      };

      // Listen to BOTH iceConnectionState (more reliable on Android react-native-webrtc)
      // and connectionState!
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (pc as any).oniceconnectionstatechange = () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const iceState = (pc as any).iceConnectionState as string | undefined;
        if (iceState === "connected" || iceState === "completed") {
          markConnected();
        } else if (iceState === "disconnected") {
          setActive((prev) =>
            prev ? { ...prev, status: "Reconnecting", quality: "reconnecting" } : prev
          );
        } else if (iceState === "failed") {
          handleFailure();
        }
      };

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (pc as any).onconnectionstatechange = () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const state = (pc as any).connectionState as string | undefined;
        if (state === "connected") {
          markConnected();
        } else if (state === "disconnected") {
          setActive((prev) =>
            prev ? { ...prev, status: "Reconnecting", quality: "reconnecting" } : prev
          );
        } else if (state === "failed") {
          handleFailure();
        }
      };

      pcRef.current = pc;
      return pc;
    },
    [deviceId, emitSignal, sendOffer]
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
        showNotice(
          "error",
          "WebRTC Unavailable",
          "Native voice and video calls require a compiled Nodus dev/release build with react-native-webrtc."
        );
        return;
      }
      if (!tokenRef.current || !userId) {
        showNotice("error", "Sign in required", "Please sign in to place a call.");
        return;
      }
      if (active) {
        showNotice("ended", "Call active", "End the current call before starting a new one.");
        return;
      }

      const wantVideo = params.mediaKind === "video";
      const ok = await requestCallPermissions(wantVideo);
      if (!ok) {
        showNotice(
          "permission",
          "Permission required",
          "Allow microphone (and camera for video calls) to place a call."
        );
        return;
      }

      let createdCallId: string | null = null;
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
        createdCallId = call.id;

        activeCallIdRef.current = call.id;
        const peerAvatarUrl =
          conversationsRef.current.find(
            (c) => c.id === params.conversationId || c.peer?.id === params.peerUserId
          )?.peer?.avatarUrl ?? null;
        const audioSt = await startNativeCallAudio(wantVideo);
        void startNativeOutgoingRingback();
        setActive({
          call,
          peerName: params.peerName,
          peerAvatarUrl,
          direction: "outgoing",
          status: "Ringing",
          errorHint: null,
          audioEnabled: true,
          videoEnabled: wantVideo,
          hasRemoteVideo: false,
          speakerOn: audioSt ? audioSt.speakerOn : wantVideo,
          audioRoute: audioSt ? audioSt.activeRoute : wantVideo ? "speaker" : "earpiece",
          availableAudioRoutes: audioSt?.availableRoutes ?? ["earpiece", "speaker"],
          quality: "good",
          durationSec: 0,
          localStreamUrl: stream.toURL?.() ?? null,
          remoteStreamUrl: null,
        });
        void cacheCallHistory(userId, [{ ...call, peerDisplayName: params.peerName }]).catch(() => {});
        router.push("/call");

        const pc = await createPeerConnection(call.id, params.peerUserId, true);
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
          if (router.canGoBack()) router.back();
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
        if (createdCallId && tokenRef.current) {
          void mobileApiRequest(`/api/v1/calls/${createdCallId}/end`, {
            method: "POST",
            token: tokenRef.current,
            deviceId,
            body: { reason: "setup_failed" },
          }).catch(() => {});
        }
        showNotice(
          "error",
          "Call failed",
          err instanceof Error ? err.message : "Could not start call."
        );
      }
    },
    [active, userId, deviceId, router, createPeerConnection, cleanupMedia, sendOffer, showNotice]
  );

  const declineCallById = useCallback(
    async (callId: string) => {
      void dismissCallNotification(callId);
      if (activeCallIdRef.current === callId) {
        cleanupMedia();
        setActive(null);
      }
      if (tokenRef.current) {
        await mobileApiRequest(`/api/v1/calls/${callId}/decline`, {
          method: "POST",
          token: tokenRef.current,
          deviceId,
        }).catch(() => {});
      }
    },
    [deviceId, cleanupMedia]
  );

  const acceptCallRecord = useCallback(
    async (call: CallSessionRecord) => {
      const rtc = getWebRtc();
      if (!rtc || !tokenRef.current) return;
      if (!socketRef.current?.connected) {
        showNotice(
          "reconnecting",
          "Reconnecting",
          "Reconnecting to the call server. Please try again in a moment."
        );
        return;
      }
      const callId = call.id;
      const initiatorUserId = call.initiatorUserId;
      const wantVideo = call.mediaKind === "video";
      void dismissCallNotification(callId);
      void stopNativeRingtone();

      const ok = await requestCallPermissions(wantVideo);
      if (!ok) {
        showNotice(
          "permission",
          "Permission required",
          "Allow microphone and camera permissions to answer this call."
        );
        return;
      }

      try {
        const stream = await rtc.mediaDevices.getUserMedia({
          audio: true,
          video: wantVideo ? { facingMode: "user", width: 640, height: 480, frameRate: 24 } : false,
        });
        localStreamRef.current = stream;
        const audioSt = await startNativeCallAudio(wantVideo);

        const pc = await createPeerConnection(callId, initiatorUserId, false);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        stream.getTracks().forEach((t: any) => pc.addTrack(t, stream));
        activeCallIdRef.current = callId;
        setActive((prev) =>
          prev
            ? {
                ...prev,
                status: "Connecting",
                errorHint: null,
                videoEnabled: wantVideo,
                speakerOn: audioSt ? audioSt.speakerOn : wantVideo,
                audioRoute: audioSt ? audioSt.activeRoute : wantVideo ? "speaker" : "earpiece",
                availableAudioRoutes: audioSt?.availableRoutes ?? ["earpiece", "speaker"],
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
        if (tokenRef.current) {
          void mobileApiRequest(`/api/v1/calls/${callId}/decline`, {
            method: "POST",
            token: tokenRef.current,
            deviceId,
          }).catch(() => {});
        }
        showNotice(
          "error",
          "Could not answer",
          err instanceof Error ? err.message : "Something went wrong while accepting the call."
        );
      }
    },
    [deviceId, createPeerConnection, handleRemoteOffer, cleanupMedia, showNotice]
  );

  const hydrateIncomingCall = useCallback(
    async (callId: string, autoAccept = false) => {
      if (!tokenRef.current || !userId || !callId) return;
      if (activeCallIdRef.current === callId) {
        if (autoAccept && active?.call) {
          await acceptCallRecord(active.call);
        } else {
          router.push("/call");
        }
        return;
      }
      try {
        const { call } = await mobileApiRequest<{ call: CallSessionRecord }>(
          `/api/v1/calls/${callId}`,
          { token: tokenRef.current, deviceId }
        );
        if (call.state !== "RINGING") {
          const niceState =
            call.state === "ACCEPTED" || call.state === "CONNECTED"
              ? "This call was already accepted on another device."
              : call.state === "MISSED"
                ? "This call was missed before you answered."
                : call.state === "DECLINED"
                  ? "This call was already declined."
                  : `This call has already ${call.state.toLowerCase()}.`;
          showNotice("ended", "Call ended", niceState);
          return;
        }
        const peerId =
          call.initiatorUserId === userId ? call.peerUserId : call.initiatorUserId;
        const convMatch = conversationsRef.current.find(
          (c) => c.id === call.conversationId || (peerId && c.peer?.id === peerId)
        );
        let peerName =
          call.peerDisplayName?.trim() ||
          (call.peerUsername?.trim() ? `@${call.peerUsername.trim()}` : "") ||
          convMatch?.peer?.displayName ||
          "";
        if (!peerName && peerId) {
          peerName = (await getCachedPeerDisplayName(userId, peerId)) ?? "Nodus Contact";
        }
        activeCallIdRef.current = call.id;
        setActive({
          call,
          peerName: peerName || "Nodus Contact",
          peerAvatarUrl: convMatch?.peer?.avatarUrl ?? null,
          direction: call.initiatorUserId === userId ? "outgoing" : "incoming",
          status: call.initiatorUserId === userId ? "Ringing" : "Incoming",
          errorHint: null,
          audioEnabled: true,
          videoEnabled: call.mediaKind === "video",
          hasRemoteVideo: false,
          speakerOn: call.mediaKind === "video",
          audioRoute: call.mediaKind === "video" ? "speaker" : "earpiece",
          availableAudioRoutes: ["earpiece", "speaker"],
          quality: "good",
          durationSec: 0,
          localStreamUrl: null,
          remoteStreamUrl: null,
        });
        router.push("/call");
        if (autoAccept && call.initiatorUserId !== userId) {
          await acceptCallRecord(call);
        } else if (call.initiatorUserId !== userId) {
          void startNativeIncomingRingtone();
        }
      } catch {
        // Call no longer available or user offline
      }
    },
    [userId, deviceId, router, active?.call, acceptCallRecord, showNotice]
  );

  const acceptIncoming = useCallback(async () => {
    if (!active) return;
    await acceptCallRecord(active.call);
  }, [active, acceptCallRecord]);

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
    if (!active || !pcRef.current || !rtc) return;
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
      showNotice("permission", "Permission required", "Allow camera permission to enable video.");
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
      showNotice("error", "Camera error", "Could not start the camera. Please try again.");
    }
  }, [active, sendOffer, showNotice]);

  const switchCamera = useCallback(() => {
    const tracks = localStreamRef.current?.getVideoTracks?.() ?? [];
    if (tracks[0]?._switchCamera) {
      tracks[0]._switchCamera();
    }
  }, []);

  const selectAudioRoute = useCallback(async (route: CallAudioRoute) => {
    const st = await setNativeCallAudioRoute(route);
    setActive((prev) =>
      prev
        ? {
            ...prev,
            audioRoute: st?.activeRoute ?? route,
            speakerOn: st ? st.speakerOn : route === "speaker",
            availableAudioRoutes: st?.availableRoutes ?? prev.availableAudioRoutes,
          }
        : prev
    );
  }, []);

  const toggleSpeakerHint = useCallback(() => {
    const current = active?.audioRoute ?? (active?.speakerOn ? "speaker" : "earpiece");
    const routes = active?.availableAudioRoutes ?? ["earpiece", "speaker"];
    const nextIdx = (routes.indexOf(current) + 1) % routes.length;
    const nextRoute = routes[nextIdx] ?? (current === "speaker" ? "earpiece" : "speaker");
    void selectAudioRoute(nextRoute);
  }, [active?.audioRoute, active?.speakerOn, active?.availableAudioRoutes, selectAudioRoute]);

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
      return "Nodus Contact";
    };

    const onInvite = (payload: { call: CallSessionRecord; fromUserId: string }) => {
      if (payload.fromUserId === userId) return;
      if (activeCallIdRef.current) return;
      const convMatch = conversationsRef.current.find(
        (c) => c.id === payload.call.conversationId || c.peer?.id === payload.fromUserId
      );
      const peerName = resolveCallerNameSync(payload.call, payload.fromUserId);
      activeCallIdRef.current = payload.call.id;
      setActive({
        call: payload.call,
        peerName,
        peerAvatarUrl: convMatch?.peer?.avatarUrl ?? null,
        direction: "incoming",
        status: "Incoming",
        errorHint: null,
        audioEnabled: true,
        videoEnabled: payload.call.mediaKind === "video",
        hasRemoteVideo: false,
        speakerOn: payload.call.mediaKind === "video",
        audioRoute: payload.call.mediaKind === "video" ? "speaker" : "earpiece",
        availableAudioRoutes: ["earpiece", "speaker"],
        quality: "good",
        durationSec: 0,
        localStreamUrl: null,
        remoteStreamUrl: null,
      });
      void startNativeIncomingRingtone();
      void claimCallNotificationSlot("call_invite", payload.call.id).then((claimed) => {
        if (!claimed) return;
        void Notifications.scheduleNotificationAsync({
          identifier: `call:${payload.call.id}`,
          content: {
            title: peerName,
            body: payload.call.mediaKind === "video" ? "Incoming video call" : "Incoming voice call",
            categoryIdentifier: "nodus_call_invite",
            data: {
              callId: payload.call.id,
              conversationId: payload.call.conversationId,
              mediaKind: payload.call.mediaKind,
              callerName: peerName,
              type: "call_invite",
            },
            ...(Platform.OS === "android" ? { channelId: "nodus_calls" } : {}),
          },
          trigger: null,
        }).catch(() => {});
      });
      router.push("/call");
      if (!payload.call.peerDisplayName?.trim() && peerName === "Nodus Contact") {
        void getCachedPeerDisplayName(userId, payload.fromUserId).then((cachedName) => {
          if (!cachedName) return;
          setActive((prev) =>
            prev && prev.call.id === payload.call.id ? { ...prev, peerName: cachedName } : prev
          );
        });
      }
    };

    const onAccepted = async (payload: { call: CallSessionRecord; byUserId: string }) => {
      void stopNativeRingtone();
      // Multi-device sync: if answered on ANOTHER device owned by the same callee,
      // dismiss this device's ringing overlay immediately!
      if (payload.byUserId === userId) {
        if (!pcRef.current && activeCallIdRef.current === payload.call.id) {
          cleanupMedia();
          setActive(null);
          if (router.canGoBack()) router.back();
        }
        return;
      }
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
          pendingIceRef.current.push({
            callId: payload.callId,
            candidate: payload.signal.candidate,
          });
        }
        return;
      }
      if (activeCallIdRef.current && payload.callId !== activeCallIdRef.current) {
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
            await flushPendingIce(pc, payload.callId);
          }
        } else if (payload.signal.type === "ice" && payload.signal.candidate) {
          if (pc.remoteDescription) {
            await pc.addIceCandidate(new rtc.RTCIceCandidate(payload.signal.candidate));
          } else {
            pendingIceRef.current.push({
              callId: payload.callId,
              candidate: payload.signal.candidate,
            });
          }
        }
      } catch (err) {
        console.warn("[Nodus Mobile Call] Ignored signaling frame error:", err);
      }
    };

    const onEnded = (payload?: { call?: CallSessionRecord }) => {
      if (payload?.call?.id && activeCallIdRef.current && payload.call.id !== activeCallIdRef.current) {
        return;
      }
      if (payload?.call && userId) {
        void cacheCallHistory(userId, [payload.call]).catch(() => {});
      }
      cleanupMedia();
      setActive(null);
      if (router.canGoBack()) router.back();
    };

    const onTimeout = (payload?: { call?: CallSessionRecord }) => {
      const call = payload?.call;
      if (call) {
        void dismissCallNotification(call.id);
        // Only notify the callee — never show a "Missed call" alert to the person who placed it!
        if (call.initiatorUserId !== userId) {
          const peerId = call.initiatorUserId;
          const missedName = resolveCallerNameSync(call, peerId);
          void claimCallNotificationSlot("call_missed", call.id).then((claimed) => {
            if (!claimed) return;
            void Notifications.scheduleNotificationAsync({
              identifier: `missed:${call.id}`,
              content: {
                title: call.mediaKind === "video" ? "Missed video call" : "Missed voice call",
                body: `From ${missedName}`,
                data: {
                  type: "call_missed",
                  callId: call.id,
                  conversationId: call.conversationId,
                  callerName: missedName,
                },
                ...(Platform.OS === "android" ? { channelId: "nodus_calls" } : {}),
              },
              trigger: null,
            }).catch(() => {});
          });
        }
      }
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
      hydrateIncomingCall,
      acceptIncoming,
      declineIncoming,
      declineCallById,
      endCall,
      toggleMute,
      toggleVideo,
      switchCamera,
      selectAudioRoute,
      toggleSpeakerHint,
    }),
    [
      active,
      webrtcAvailable,
      startCall,
      hydrateIncomingCall,
      acceptIncoming,
      declineIncoming,
      declineCallById,
      endCall,
      toggleMute,
      toggleVideo,
      switchCamera,
      selectAudioRoute,
      toggleSpeakerHint,
    ]
  );

  const noticeAccent =
    notice?.kind === "reconnecting"
      ? "#38bdf8"
      : notice?.kind === "permission"
        ? "#f59e0b"
        : notice?.kind === "error"
          ? "#ef4444"
          : "#94a3b8";

  const noticeIconBg =
    notice?.kind === "reconnecting"
      ? "rgba(56,189,248,0.16)"
      : notice?.kind === "permission"
        ? "rgba(245,158,11,0.16)"
        : notice?.kind === "error"
          ? "rgba(239,68,68,0.16)"
          : "rgba(148,163,184,0.16)";

  return (
    <CallContext.Provider value={value}>
      {children}
      <Modal
        visible={Boolean(notice)}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setNotice(null)}
      >
        <View style={noticeStyles.backdrop}>
          <View style={noticeStyles.card}>
            <View style={[noticeStyles.iconCircle, { backgroundColor: noticeIconBg }]}>
              {notice?.kind === "reconnecting" ? (
                <RefreshCw size={24} color={noticeAccent} />
              ) : notice?.kind === "permission" ? (
                <ShieldAlert size={24} color={noticeAccent} />
              ) : notice?.kind === "error" ? (
                <AlertCircle size={24} color={noticeAccent} />
              ) : (
                <PhoneOff size={24} color={noticeAccent} />
              )}
            </View>
            <Text style={noticeStyles.title}>{notice?.title}</Text>
            <Text style={noticeStyles.message}>{notice?.message}</Text>
            <Pressable
              onPress={() => setNotice(null)}
              style={({ pressed }) => [
                noticeStyles.button,
                pressed && { opacity: 0.85 },
              ]}
            >
              <Text style={noticeStyles.buttonText}>OK</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </CallContext.Provider>
  );
}

const noticeStyles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(3,7,18,0.72)",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 28,
  },
  card: {
    width: "100%",
    maxWidth: 340,
    backgroundColor: "#0f172a",
    borderRadius: 24,
    borderWidth: 1,
    borderColor: "rgba(148,163,184,0.22)",
    paddingHorizontal: 24,
    paddingVertical: 26,
    alignItems: "center",
    gap: 10,
    shadowColor: "#000",
    shadowOpacity: 0.45,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 10 },
    elevation: 16,
  },
  iconCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  title: {
    color: "#f8fafc",
    fontSize: 19,
    fontWeight: "800",
    textAlign: "center",
  },
  message: {
    color: "#94a3b8",
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
    marginBottom: 8,
  },
  button: {
    width: "100%",
    height: 46,
    borderRadius: 14,
    backgroundColor: "#2563eb",
    alignItems: "center",
    justifyContent: "center",
  },
  buttonText: {
    color: "#ffffff",
    fontSize: 15,
    fontWeight: "700",
  },
});

export function useMobileCalls() {
  const ctx = useContext(CallContext);
  if (!ctx) throw new Error("useMobileCalls must be used inside CallProvider.");
  return ctx;
}
