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
  Expand,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Monitor,
  MonitorOff,
  Phone,
  PhoneOff,
  PictureInPicture2,
  RefreshCw,
  Shrink,
  Signal,
  Video,
  VideoOff,
  Volume2,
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
import { cacheCallHistory, getOfflineDb } from "@/lib/offline/db";

type CallViewMode = "minimized" | "compact" | "expanded";

interface ActiveCallState {
  call: CallSessionRecord;
  peerName: string;
  direction: "incoming" | "outgoing";
  statusLabel: string;
  audioEnabled: boolean;
  videoEnabled: boolean;
  screenSharing: boolean;
  viewMode: CallViewMode;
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
  const [hasRemoteVideo, setHasRemoteVideo] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [facingMode, setFacingMode] = useState<"user" | "environment">("user");
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([]);
  const [selectedSinkId, setSelectedSinkId] = useState<string>("");
  const socketRef = useRef(socket);
  socketRef.current = socket;
  const sessionTokenRef = useRef<string | null>(session?.access_token ?? null);
  sessionTokenRef.current = session?.access_token ?? null;
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const screenTrackRef = useRef<MediaStreamTrack | null>(null);
  const screenPreviewStreamRef = useRef<MediaStream | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const pendingIceRef = useRef<Array<{ callId: string; candidate: RTCIceCandidateInit }>>([]);
  const pendingOfferRef = useRef<{ callId: string; fromUserId: string; sdp: string } | null>(null);
  const pendingAcceptedRef = useRef<{ callId: string; byUserId: string } | null>(null);
  const activeCallIdRef = useRef<string | null>(null);
  const iceRestartedRef = useRef<boolean>(false);
  const hasTurnRef = useRef<boolean>(false);
  const connectedOnceRef = useRef<boolean>(false);
  const statsTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const durationTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const ringTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    activeCallIdRef.current = active?.call.id ?? null;
  }, [active?.call.id]);

  const cleanupMedia = useCallback(() => {
    if (statsTimerRef.current) clearInterval(statsTimerRef.current);
    if (durationTimerRef.current) clearInterval(durationTimerRef.current);
    if (ringTimeoutRef.current) clearTimeout(ringTimeoutRef.current);
    statsTimerRef.current = null;
    durationTimerRef.current = null;
    ringTimeoutRef.current = null;

    pendingIceRef.current = [];
    pendingOfferRef.current = null;
    pendingAcceptedRef.current = null;
    activeCallIdRef.current = null;
    iceRestartedRef.current = false;
    hasTurnRef.current = false;
    connectedOnceRef.current = false;
    setAudioBlocked(false);

    screenTrackRef.current?.stop();
    screenTrackRef.current = null;
    screenPreviewStreamRef.current = null;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }
    setIsFullscreen(false);
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    remoteStreamRef.current = null;
    if (remoteAudioRef.current) remoteAudioRef.current.srcObject = null;
    if (localVideoRef.current) localVideoRef.current.srcObject = null;
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
    pcRef.current?.close();
    pcRef.current = null;
    setHasRemoteVideo(false);
  }, []);

  const attachStreams = useCallback(() => {
    if (remoteAudioRef.current && remoteStreamRef.current) {
      if (remoteAudioRef.current.srcObject !== remoteStreamRef.current) {
        remoteAudioRef.current.srcObject = remoteStreamRef.current;
      }
      remoteAudioRef.current.muted = false;
      remoteAudioRef.current
        .play()
        .then(() => setAudioBlocked(false))
        .catch((err: unknown) => {
          if (err && typeof err === "object" && "name" in err && err.name === "NotAllowedError") {
            setAudioBlocked(true);
          }
        });
    }
    const localPreview = screenPreviewStreamRef.current ?? localStreamRef.current;
    if (localVideoRef.current && localPreview) {
      if (localVideoRef.current.srcObject !== localPreview) {
        localVideoRef.current.srcObject = localPreview;
      }
      void localVideoRef.current.play().catch(() => {});
    }
    if (remoteVideoRef.current && remoteStreamRef.current) {
      if (remoteVideoRef.current.srcObject !== remoteStreamRef.current) {
        remoteVideoRef.current.srcObject = remoteStreamRef.current;
      }
      void remoteVideoRef.current.play().catch(() => {});
    }
  }, []);

  const emitSignal = useCallback((payload: CallSignalPayload) => {
    const activeSocket = socketRef.current;
    if (!activeSocket || !activeSocket.connected) return;
    activeSocket.emit(
      CALL_SOCKET_EVENTS.SIGNAL,
      payload,
      (ack?: { ok?: boolean; error?: string }) => {
        if (ack && ack.ok === false && ack.error) {
          console.warn("[Nodus Call] Signal rejected:", ack.error, payload.signal.type);
        }
      }
    );
  }, []);

  const flushPendingIce = useCallback(async (pc: RTCPeerConnection, callId: string) => {
    if (!pc.remoteDescription || pendingIceRef.current.length === 0) return;
    const queued = pendingIceRef.current.filter((item) => item.callId === callId);
    pendingIceRef.current = pendingIceRef.current.filter((item) => item.callId !== callId);
    for (const item of queued) {
      try {
        await pc.addIceCandidate(item.candidate);
      } catch {
        // Ignore stale candidate
      }
    }
  }, []);

  const sendOffer = useCallback(
    async (
      pc: RTCPeerConnection,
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
    async (pc: RTCPeerConnection, callId: string, fromUserId: string, sdp: string) => {
      // Polite-peer glare resolution when both peers send offers simultaneously
      if (pc.signalingState === "have-local-offer") {
        const isPolite = Boolean(user?.id && user.id < fromUserId);
        if (!isPolite) {
          return;
        }
        await pc.setLocalDescription({ type: "rollback" }).catch(() => {});
      }
      await pc.setRemoteDescription({ type: "offer", sdp });
      await flushPendingIce(pc, callId);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      emitSignal({
        callId,
        targetUserId: fromUserId,
        signal: { type: "answer", sdp: answer.sdp },
      });
    },
    [user?.id, emitSignal, flushPendingIce]
  );

  // Re-attach media elements whenever switching between minimized/compact/expanded views
  useEffect(() => {
    if (active) attachStreams();
  }, [active?.viewMode, active?.videoEnabled, active?.screenSharing, hasRemoteVideo, attachStreams, active]);

  // Keep native fullscreen indicator in sync and allow Escape to shrink expanded call view
  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && !document.fullscreenElement) {
        setActive((prev) => (prev && prev.viewMode === "expanded" ? { ...prev, viewMode: "compact" } : prev));
      }
    };
    document.addEventListener("fullscreenchange", onFsChange);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("fullscreenchange", onFsChange);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (stageRef.current?.requestFullscreen) {
        setActive((prev) => (prev ? { ...prev, viewMode: "expanded" } : prev));
        await stageRef.current.requestFullscreen();
      }
    } catch {
      // Fallback: expanded theater mode still works
    }
  }, []);

  const togglePictureInPicture = useCallback(async () => {
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (remoteVideoRef.current && document.pictureInPictureEnabled) {
        await remoteVideoRef.current.requestPictureInPicture();
      } else {
        toast.info("Picture-in-Picture is not supported in this browser.");
      }
    } catch {
      toast.info("Could not enter Picture-in-Picture.");
    }
  }, []);

  const refreshAudioOutputs = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setAudioOutputs(devices.filter((d) => d.kind === "audiooutput"));
    } catch {
      // Ignore permission/browser restriction
    }
  }, []);

  const handleSelectAudioOutput = useCallback(async (sinkId: string) => {
    const audioEl = remoteAudioRef.current as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (!audioEl?.setSinkId) {
      toast.info("Speaker selection is not supported in this browser.");
      return;
    }
    try {
      await audioEl.setSinkId(sinkId);
      setSelectedSinkId(sinkId);
    } catch {
      toast.error("Could not switch audio output device.");
    }
  }, []);

  const flipCamera = useCallback(async () => {
    if (!pcRef.current || !localStreamRef.current) return;
    const nextFacing = facingMode === "user" ? "environment" : "user";
    try {
      const camStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: nextFacing } },
      });
      const newTrack = camStream.getVideoTracks()[0];
      if (!newTrack) return;
      const oldTrack = localStreamRef.current.getVideoTracks()[0];
      const sender = pcRef.current.getSenders().find((s) => s.track?.kind === "video");
      if (sender) await sender.replaceTrack(newTrack);
      if (oldTrack) {
        localStreamRef.current.removeTrack(oldTrack);
        oldTrack.stop();
      }
      localStreamRef.current.addTrack(newTrack);
      setFacingMode(nextFacing);
      attachStreams();
    } catch {
      toast.info("Only one camera is available on this device.");
    }
  }, [facingMode, attachStreams]);

  useEffect(() => {
    if (active) void refreshAudioOutputs();
  }, [active, refreshAudioOutputs]);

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

  const sanitizeIceServers = (raw: RTCIceServer[]): RTCIceServer[] => {
    const schemeRe = /^(stuns?|turns?):/i;
    const valid: RTCIceServer[] = [];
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
    async (
      callId: string,
      targetUserId: string,
      isInitiator: boolean
    ): Promise<RTCPeerConnection> => {
      let iceServers: RTCIceServer[] = sanitizeIceServers([]);
      let hasTurn = false;
      const activeToken = sessionTokenRef.current;
      if (activeToken) {
        try {
          const ice = await apiRequest<IceConfigurationResponse>("/api/v1/nearby/ice-servers", {
            token: activeToken,
          });
          iceServers = sanitizeIceServers(ice.iceServers as RTCIceServer[]);
          hasTurn = Boolean(ice.hasTurn);
        } catch {
          // Fall back to public STUN servers above
        }
      }
      hasTurnRef.current = hasTurn;

      const pc = new RTCPeerConnection({ iceServers });
      remoteStreamRef.current = new MediaStream();

      const markConnected = () => {
        if (ringTimeoutRef.current) {
          clearTimeout(ringTimeoutRef.current);
          ringTimeoutRef.current = null;
        }
        iceRestartedRef.current = false;
        setActive((prev) => (prev ? { ...prev, statusLabel: "Connected" } : prev));
        attachStreams();
        if (!durationTimerRef.current) {
          durationTimerRef.current = setInterval(() => {
            setActive((prev) => (prev ? { ...prev, durationSec: prev.durationSec + 1 } : prev));
          }, 1000);
        }
        startStatsPolling(pc);
        if (!connectedOnceRef.current) {
          connectedOnceRef.current = true;
          const tok = sessionTokenRef.current;
          if (tok) {
            void apiRequest(`/api/v1/calls/${callId}/connected`, {
              method: "POST",
              token: tok,
            }).catch(() => {});
          }
        }
      };

      const handleConnectionFailure = () => {
        if (isInitiator && !iceRestartedRef.current && pc.signalingState === "stable") {
          iceRestartedRef.current = true;
          setActive((prev) =>
            prev ? { ...prev, statusLabel: "Reconnecting...", quality: "reconnecting" } : prev
          );
          void sendOffer(pc, callId, targetUserId, { iceRestart: true }).catch(() => {
            setActive((prev) => (prev ? { ...prev, statusLabel: "Connection failed" } : prev));
          });
          return;
        }
        setActive((prev) => (prev ? { ...prev, statusLabel: "Connection failed" } : prev));
        toast.error(
          hasTurnRef.current
            ? "Call media connection failed. Check your network and try again."
            : "Call media connection failed (TURN relay is not configured on the server — required for Wi-Fi ↔ mobile data or strict NATs)."
        );
      };

      pc.ontrack = (ev) => {
        const remote = remoteStreamRef.current ?? new MediaStream();
        remoteStreamRef.current = remote;
        const incomingTracks =
          ev.streams[0]?.getTracks().length ? ev.streams[0].getTracks() : [ev.track];
        for (const t of incomingTracks) {
          if (!remote.getTracks().some((existing) => existing.id === t.id)) {
            remote.addTrack(t);
          }
          if (t.kind === "video") {
            setHasRemoteVideo(true);
            t.addEventListener("ended", () => {
              setHasRemoteVideo(remote.getVideoTracks().some((vt) => vt.readyState === "live"));
            });
          }
        }
        attachStreams();
      };

      pc.onicecandidate = (ev) => {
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

      pc.oniceconnectionstatechange = () => {
        const iceState = pc.iceConnectionState;
        if (iceState === "connected" || iceState === "completed") {
          markConnected();
        } else if (iceState === "disconnected") {
          setActive((prev) =>
            prev ? { ...prev, statusLabel: "Reconnecting...", quality: "reconnecting" } : prev
          );
        } else if (iceState === "failed") {
          handleConnectionFailure();
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "connected") {
          markConnected();
        } else if (pc.connectionState === "disconnected") {
          setActive((prev) =>
            prev ? { ...prev, statusLabel: "Reconnecting...", quality: "reconnecting" } : prev
          );
        } else if (pc.connectionState === "failed") {
          handleConnectionFailure();
        }
      };

      pcRef.current = pc;
      return pc;
    },
    [attachStreams, emitSignal, sendOffer, startStatsPolling]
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
      let createdCallId: string | null = null;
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
        createdCallId = call.id;

        setActive({
          call,
          peerName: params.peerName,
          direction: "outgoing",
          statusLabel: "Ringing...",
          audioEnabled: true,
          videoEnabled: params.mediaKind === "video",
          screenSharing: false,
          viewMode: params.mediaKind === "video" ? "expanded" : "compact",
          quality: "good",
          durationSec: 0,
        });

        const db = getOfflineDb();
        if (db) {
          void cacheCallHistory(db, user.id, [
            { ...call, peerDisplayName: params.peerName },
          ]).catch(() => {});
        }

        // Auto-timeout unanswered outgoing calls after 45 seconds
        ringTimeoutRef.current = setTimeout(() => {
          ringTimeoutRef.current = null;
          if (activeCallIdRef.current !== call.id) return;
          cleanupMedia();
          setActive(null);
          toast.info("No answer — call marked as missed.");
          void apiRequest(`/api/v1/calls/${call.id}/missed`, {
            method: "POST",
            token: session.access_token,
            body: { reason: "ring_timeout" },
          }).catch(() => {});
        }, 45_000);

        const pc = await createPeerConnection(call.id, params.peerUserId, true);
        stream.getTracks().forEach((t) => pc.addTrack(t, stream));
        activeCallIdRef.current = call.id;
        attachStreams();

        // If the recipient accepted while ICE servers were still loading, send offer now!
        if (pendingAcceptedRef.current && pendingAcceptedRef.current.callId === call.id) {
          const accepted = pendingAcceptedRef.current;
          pendingAcceptedRef.current = null;
          setActive((prev) => (prev ? { ...prev, statusLabel: "Connecting..." } : prev));
          await sendOffer(pc, accepted.callId, accepted.byUserId);
        }
      } catch (err) {
        cleanupMedia();
        setActive(null);
        if (createdCallId) {
          void apiRequest(`/api/v1/calls/${createdCallId}/end`, {
            method: "POST",
            token: session.access_token,
            body: { reason: "setup_failed" },
          }).catch(() => {});
        }
        toast.error(err instanceof Error ? err.message : "Could not start call.");
      }
    },
    [session, user, active, captureMedia, createPeerConnection, attachStreams, cleanupMedia, sendOffer]
  );

  const acceptIncoming = useCallback(async () => {
    if (!active || !session) return;
    if (!socketRef.current?.connected) {
      toast.error("Reconnecting to call server. Please try again in a moment.");
      return;
    }
    const callId = active.call.id;
    const initiatorUserId = active.call.initiatorUserId;
    try {
      const wantVideo = active.call.mediaKind === "video";
      const stream = await captureMedia(wantVideo);
      localStreamRef.current = stream;

      // CRITICAL: Create PeerConnection & attach local tracks BEFORE calling /accept,
      // because /accept immediately triggers call:accepted -> caller's SDP offer.
      const pc = await createPeerConnection(callId, initiatorUserId, false);
      stream.getTracks().forEach((t) => pc.addTrack(t, stream));
      activeCallIdRef.current = callId;
      setActive((prev) =>
        prev
          ? {
              ...prev,
              statusLabel: "Connecting...",
              videoEnabled: wantVideo,
              viewMode: wantVideo ? "expanded" : prev.viewMode,
            }
          : prev
      );
      attachStreams();

      await apiRequest(`/api/v1/calls/${callId}/accept`, {
        method: "POST",
        token: session.access_token,
      });

      // If an offer arrived during the transition, process it immediately
      if (pendingOfferRef.current && pendingOfferRef.current.callId === callId) {
        const offer = pendingOfferRef.current;
        pendingOfferRef.current = null;
        await handleRemoteOffer(pc, offer.callId, offer.fromUserId, offer.sdp);
      }
    } catch (err) {
      cleanupMedia();
      setActive(null);
      void apiRequest(`/api/v1/calls/${callId}/decline`, {
        method: "POST",
        token: session.access_token,
      }).catch(() => {});
      toast.error(err instanceof Error ? err.message : "Microphone/camera permission denied.");
    }
  }, [
    active,
    session,
    captureMedia,
    createPeerConnection,
    attachStreams,
    cleanupMedia,
    handleRemoteOffer,
  ]);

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
    if (!active || !pcRef.current) return;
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
      await sendOffer(pcRef.current, active.call.id, peerId);
      setActive((prev) => (prev ? { ...prev, videoEnabled: true } : prev));
      attachStreams();
    } catch {
      toast.error("Camera permission is required to enable video.");
    }
  };

  const toggleScreenShare = async () => {
    if (!active || !pcRef.current) return;
    const peerId =
      active.direction === "outgoing" ? active.call.peerUserId : active.call.initiatorUserId;
    if (!peerId) return;

    if (active.screenSharing) {
      screenTrackRef.current?.stop();
      screenTrackRef.current = null;
      screenPreviewStreamRef.current = null;
      const camTrack = localStreamRef.current?.getVideoTracks()[0] ?? null;
      const sender = pcRef.current.getSenders().find((s) => s.track?.kind === "video");
      if (sender) await sender.replaceTrack(camTrack);
      setActive((prev) => (prev ? { ...prev, screenSharing: false } : prev));
      attachStreams();
      return;
    }

    try {
      const display = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const sTrack = display.getVideoTracks()[0];
      if (!sTrack) return;
      screenTrackRef.current = sTrack;
      screenPreviewStreamRef.current = new MediaStream([sTrack]);
      const sender = pcRef.current.getSenders().find((s) => s.track?.kind === "video");
      if (sender) {
        await sender.replaceTrack(sTrack);
      } else {
        pcRef.current.addTrack(sTrack, display);
        await sendOffer(pcRef.current, active.call.id, peerId);
      }
      sTrack.onended = () => {
        screenTrackRef.current = null;
        screenPreviewStreamRef.current = null;
        const camTrack = localStreamRef.current?.getVideoTracks()[0] ?? null;
        const activeSender = pcRef.current?.getSenders().find((s) => s.track?.kind === "video");
        if (activeSender) void activeSender.replaceTrack(camTrack);
        setActive((prev) => (prev ? { ...prev, screenSharing: false } : prev));
        attachStreams();
      };
      setActive((prev) => (prev ? { ...prev, screenSharing: true, viewMode: "expanded" } : prev));
      attachStreams();
    } catch {
      toast.error("Screen sharing cancelled or unsupported.");
    }
  };

  // Real-time signaling listeners
  useEffect(() => {
    if (!socket || !user) return;

    const resolveCallerName = async (
      call: CallSessionRecord,
      fromUserId: string
    ): Promise<string> => {
      if (call.peerDisplayName?.trim()) return call.peerDisplayName.trim();
      if (call.peerUsername?.trim()) return `@${call.peerUsername.trim()}`;
      try {
        const db = getOfflineDb();
        if (db) {
          const conv = await db.conversations.get([user.id, call.conversationId]);
          if (conv?.peer?.id === fromUserId && conv.peer.displayName) {
            return conv.peer.displayName;
          }
          const profile = await db.profiles.get([user.id, fromUserId]);
          if (profile?.displayName) return profile.displayName;
          if (profile?.username) return `@${profile.username}`;
          const allConvs = await db.conversations.where("ownerUserId").equals(user.id).toArray();
          const match = allConvs.find((c) => c.peer?.id === fromUserId);
          if (match?.peer?.displayName) return match.peer.displayName;
        }
      } catch {
        // Ignore IndexedDB read errors during signaling
      }
      return "Incoming call";
    };

    const onInvite = (payload: { call: CallSessionRecord; fromUserId: string }) => {
      if (payload.fromUserId === user.id) return;
      const initialName =
        payload.call.peerDisplayName?.trim() ||
        (payload.call.peerUsername?.trim() ? `@${payload.call.peerUsername.trim()}` : "Incoming call");
      setActive((prev) => {
        if (prev) return prev;
        return {
          call: payload.call,
          peerName: initialName,
          direction: "incoming",
          statusLabel: "Incoming call...",
          audioEnabled: true,
          videoEnabled: payload.call.mediaKind === "video",
          screenSharing: false,
          viewMode: "compact",
          quality: "good",
          durationSec: 0,
        };
      });
      if (!payload.call.peerDisplayName?.trim()) {
        void resolveCallerName(payload.call, payload.fromUserId).then((resolved) => {
          setActive((prev) =>
            prev && prev.call.id === payload.call.id ? { ...prev, peerName: resolved } : prev
          );
        });
      }
    };

    const onAccepted = async (payload: { call: CallSessionRecord; byUserId: string }) => {
      if (payload.byUserId === user.id) return;
      if (ringTimeoutRef.current) {
        clearTimeout(ringTimeoutRef.current);
        ringTimeoutRef.current = null;
      }
      const pc = pcRef.current;
      if (!pc) {
        // Buffer accepted event until caller finishes creating PeerConnection
        pendingAcceptedRef.current = { callId: payload.call.id, byUserId: payload.byUserId };
        return;
      }
      setActive((prev) => (prev ? { ...prev, statusLabel: "Connecting..." } : prev));
      try {
        await sendOffer(pc, payload.call.id, payload.byUserId);
      } catch {
        toast.error("Failed to negotiate call audio.");
      }
    };

    const onSignal = async (payload: {
      callId: string;
      fromUserId: string;
      signal: CallSignalPayload["signal"];
    }) => {
      const pc = pcRef.current;
      if (!pc) {
        // Buffer early offer/ICE frames tagged with callId instead of silently dropping them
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
            await pc.setRemoteDescription({ type: "answer", sdp: payload.signal.sdp });
            await flushPendingIce(pc, payload.callId);
          }
        } else if (payload.signal.type === "ice" && payload.signal.candidate) {
          if (pc.remoteDescription) {
            await pc.addIceCandidate(payload.signal.candidate);
          } else {
            pendingIceRef.current.push({
              callId: payload.callId,
              candidate: payload.signal.candidate,
            });
          }
        }
      } catch (err) {
        console.warn("[Nodus Call] Ignored signaling frame error:", err);
      }
    };

    const onEnded = (payload?: { call?: CallSessionRecord }) => {
      if (payload?.call && user) {
        const db = getOfflineDb();
        if (db) void cacheCallHistory(db, user.id, [payload.call]).catch(() => {});
      }
      cleanupMedia();
      setActive(null);
    };

    const onTimeout = (payload?: { call?: CallSessionRecord }) => {
      toast.info("Call missed (no answer).");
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
  }, [socket, user, cleanupMedia, sendOffer, handleRemoteOffer, flushPendingIce]);

  const fmtDuration = (s: number) =>
    `${Math.floor(s / 60).toString().padStart(2, "0")}:${(s % 60).toString().padStart(2, "0")}`;

  const value = useMemo(() => ({ activeCall: active, startCall, endCall }), [active, startCall, endCall]);

  return (
    <CallContext.Provider value={value}>
      {children}
      {/* Always-mounted remote audio sink so incoming calls unlock audio cleanly across views */}
      <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

      {active && (
        <div
          className={
            active.viewMode === "expanded"
              ? "fixed inset-0 z-[95] flex items-center justify-center bg-black/80 p-3 backdrop-blur-md sm:p-6"
              : active.viewMode === "minimized"
                ? "fixed bottom-20 right-4 z-[90] w-72 transition-all"
                : "fixed bottom-4 left-4 right-4 z-[90] transition-all sm:left-auto sm:w-[440px]"
          }
        >
          <div
            ref={stageRef}
            className={`glass-panel-strong flex flex-col gap-3 shadow-2xl ${
              isFullscreen
                ? "h-screen max-h-none w-screen max-w-none rounded-none border-0 bg-black p-4"
                : active.viewMode === "expanded"
                  ? "h-full max-h-[92vh] w-full max-w-6xl rounded-2xl border p-4 sm:p-5"
                  : "rounded-2xl border p-4"
            }`}
            style={{ borderColor: "var(--glass-border-strong)" }}
          >
            <div className="flex shrink-0 items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-sm font-bold">{active.peerName}</p>
                <p className="flex items-center gap-1.5 text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  <Signal className="h-3 w-3" />
                  {active.statusLabel}
                  {active.durationSec > 0 && ` · ${fmtDuration(active.durationSec)}`}
                  {active.statusLabel === "Connected" && ` · ${active.quality}`}
                  {active.screenSharing && " · Sharing screen"}
                </p>
              </div>
              <div className="flex items-center gap-1">
                {active.viewMode !== "minimized" && (
                  <button
                    type="button"
                    onClick={() =>
                      setActive((p) =>
                        p ? { ...p, viewMode: p.viewMode === "expanded" ? "compact" : "expanded" } : p
                      )
                    }
                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg hover:bg-[var(--glass-surface-hover)]"
                    aria-label={active.viewMode === "expanded" ? "Shrink call window" : "Enlarge call window"}
                    title={active.viewMode === "expanded" ? "Shrink (Esc)" : "Enlarge"}
                  >
                    {active.viewMode === "expanded" ? (
                      <Shrink className="h-4 w-4" />
                    ) : (
                      <Expand className="h-4 w-4" />
                    )}
                  </button>
                )}
                {active.viewMode === "expanded" && hasRemoteVideo && (
                  <button
                    type="button"
                    onClick={() => void togglePictureInPicture()}
                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg hover:bg-[var(--glass-surface-hover)]"
                    aria-label="Picture-in-Picture"
                    title="Picture-in-Picture"
                  >
                    <PictureInPicture2 className="h-4 w-4" />
                  </button>
                )}
                {active.viewMode === "expanded" && (
                  <button
                    type="button"
                    onClick={() => void toggleFullscreen()}
                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg hover:bg-[var(--glass-surface-hover)]"
                    aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
                    title={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
                  >
                    {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    setActive((p) =>
                      p
                        ? { ...p, viewMode: p.viewMode === "minimized" ? "compact" : "minimized" }
                        : p
                    )
                  }
                  className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg hover:bg-[var(--glass-surface-hover)]"
                  aria-label={active.viewMode === "minimized" ? "Restore call" : "Minimize call"}
                  title={active.viewMode === "minimized" ? "Restore" : "Minimize"}
                >
                  {active.viewMode === "minimized" ? (
                    <Maximize2 className="h-4 w-4" />
                  ) : (
                    <Minimize2 className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>

            {active.viewMode !== "minimized" && (
              <div
                onDoubleClick={() =>
                  setActive((p) =>
                    p ? { ...p, viewMode: p.viewMode === "expanded" ? "compact" : "expanded" } : p
                  )
                }
                title="Double-click to enlarge or shrink"
                className={`relative flex items-center justify-center overflow-hidden rounded-xl bg-black/75 ${
                  active.viewMode === "expanded" ? "min-h-0 flex-1" : "aspect-video"
                }`}
              >
                {/* Muted visual surface; remote audio plays through dedicated <audio> above.
                    Use object-contain in expanded mode or screen sharing so text is never cropped. */}
                <video
                  ref={remoteVideoRef}
                  autoPlay
                  playsInline
                  muted
                  className={`h-full w-full ${
                    active.viewMode === "expanded" || active.screenSharing
                      ? "object-contain"
                      : "object-cover"
                  } ${hasRemoteVideo ? "" : "opacity-0"}`}
                />
                {!hasRemoteVideo && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-center">
                    <div
                      className={`flex items-center justify-center rounded-full border font-bold ${
                        active.viewMode === "expanded" ? "h-24 w-24 text-3xl" : "h-14 w-14 text-lg"
                      }`}
                      style={{
                        borderColor: "var(--glass-border-strong)",
                        background: "color-mix(in srgb, var(--accent-500) 20%, transparent)",
                        color: "var(--text-primary)",
                      }}
                    >
                      {active.peerName.slice(0, 1).toUpperCase()}
                    </div>
                    <p className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                      {active.statusLabel === "Connected" ? "Voice call connected" : active.statusLabel}
                    </p>
                  </div>
                )}
                {(active.videoEnabled || active.screenSharing) && (
                  <video
                    ref={localVideoRef}
                    autoPlay
                    playsInline
                    muted
                    className={`absolute bottom-3 right-3 rounded-lg border border-white/25 bg-black/70 shadow-lg ${
                      active.screenSharing ? "object-contain" : "object-cover"
                    } ${
                      active.viewMode === "expanded"
                        ? "h-28 w-44 sm:h-36 sm:w-56"
                        : "h-20 w-28"
                    }`}
                  />
                )}
              </div>
            )}

            {active.direction === "incoming" && active.statusLabel === "Incoming call..." ? (
              <div className="flex shrink-0 items-center justify-center gap-4">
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
              <div className="flex flex-col gap-2">
                {audioBlocked && (
                  <button
                    type="button"
                    onClick={() => {
                      remoteAudioRef.current
                        ?.play()
                        .then(() => setAudioBlocked(false))
                        .catch(() => {});
                    }}
                    className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-amber-500/90 py-1.5 text-xs font-semibold text-black"
                  >
                    <Volume2 className="h-3.5 w-3.5" /> Tap to enable call audio
                  </button>
                )}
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
                {active.videoEnabled && !active.screenSharing && (
                  <button
                    type="button"
                    onClick={() => void flipCamera()}
                    className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl border"
                    style={{ borderColor: "var(--glass-border)", background: "var(--input-bg)" }}
                    aria-label="Switch camera"
                    title="Switch front/back camera"
                  >
                    <RefreshCw className="h-4 w-4" />
                  </button>
                )}
                {audioOutputs.length > 1 && (
                  <label
                    className="flex h-10 items-center gap-1 rounded-xl border px-2 text-[11px]"
                    style={{ borderColor: "var(--glass-border)", background: "var(--input-bg)" }}
                    title="Audio output device"
                  >
                    <Volume2 className="h-3.5 w-3.5 shrink-0" />
                    <select
                      value={selectedSinkId}
                      onChange={(e) => void handleSelectAudioOutput(e.target.value)}
                      className="max-w-[90px] bg-transparent outline-none"
                      aria-label="Select speaker"
                    >
                      {audioOutputs.map((d, idx) => (
                        <option key={d.deviceId || idx} value={d.deviceId}>
                          {d.label || `Speaker ${idx + 1}`}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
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
