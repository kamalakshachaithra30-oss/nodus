import type {
  IceServerEntry,
  MessageRecord,
  PeerConnectionStatus,
  WebRtcSignalPayload,
} from "@nodus/shared-types";
import {
  DataChannelManager,
  type DataChannelHandlers,
} from "./data-channel-manager";

export const MAX_CONCURRENT_PEERS = 6;

export interface PeerStatsSnapshot {
  rttMs: number | null;
  candidateType: string | null; // "host" (LAN), "srflx" (STUN), "relay" (TURN) — never raw private IP!
  bytesSent: number;
  bytesReceived: number;
}

export interface ManagedPeerState {
  peerUserId: string;
  peerDeviceId: string | null;
  sessionId: string;
  status: PeerConnectionStatus;
  dataChannelOpen: boolean;
  stats: PeerStatsSnapshot;
}

interface InternalPeerEntry {
  peerUserId: string;
  peerDeviceId: string | null;
  sessionId: string;
  pairingId?: string;
  pc: RTCPeerConnection;
  dcm: DataChannelManager | null;
  polite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  status: PeerConnectionStatus;
  stats: PeerStatsSnapshot;
  statsTimer: number | null;
}

export interface PeerManagerCallbacks {
  sendSignal: (payload: WebRtcSignalPayload) => void;
  onStateChange: (peers: ManagedPeerState[]) => void;
  dataChannelHandlers: DataChannelHandlers;
}

/**
 * Pure WebRTC lifecycle engine — completely decoupled from React components.
 * Supports polite/impolite glare handling, ICE restart, max concurrent peers,
 * clean teardown, and privacy-preserving stats (candidate category, not raw IP).
 */
export class PeerConnectionManager {
  private peers = new Map<string, InternalPeerEntry>();

  constructor(
    private readonly localUserId: string,
    private readonly localDeviceId: string,
    private readonly callbacks: PeerManagerCallbacks
  ) {}

  private emitStates() {
    this.callbacks.onStateChange(
      [...this.peers.values()].map((p) => ({
        peerUserId: p.peerUserId,
        peerDeviceId: p.peerDeviceId,
        sessionId: p.sessionId,
        status: p.status,
        dataChannelOpen: Boolean(p.dcm?.isOpen),
        stats: { ...p.stats },
      }))
    );
  }

  getActivePeerState(peerUserId: string): ManagedPeerState | null {
    const p = this.peers.get(peerUserId);
    if (!p) return null;
    return {
      peerUserId: p.peerUserId,
      peerDeviceId: p.peerDeviceId,
      sessionId: p.sessionId,
      status: p.status,
      dataChannelOpen: Boolean(p.dcm?.isOpen),
      stats: { ...p.stats },
    };
  }

  sendDirectMessage(
    peerUserId: string,
    conversationId: string,
    message: MessageRecord
  ): boolean {
    const entry = this.peers.get(peerUserId);
    if (!entry?.dcm?.isOpen) return false;
    return entry.dcm.sendMessage(conversationId, message);
  }

  private createEntry(
    peerUserId: string,
    peerDeviceId: string | null,
    sessionId: string,
    iceServers: IceServerEntry[],
    pairingId?: string
  ): InternalPeerEntry {
    if (this.peers.size >= MAX_CONCURRENT_PEERS && !this.peers.has(peerUserId)) {
      throw new Error(`Maximum of ${MAX_CONCURRENT_PEERS} concurrent direct connections reached.`);
    }
    this.disconnect(peerUserId);

    const pc = new RTCPeerConnection({ iceServers });
    // Deterministic polite peer selection prevents negotiation glare deadlocks
    const polite = this.localUserId < peerUserId;

    const entry: InternalPeerEntry = {
      peerUserId,
      peerDeviceId,
      sessionId,
      pairingId,
      pc,
      dcm: null,
      polite,
      makingOffer: false,
      ignoreOffer: false,
      status: "establishing",
      stats: { rttMs: null, candidateType: null, bytesSent: 0, bytesReceived: 0 },
      statsTimer: null,
    };

    const bindChannel = (channel: RTCDataChannel) => {
      const dcm = new DataChannelManager(
        channel,
        this.localDeviceId,
        this.callbacks.dataChannelHandlers
      );
      entry.dcm = dcm;
      channel.addEventListener("open", () => {
        entry.status = "connected";
        this.emitStates();
        this.startStatsPolling(entry);
      });
      channel.addEventListener("close", () => {
        entry.status = "disconnected";
        this.emitStates();
      });
    };

    pc.ondatachannel = (evt) => bindChannel(evt.channel);

    pc.onicecandidate = ({ candidate }) => {
      this.callbacks.sendSignal({
        targetUserId: peerUserId,
        targetDeviceId: peerDeviceId ?? undefined,
        sessionId,
        pairingId,
        signal: {
          type: "ice",
          candidate: candidate
            ? {
                candidate: candidate.candidate,
                sdpMid: candidate.sdpMid,
                sdpMLineIndex: candidate.sdpMLineIndex,
              }
            : null,
        },
      });
    };

    pc.onconnectionstatechange = () => {
      switch (pc.connectionState) {
        case "connected":
          if (entry.dcm?.isOpen) entry.status = "connected";
          break;
        case "connecting":
          entry.status = "establishing";
          break;
        case "disconnected":
          entry.status = "unstable";
          break;
        case "failed":
          entry.status = "disconnected";
          // Attempt ICE restart once cleanly
          try {
            pc.restartIce();
          } catch {
            // Ignore if already closed
          }
          break;
        case "closed":
          entry.status = "disconnected";
          break;
      }
      this.emitStates();
    };

    this.peers.set(peerUserId, entry);
    this.emitStates();
    return entry;
  }

  private startStatsPolling(entry: InternalPeerEntry) {
    if (entry.statsTimer !== null) window.clearInterval(entry.statsTimer);
    entry.statsTimer = window.setInterval(async () => {
      if (entry.pc.connectionState === "closed") return;
      try {
        const report = await entry.pc.getStats();
        let selectedPair: { currentRoundTripTime?: number; bytesSent?: number; bytesReceived?: number; localCandidateId?: string } | null = null;
        const candidateTypes = new Map<string, string>();
        report.forEach((stat) => {
          if (stat.type === "local-candidate") {
            const ct = (stat as { candidateType?: string }).candidateType;
            if (ct) candidateTypes.set(stat.id, ct);
          }
          if (stat.type === "candidate-pair" && (stat as { state?: string }).state === "succeeded") {
            selectedPair = stat as {
              currentRoundTripTime?: number;
              bytesSent?: number;
              bytesReceived?: number;
              localCandidateId?: string;
            };
          }
        });
        if (selectedPair) {
          const sp = selectedPair as {
            currentRoundTripTime?: number;
            bytesSent?: number;
            bytesReceived?: number;
            localCandidateId?: string;
          };
          entry.stats = {
            rttMs:
              typeof sp.currentRoundTripTime === "number"
                ? Math.round(sp.currentRoundTripTime * 1000)
                : null,
            candidateType: sp.localCandidateId
              ? (candidateTypes.get(sp.localCandidateId) ?? null)
              : null,
            bytesSent: sp.bytesSent ?? 0,
            bytesReceived: sp.bytesReceived ?? 0,
          };
          this.emitStates();
        }
      } catch {
        // Stats unavailable in restricted browser context
      }
    }, 5_000);
  }

  async initiateConnection(
    peerUserId: string,
    peerDeviceId: string | null,
    iceServers: IceServerEntry[],
    pairingId?: string
  ): Promise<string> {
    const sessionId = crypto.randomUUID();
    const entry = this.createEntry(peerUserId, peerDeviceId, sessionId, iceServers, pairingId);
    const channel = entry.pc.createDataChannel("nodus-direct-v1", {
      ordered: true,
    });
    entry.dcm = new DataChannelManager(
      channel,
      this.localDeviceId,
      this.callbacks.dataChannelHandlers
    );
    channel.addEventListener("open", () => {
      entry.status = "connected";
      this.emitStates();
      this.startStatsPolling(entry);
    });
    channel.addEventListener("close", () => {
      entry.status = "disconnected";
      this.emitStates();
    });

    try {
      entry.makingOffer = true;
      const offer = await entry.pc.createOffer();
      await entry.pc.setLocalDescription(offer);
      this.callbacks.sendSignal({
        targetUserId: peerUserId,
        targetDeviceId: peerDeviceId ?? undefined,
        sessionId,
        pairingId,
        signal: { type: "offer", sdp: entry.pc.localDescription?.sdp },
      });
    } finally {
      entry.makingOffer = false;
    }

    return sessionId;
  }

  async handleIncomingSignal(
    fromUserId: string,
    fromDeviceId: string | null,
    sessionId: string,
    pairingId: string | null,
    signal: WebRtcSignalPayload["signal"],
    iceServers: IceServerEntry[]
  ): Promise<void> {
    if (signal.type === "bye") {
      this.disconnect(fromUserId);
      return;
    }

    let entry = this.peers.get(fromUserId);
    if (!entry) {
      entry = this.createEntry(
        fromUserId,
        fromDeviceId,
        sessionId,
        iceServers,
        pairingId ?? undefined
      );
    }

    const offerCollision =
      signal.type === "offer" &&
      (entry.makingOffer || entry.pc.signalingState !== "stable");
    entry.ignoreOffer = !entry.polite && offerCollision;
    if (entry.ignoreOffer) return;

    if (signal.type === "offer" && signal.sdp) {
      await entry.pc.setRemoteDescription({ type: "offer", sdp: signal.sdp });
      const answer = await entry.pc.createAnswer();
      await entry.pc.setLocalDescription(answer);
      this.callbacks.sendSignal({
        targetUserId: fromUserId,
        targetDeviceId: fromDeviceId ?? undefined,
        sessionId: entry.sessionId,
        pairingId: pairingId ?? undefined,
        signal: { type: "answer", sdp: entry.pc.localDescription?.sdp },
      });
    } else if (signal.type === "answer" && signal.sdp) {
      if (entry.pc.signalingState !== "stable") {
        await entry.pc.setRemoteDescription({ type: "answer", sdp: signal.sdp });
      }
    } else if (signal.type === "ice") {
      try {
        await entry.pc.addIceCandidate(signal.candidate ?? null);
      } catch {
        if (!entry.ignoreOffer) {
          // Ignore stale candidate race cleanly
        }
      }
    }
  }

  /**
   * Offline-assisted QR pairing: creates a complete gathered SDP Offer with
   * ZERO signaling server / ZERO public STUN/TURN dependency.
   */
  async createOfflineOffer(
    peerUserId: string,
    peerDeviceId: string | null
  ): Promise<string> {
    const sessionId = crypto.randomUUID();
    const entry = this.createEntry(peerUserId, peerDeviceId, sessionId, []);
    const channel = entry.pc.createDataChannel("nodus-direct-v1", { ordered: true });
    entry.dcm = new DataChannelManager(
      channel,
      this.localDeviceId,
      this.callbacks.dataChannelHandlers
    );
    channel.addEventListener("open", () => {
      entry.status = "connected";
      this.emitStates();
      this.startStatsPolling(entry);
    });
    channel.addEventListener("close", () => {
      entry.status = "disconnected";
      this.emitStates();
    });

    const offer = await entry.pc.createOffer();
    await entry.pc.setLocalDescription(offer);
    await waitForIceGatheringComplete(entry.pc, 3500);
    return entry.pc.localDescription?.sdp ?? "";
  }

  async acceptOfflineOfferAndCreateAnswer(
    peerUserId: string,
    peerDeviceId: string | null,
    remoteOfferSdp: string
  ): Promise<string> {
    const sessionId = crypto.randomUUID();
    const entry = this.createEntry(peerUserId, peerDeviceId, sessionId, []);
    await entry.pc.setRemoteDescription({ type: "offer", sdp: remoteOfferSdp });
    const answer = await entry.pc.createAnswer();
    await entry.pc.setLocalDescription(answer);
    await waitForIceGatheringComplete(entry.pc, 3500);
    return entry.pc.localDescription?.sdp ?? "";
  }

  async completeOfflineWithAnswer(peerUserId: string, remoteAnswerSdp: string): Promise<void> {
    const entry = this.peers.get(peerUserId);
    if (!entry) {
      throw new Error("No pending offline offer found. Generate an offer first.");
    }
    await entry.pc.setRemoteDescription({ type: "answer", sdp: remoteAnswerSdp });
  }

  disconnect(peerUserId: string) {
    const entry = this.peers.get(peerUserId);
    if (!entry) return;
    if (entry.statsTimer !== null) window.clearInterval(entry.statsTimer);
    try {
      entry.dcm?.channel.close();
      entry.pc.close();
    } catch {
      // Already closed
    }
    this.peers.delete(peerUserId);
    this.emitStates();
  }

  destroyAll() {
    for (const id of [...this.peers.keys()]) {
      this.disconnect(id);
    }
  }
}

function waitForIceGatheringComplete(pc: RTCPeerConnection, timeoutMs: number): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    let timer = 0;
    const onChange = () => {
      if (pc.iceGatheringState === "complete") cleanup();
    };
    const cleanup = () => {
      window.clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", onChange);
      resolve();
    };
    timer = window.setTimeout(cleanup, timeoutMs);
    pc.addEventListener("icegatheringstatechange", onChange);
  });
}
