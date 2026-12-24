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
import {
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Monitor,
  MonitorOff,
  Phone,
  PhoneOff,
  Signal,
  Video,
  VideoOff,
} from "lucide-react";
import { toast } from "sonner";
import {
  CALL_SOCKET_EVENTS,
  classifyCallQuality,
  type CallMediaKind,
  type CallQualityLevel,
  type CallSessionRecord,
  type CallSignalPayload,
  type IceConfigurationResponse,
} from "@nodus/shared-types";
import { useAuth } from "@/components/auth/auth-provider";
import { useSocket } from "@/lib/socket/socket-provider";
import { apiRequest } from "@/lib/api-client";

interface ActiveCallState {
  call: CallSessionRecord;
  peerName: string;
  direction: "incoming" | "outgoing";
  statusLabel: string;
  audioEnabled: boolean;
  videoEnabled: boolean;
  screenSharing: boolean;
  minimized: boolean;
  quality: CallQualityLevel;
  durationSec: number;
}

interface CallContextValue {
  activeCall: ActiveCallState | null;
  startCall: (params: {
    conversationId: string;
    peerUserId: string;
    peerName: string;
    mediaKind: CallMediaKind;
  }) => Promise<void>;
  endCall: () => Promise<void>;
}

const CallContext = createContext<CallContextValue | null>(null);

export function CallProvider({ children }: { children: React.ReactNode }) {
  const { session, user } = useAuth();
  const { socket } = useSocket();

  const [active, setActive] = useState<ActiveCallState | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const screenTrackRef = useRef<MediaStreamTrack | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const statsTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const durationTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const cleanupMedia = useCallback(() => {
    if (statsTimerRef.current) clearInterval(statsTimerRef.current);
    if (durationTimerRef.current) clearInterval(durationTimerRef.current);
    statsTimerRef.current = null;
    durationTimerRef.current = null;

    screenTrackRef.current?.stop();
    screenTrackRef.current = null;
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    remoteStreamRef.current = null;
    pcRef.current?.close();
    pcRef.current = null;
  }, []);

  const attachStreams = useCallback(() => {
    if (localVideoRef.current && localStreamRef.current) {
      localVideoRef.current.srcObject = localStreamRef.current;
    }
    if (remoteVideoRef.current && remoteStreamRef.current) {
      remoteVideoRef.current.srcObject = remoteStreamRef.current;
    }
  }, []);

  const startStatsPolling = useCallback((pc: RTCPeerConnection) => {
    if (statsTimerRef.current) clearInterval(statsTimerRef.current);
    statsTimerRef.current = setInterval(async () => {
      try {
        const stats = await pc.getStats();
        let rttMs: number | null = null;
        let lossPct: number | null = null;
        stats.forEach((report) => {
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
        const reconnecting = pc.connectionState === "disconnected";
        const q = classifyCallQuality({ rttMs, packetLossPct: lossPct, reconnecting });
        setActive((prev) => (prev ? { ...prev, quality: q } : prev));
      } catch {
        // ignore transient stats error
      }
    }, 3000);
  }, []);

  const createPeerConnection = useCallback(
    async (callId: string, targetUserId: string): Promise<RTCPeerConnection> => {
      let iceServers: RTCIceServer[] = [];
      if (session) {
        try {
          const ice = await apiRequest<IceConfigurationResponse>("/api/v1/nearby/ice-servers", {
            token: session.access_token,
          });
          iceServers = ice.iceServers as RTCIceServer[];
        } catch {
          // Local host candidates still work on compatible LANs
        }
      }

      const pc = new RTCPeerConnection({ iceServers });
      remoteStreamRef.current = new MediaStream();

      pc.ontrack = (ev) => {
        ev.streams[0]?.getTracks().forEach((t) => {
          remoteStreamRef.current?.addTrack(t);
        });
        attachStreams();
      };

      pc.onicecandidate = (ev) => {
        if (ev.candidate && socket) {
          const payload: CallSignalPayload = {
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
          };
          socket.emit(CALL_SOCKET_EVENTS.SIGNAL, payload);
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "connected") {
          setActive((prev) => (prev ? { ...prev, statusLabel: "Connected" } : prev));
          if (!durationTimerRef.current) {
            durationTimerRef.current = setInterval(() => {
              setActive((prev) => (prev ? { ...prev, durationSec: prev.durationSec + 1 } : prev));
            }, 1000);
          }
          startStatsPolling(pc);
          if (session) {
            void apiRequest(`/api/v1/calls/${callId}/connected`, {
              method: "POST",
              token: session.access_token,
            }).catch(() => {});
          }
        } else if (pc.connectionState === "disconnected") {
          setActive((prev) =>
            prev ? { ...prev, statusLabel: "Reconnecting...", quality: "reconnecting" } : prev
          );
        } else if (pc.connectionState === "failed") {
          toast.error("Call media connection failed (TURN relay may be needed on this network).");
        }
      };

      pcRef.current = pc;
      return pc;
    },
    [session, socket, attachStreams, startStatsPolling]
  );

  const captureMedia = useCallback(async (video: boolean): Promise<MediaStream> => {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Camera/microphone access requires HTTPS or localhost.");
    }
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: video ? { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } } : false,
    });
  }, []);

  const startCall = useCallback(
    async (params: {
      conversationId: string;
      peerUserId: string;
      peerName: string;
      mediaKind: CallMediaKind;
    }) => {
      if (!session || !user) {
        toast.error("Sign in to place a call.");
        return;
      }
      if (active) {
        toast.error("Finish the active call first.");
        return;
      }
      try {
        const stream = await captureMedia(params.mediaKind === "video");
        localStreamRef.current = stream;

        const { call } = await apiRequest<{ call: CallSessionRecord }>("/api/v1/calls", {
          method: "POST",
          token: session.access_token,
          body: {
            conversationId: params.conversationId,
            recipientUserId: params.peerUserId,
            mediaKind: params.mediaKind,
            callType: "direct",
            route: "internet_webrtc",
          },
        });

        setActive({
          call,
          peerName: params.peerName,
          direction: "outgoing",
          statusLabel: "Ringing...",
          audioEnabled: true,
          videoEnabled: params.mediaKind === "video",
          screenSharing: false,
          minimized: false,
          quality: "good",
          durationSec: 0,
        });

        const pc = await createPeerConnection(call.id, params.peerUserId);
        stream.getTracks().forEach((t) => pc.addTrack(t, stream));
        attachStreams();
      } catch (err) {
        cleanupMedia();
        toast.error(err instanceof Error ? err.message : "Could not start call.");
      }
    },
    [session, user, active, captureMedia, createPeerConnection, attachStreams, cleanupMedia]
  );

  const acceptIncoming = useCallback(async () => {
    if (!active || !session || !socket) return;
    try {
      const wantVideo = active.call.mediaKind === "video";
      const stream = await captureMedia(wantVideo);
      localStreamRef.current = stream;

      await apiRequest(`/api/v1/calls/${active.call.id}/accept`, {
        method: "POST",
        token: session.access_token,
      });

      const pc = await createPeerConnection(active.call.id, active.call.initiatorUserId);
      stream.getTracks().forEach((t) => pc.addTrack(t, stream));
      setActive((prev) => (prev ? { ...prev, statusLabel: "Connecting...", videoEnabled: wantVideo } : prev));
      attachStreams();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Microphone/camera permission denied.");
    }
  }, [active, session, socket, captureMedia, createPeerConnection, attachStreams]);

  const declineIncoming = useCallback(async () => {
    if (!active || !session) return;
    try {
      await apiRequest(`/api/v1/calls/${active.call.id}/decline`, {
        method: "POST",
        token: session.access_token,
      });
    } catch {
      // ignore
    } finally {
      cleanupMedia();
      setActive(null);
    }
  }, [active, session, cleanupMedia]);

  const endCall = useCallback(async () => {
    const callId = active?.call.id;
    cleanupMedia();
    setActive(null);
    if (callId && session) {
      await apiRequest(`/api/v1/calls/${callId}/end`, {
        method: "POST",
        token: session.access_token,
        body: { reason: "user_hung_up" },
      }).catch(() => {});
    }
  }, [active, session, cleanupMedia]);

  const toggleAudio = () => {
    const tracks = localStreamRef.current?.getAudioTracks() ?? [];
    const next = !(active?.audioEnabled ?? true);
    tracks.forEach((t) => (t.enabled = next));
    setActive((prev) => (prev ? { ...prev, audioEnabled: next } : prev));
  };

  const toggleVideo = async () => {
    if (!active || !pcRef.current || !socket) return;
    const peerId =
      active.direction === "outgoing" ? active.call.peerUserId : active.call.initiatorUserId;
    if (!peerId) return;

    const existing = localStreamRef.current?.getVideoTracks() ?? [];
    if (existing.length > 0) {
      const next = !active.videoEnabled;
      existing.forEach((t) => (t.enabled = next));
      setActive((prev) => (prev ? { ...prev, videoEnabled: next } : prev));
      return;
    }

    // Upgrade voice call → video call seamlessly without dropping audio!
    try {
      const camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" } });
      const vTrack = camStream.getVideoTracks()[0];
      if (!vTrack) return;
      localStreamRef.current?.addTrack(vTrack);
      pcRef.current.addTrack(vTrack, localStreamRef.current ?? camStream);
      const offer = await pcRef.current.createOffer();
      await pcRef.current.setLocalDescription(offer);
      socket.emit(CALL_SOCKET_EVENTS.SIGNAL, {
        callId: active.call.id,
        targetUserId: peerId,
        signal: { type: "offer", sdp: offer.sdp },
      } satisfies CallSignalPayload);
      setActive((prev) => (prev ? { ...prev, videoEnabled: true } : prev));
      attachStreams();
    } catch {
      toast.error("Camera permission is required to enable video.");
    }
  };

  const toggleScreenShare = async () => {
    if (!active || !pcRef.current || !socket) return;
    const peerId =
      active.direction === "outgoing" ? active.call.peerUserId : active.call.initiatorUserId;
    if (!peerId) return;

    if (active.screenSharing) {
      screenTrackRef.current?.stop();
      screenTrackRef.current = null;
      const camTrack = localStreamRef.current?.getVideoTracks()[0] ?? null;
      const sender = pcRef.current.getSenders().find((s) => s.track?.kind === "video");
      if (sender && camTrack) await sender.replaceTrack(camTrack);
      setActive((prev) => (prev ? { ...prev, screenSharing: false } : prev));
      return;
    }

    try {
      const display = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const sTrack = display.getVideoTracks()[0];
      if (!sTrack) return;
      screenTrackRef.current = sTrack;
      const sender = pcRef.current.getSenders().find((s) => s.track?.kind === "video");
      if (sender) {
        await sender.replaceTrack(sTrack);
      } else {
        pcRef.current.addTrack(sTrack, display);
        const offer = await pcRef.current.createOffer();
        await pcRef.current.setLocalDescription(offer);
        socket.emit(CALL_SOCKET_EVENTS.SIGNAL, {
          callId: active.call.id,
          targetUserId: peerId,
          signal: { type: "offer", sdp: offer.sdp },
        } satisfies CallSignalPayload);
      }
      sTrack.onended = () => {
        setActive((prev) => (prev ? { ...prev, screenSharing: false } : prev));
      };
      setActive((prev) => (prev ? { ...prev, screenSharing: true } : prev));
    } catch {
      toast.error("Screen sharing cancelled or unsupported.");
    }
  };

  // Real-time signaling listeners
  useEffect(() => {
    if (!socket || !user) return;

    const onInvite = (payload: { call: CallSessionRecord; fromUserId: string }) => {
      if (payload.fromUserId === user.id) return;
      setActive((prev) => {
        if (prev) return prev;
        return {
          call: payload.call,
          peerName: payload.call.peerDisplayName ?? "Nodus contact",
          direction: "incoming",
          statusLabel: "Incoming call...",
          audioEnabled: true,
          videoEnabled: payload.call.mediaKind === "video",
          screenSharing: false,
          minimized: false,
          quality: "good",
          durationSec: 0,
        };
      });
    };

    const onAccepted = async (payload: { call: CallSessionRecord; byUserId: string }) => {
      const pc = pcRef.current;
      if (!pc || payload.byUserId === user.id) return;
      setActive((prev) => (prev ? { ...prev, statusLabel: "Connecting..." } : prev));
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit(CALL_SOCKET_EVENTS.SIGNAL, {
        callId: payload.call.id,
        targetUserId: payload.byUserId,
        signal: { type: "offer", sdp: offer.sdp },
      } satisfies CallSignalPayload);
    };

    const onSignal = async (payload: {
      callId: string;
      fromUserId: string;
      signal: CallSignalPayload["signal"];
    }) => {
      const pc = pcRef.current;
      if (!pc) return;
      try {
        if (payload.signal.type === "offer" && payload.signal.sdp) {
          await pc.setRemoteDescription({ type: "offer", sdp: payload.signal.sdp });
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          socket.emit(CALL_SOCKET_EVENTS.SIGNAL, {
            callId: payload.callId,
            targetUserId: payload.fromUserId,
            signal: { type: "answer", sdp: answer.sdp },
          } satisfies CallSignalPayload);
        } else if (payload.signal.type === "answer" && payload.signal.sdp) {
          await pc.setRemoteDescription({ type: "answer", sdp: payload.signal.sdp });
        } else if (payload.signal.type === "ice" && payload.signal.candidate) {
          await pc.addIceCandidate(payload.signal.candidate);
        }
      } catch {
        // Ignore stale signaling frame
      }
    };

    const onEnded = () => {
      cleanupMedia();
      setActive(null);
    };

    socket.on(CALL_SOCKET_EVENTS.INVITE, onInvite);
    socket.on(CALL_SOCKET_EVENTS.ACCEPTED, onAccepted);
    socket.on(CALL_SOCKET_EVENTS.SIGNAL, onSignal);
    socket.on(CALL_SOCKET_EVENTS.REJECTED, onEnded);
    socket.on(CALL_SOCKET_EVENTS.ENDED, onEnded);

    return () => {
      socket.off(CALL_SOCKET_EVENTS.INVITE, onInvite);
      socket.off(CALL_SOCKET_EVENTS.ACCEPTED, onAccepted);
      socket.off(CALL_SOCKET_EVENTS.SIGNAL, onSignal);
      socket.off(CALL_SOCKET_EVENTS.REJECTED, onEnded);
      socket.off(CALL_SOCKET_EVENTS.ENDED, onEnded);
    };
  }, [socket, user, cleanupMedia]);

  const fmtDuration = (s: number) =>
    `${Math.floor(s / 60).toString().padStart(2, "0")}:${(s % 60).toString().padStart(2, "0")}`;

  const value = useMemo(() => ({ activeCall: active, startCall, endCall }), [active, startCall, endCall]);

  return (
    <CallContext.Provider value={value}>
      {children}

      {active && (
        <div
          className={`fixed z-[90] transition-all ${
            active.minimized
              ? "bottom-20 right-4 w-72"
              : "bottom-4 right-4 left-4 sm:left-auto sm:w-96"
          }`}
        >
          <div
            className="glass-panel-strong rounded-2xl border p-4 shadow-2xl space-y-3"
            style={{ borderColor: "var(--glass-border-strong)" }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-sm font-bold">{active.peerName}</p>
                <p className="flex items-center gap-1.5 text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  <Signal className="h-3 w-3" />
                  {active.statusLabel}
                  {active.durationSec > 0 && ` · ${fmtDuration(active.durationSec)}`}
                  {active.statusLabel === "Connected" && ` · ${active.quality}`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActive((p) => (p ? { ...p, minimized: !p.minimized } : p))}
                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg hover:bg-[var(--glass-surface-hover)]"
                aria-label={active.minimized ? "Expand call" : "Minimize call"}
              >
                {active.minimized ? <Maximize2 className="h-4 w-4" /> : <Minimize2 className="h-4 w-4" />}
              </button>
            </div>

            {!active.minimized && (
              <div className="relative overflow-hidden rounded-xl bg-black/50 aspect-video flex items-center justify-center">
                <video ref={remoteVideoRef} autoPlay playsInline className="h-full w-full object-cover" />
                <video
                  ref={localVideoRef}
                  autoPlay
                  playsInline
                  muted
                  className="absolute bottom-2 right-2 h-20 w-28 rounded-lg border border-white/25 object-cover"
                />
              </div>
            )}

            {active.direction === "incoming" && active.statusLabel === "Incoming call..." ? (
              <div className="flex items-center justify-center gap-4">
                <button
                  type="button"
                  onClick={() => void declineIncoming()}
                  className="flex h-11 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-red-500 text-xs font-semibold text-white"
                >
                  <PhoneOff className="h-4 w-4" /> Decline
                </button>
                <button
                  type="button"
                  onClick={() => void acceptIncoming()}
                  className="flex h-11 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-emerald-500 text-xs font-semibold text-white"
                >
                  <Phone className="h-4 w-4" /> Accept
                </button>
              </div>
            ) : (
              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={toggleAudio}
                  className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl border"
                  style={{ borderColor: "var(--glass-border)", background: active.audioEnabled ? "var(--input-bg)" : "var(--color-danger)" }}
                  aria-label="Toggle microphone"
                >
                  {active.audioEnabled ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4 text-white" />}
                </button>
                <button
                  type="button"
                  onClick={() => void toggleVideo()}
                  className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl border"
                  style={{ borderColor: "var(--glass-border)", background: active.videoEnabled ? "var(--accent-500)" : "var(--input-bg)" }}
                  aria-label="Toggle camera"
                >
                  {active.videoEnabled ? <Video className="h-4 w-4 text-white" /> : <VideoOff className="h-4 w-4" />}
                </button>
                <button
                  type="button"
                  onClick={() => void toggleScreenShare()}
                  className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl border"
                  style={{ borderColor: "var(--glass-border)", background: active.screenSharing ? "var(--accent-500)" : "var(--input-bg)" }}
                  aria-label="Share screen"
                >
                  {active.screenSharing ? <MonitorOff className="h-4 w-4 text-white" /> : <Monitor className="h-4 w-4" />}
                </button>
                <button
                  type="button"
                  onClick={() => void endCall()}
                  className="flex h-10 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-red-500 text-xs font-semibold text-white"
                  aria-label="End call"
                >
                  <PhoneOff className="h-4 w-4" /> End
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </CallContext.Provider>
  );
}

export function useCalls() {
  const ctx = useContext(CallContext);
  if (!ctx) throw new Error("useCalls must be used inside CallProvider.");
  return ctx;
}
