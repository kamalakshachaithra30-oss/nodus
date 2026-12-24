import { sha256Hex } from "@nodus/protocol";
import {
  DirectFileMetaSchema,
  SendMessageSchema,
  type DirectFileMeta,
  type MessageRecord,
} from "@nodus/shared-types";
import { z } from "zod";

export const DIRECT_CHUNK_BYTES = 16 * 1024; // 16 KB SCTP-friendly chunk size
export const MAX_DIRECT_FILE_BYTES = 10 * 1024 * 1024; // 10 MB cap for web P2P
const BUFFERED_AMOUNT_HIGH_WATER = 512 * 1024; // Backpressure pause at 512 KB

export const DirectMessageFrameSchema = z.object({
  v: z.literal(1),
  type: z.literal("msg"),
  conversationId: z.string().uuid(),
  message: SendMessageSchema.extend({
    senderId: z.string().uuid(),
    senderDeviceId: z.string().uuid().nullable(),
    clientCreatedAt: z.string().datetime(),
  }),
});

export const DirectAckFrameSchema = z.object({
  v: z.literal(1),
  type: z.literal("ack"),
  conversationId: z.string().uuid(),
  clientMsgId: z.string().uuid(),
  state: z.enum(["accepted_nearby", "delivered", "read"]),
  peerDeviceId: z.string().uuid(),
  recordedAt: z.string().datetime(),
});

export const DirectFileMetaFrameSchema = z.object({
  v: z.literal(1),
  type: z.literal("file_meta"),
  meta: DirectFileMetaSchema,
});

export const DirectFileChunkFrameSchema = z.object({
  v: z.literal(1),
  type: z.literal("file_chunk"),
  transferId: z.string().uuid(),
  index: z.number().int().min(0),
  dataBase64: z.string().max(40_000),
});

export const DirectFileAckFrameSchema = z.object({
  v: z.literal(1),
  type: z.literal("file_ack"),
  transferId: z.string().uuid(),
  ok: z.boolean(),
  reason: z.string().optional(),
});

export type DirectMessageFrame = z.infer<typeof DirectMessageFrameSchema>;
export type DirectAckFrame = z.infer<typeof DirectAckFrameSchema>;

export interface DataChannelHandlers {
  onMessageFrame: (frame: DirectMessageFrame) => Promise<boolean>;
  onAckFrame: (frame: DirectAckFrame) => void;
  onFileReceived?: (meta: DirectFileMeta, blob: Blob) => void;
  onTransferProgress?: (transferId: string, percent: number) => void;
}

interface IncomingFileBuffer {
  meta: DirectFileMeta;
  chunks: Array<Uint8Array | undefined>;
  receivedCount: number;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Wraps a single reliable, ordered RTCDataChannel with schema validation,
 * explicit persistence ACKs (never treating send() as delivered!), and
 * backpressure-aware chunked file transfers with SHA-256 integrity checks.
 */
export class DataChannelManager {
  private incomingFiles = new Map<string, IncomingFileBuffer>();
  private cancelledTransfers = new Set<string>();

  constructor(
    public readonly channel: RTCDataChannel,
    private readonly localDeviceId: string,
    private readonly handlers: DataChannelHandlers
  ) {
    this.channel.bufferedAmountLowThreshold = 128 * 1024;
    this.channel.onmessage = (event) => {
      if (typeof event.data === "string") {
        void this.handleTextFrame(event.data);
      }
    };
  }

  get isOpen(): boolean {
    return this.channel.readyState === "open";
  }

  sendMessage(conversationId: string, message: MessageRecord): boolean {
    if (!this.isOpen) return false;
    const frame: DirectMessageFrame = {
      v: 1,
      type: "msg",
      conversationId,
      message: {
        clientMsgId: message.clientMsgId,
        messageType: message.messageType,
        body: message.body ?? "",
        originTransport: "webrtc_p2p",
        replyToId: message.replyToId,
        senderId: message.senderId,
        senderDeviceId: message.senderDeviceId ?? this.localDeviceId,
        clientCreatedAt: message.clientCreatedAt,
      },
    };
    this.channel.send(JSON.stringify(frame));
    return true;
  }

  sendAck(
    conversationId: string,
    clientMsgId: string,
    state: "accepted_nearby" | "delivered" | "read"
  ): boolean {
    if (!this.isOpen) return false;
    const frame: DirectAckFrame = {
      v: 1,
      type: "ack",
      conversationId,
      clientMsgId,
      state,
      peerDeviceId: this.localDeviceId,
      recordedAt: new Date().toISOString(),
    };
    this.channel.send(JSON.stringify(frame));
    return true;
  }

  cancelTransfer(transferId: string) {
    this.cancelledTransfers.add(transferId);
  }

  async sendFile(
    conversationId: string,
    clientMsgId: string,
    file: File
  ): Promise<{ ok: boolean; transferId: string; error?: string }> {
    if (!this.isOpen) {
      return { ok: false, transferId: "", error: "Data channel is not open." };
    }
    if (file.size <= 0 || file.size > MAX_DIRECT_FILE_BYTES) {
      return {
        ok: false,
        transferId: "",
        error: "Direct web transfer supports files up to 10 MB.",
      };
    }

    const transferId = crypto.randomUUID();
    const buf = new Uint8Array(await file.arrayBuffer());
    const sha256HexDigest = await sha256Hex(buf);
    const totalChunks = Math.ceil(buf.byteLength / DIRECT_CHUNK_BYTES);

    const meta: DirectFileMeta = {
      transferId,
      conversationId,
      clientMsgId,
      fileName: file.name.slice(0, 180),
      mimeType: file.type || "application/octet-stream",
      sizeBytes: file.size,
      totalChunks,
      sha256Hex: sha256HexDigest,
    };

    this.channel.send(JSON.stringify({ v: 1, type: "file_meta", meta }));

    for (let i = 0; i < totalChunks; i++) {
      if (this.cancelledTransfers.has(transferId) || !this.isOpen) {
        this.cancelledTransfers.delete(transferId);
        return { ok: false, transferId, error: "Transfer cancelled or interrupted." };
      }

      // Backpressure control using bufferedAmount
      if (this.channel.bufferedAmount > BUFFERED_AMOUNT_HIGH_WATER) {
        await new Promise<void>((resolve) => {
          const onLow = () => {
            this.channel.removeEventListener("bufferedamountlow", onLow);
            resolve();
          };
          this.channel.addEventListener("bufferedamountlow", onLow);
          setTimeout(resolve, 1500);
        });
      }

      const slice = buf.slice(i * DIRECT_CHUNK_BYTES, (i + 1) * DIRECT_CHUNK_BYTES);
      this.channel.send(
        JSON.stringify({
          v: 1,
          type: "file_chunk",
          transferId,
          index: i,
          dataBase64: bytesToBase64(slice),
        })
      );
      this.handlers.onTransferProgress?.(
        transferId,
        Math.round(((i + 1) / totalChunks) * 100)
      );
    }

    return { ok: true, transferId };
  }

  private async handleTextFrame(raw: string): Promise<void> {
    let parsed: { type?: string };
    try {
      parsed = JSON.parse(raw) as { type?: string };
    } catch {
      return;
    }

    if (parsed.type === "msg") {
      const check = DirectMessageFrameSchema.safeParse(parsed);
      if (!check.success) return;
      const persisted = await this.handlers.onMessageFrame(check.data);
      // ONLY send explicit recipient ACK after durable local persistence succeeds!
      if (persisted) {
        this.sendAck(
          check.data.conversationId,
          check.data.message.clientMsgId,
          "accepted_nearby"
        );
      }
      return;
    }

    if (parsed.type === "ack") {
      const check = DirectAckFrameSchema.safeParse(parsed);
      if (check.success) {
        this.handlers.onAckFrame(check.data);
      }
      return;
    }

    if (parsed.type === "file_meta") {
      const check = DirectFileMetaFrameSchema.safeParse(parsed);
      if (!check.success) return;
      this.incomingFiles.set(check.data.meta.transferId, {
        meta: check.data.meta,
        chunks: new Array<Uint8Array | undefined>(check.data.meta.totalChunks),
        receivedCount: 0,
      });
      return;
    }

    if (parsed.type === "file_chunk") {
      const check = DirectFileChunkFrameSchema.safeParse(parsed);
      if (!check.success) return;
      const transfer = this.incomingFiles.get(check.data.transferId);
      if (!transfer) return;
      if (transfer.chunks[check.data.index] === undefined) {
        transfer.chunks[check.data.index] = base64ToBytes(check.data.dataBase64);
        transfer.receivedCount += 1;
      }
      this.handlers.onTransferProgress?.(
        check.data.transferId,
        Math.round((transfer.receivedCount / transfer.meta.totalChunks) * 100)
      );

      if (transfer.receivedCount === transfer.meta.totalChunks) {
        const merged = new Uint8Array(transfer.meta.sizeBytes);
        let offset = 0;
        for (const chunk of transfer.chunks) {
          if (!chunk) return;
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        const actualHash = await sha256Hex(merged);
        this.incomingFiles.delete(check.data.transferId);

        if (actualHash !== transfer.meta.sha256Hex) {
          if (this.isOpen) {
            this.channel.send(
              JSON.stringify({
                v: 1,
                type: "file_ack",
                transferId: transfer.meta.transferId,
                ok: false,
                reason: "SHA-256 checksum mismatch",
              })
            );
          }
          return;
        }

        const blob = new Blob([merged], { type: transfer.meta.mimeType });
        this.handlers.onFileReceived?.(transfer.meta, blob);
        if (this.isOpen) {
          this.channel.send(
            JSON.stringify({
              v: 1,
              type: "file_ack",
              transferId: transfer.meta.transferId,
              ok: true,
            })
          );
        }
      }
    }
  }
}
