import type { MessageRecord } from "@nodus/shared-types";

// Lightweight in-process bus so NearbyProvider (mounted above ChatProvider)
// can push durably persisted direct nearby messages & ACKs live into open chats
// without circular context imports.

type NearbyBusEvent =
  | { type: "message_upsert"; message: MessageRecord }
  | { type: "status_update"; conversationId: string; message: MessageRecord };

type Listener = (ev: NearbyBusEvent) => void;

const listeners = new Set<Listener>();

export function emitNearbyBusEvent(ev: NearbyBusEvent): void {
  for (const cb of listeners) {
    try {
      cb(ev);
    } catch {
      // Isolate subscriber errors
    }
  }
}

export function subscribeNearbyBus(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
