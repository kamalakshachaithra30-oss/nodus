import { requireOptionalNativeModule } from "expo-modules-core";
import {
  NativeNearbyTransportAdapter,
  type NativeNearbyModuleInterface,
  type NearbyEventCallbacks,
} from "@nodus/native-nearby";

interface NativeSubscription {
  remove(): void;
}

interface NativeNearbyEventModule extends NativeNearbyModuleInterface {
  addListener(eventName: string, listener: (event: unknown) => void): NativeSubscription;
}

// Resolves `NodusNearby` ONLY inside Expo development builds / standalone apps.
// Returns null cleanly inside Expo Go so we never simulate fake radio discovery.
const rawNativeModule = requireOptionalNativeModule("NodusNearby") as
  | NativeNearbyEventModule
  | null;

export function createMobileNearbyAdapter(callbacks: NearbyEventCallbacks) {
  const adapter = new NativeNearbyTransportAdapter(rawNativeModule, callbacks);

  let subscriptions: NativeSubscription[] = [];

  if (rawNativeModule && typeof rawNativeModule.addListener === "function") {
    subscriptions = [
      rawNativeModule.addListener("onPeerFound", (peer: unknown) => {
        adapter.handlePeerFound(peer as Parameters<typeof adapter.handlePeerFound>[0]);
      }),
      rawNativeModule.addListener("onPeerLost", (ev: unknown) => {
        const endpointId = (ev as { endpointId?: string })?.endpointId;
        if (endpointId) adapter.handlePeerLost(endpointId);
      }),
      rawNativeModule.addListener("onConnectionRequested", (ev: unknown) => {
        callbacks.onConnectionRequested?.(
          ev as Parameters<NonNullable<NearbyEventCallbacks["onConnectionRequested"]>>[0]
        );
      }),
      rawNativeModule.addListener("onConnectionStateChanged", (ev: unknown) => {
        const data = ev as {
          endpointId: string;
          state: Parameters<typeof adapter.handleConnectionState>[1];
        };
        adapter.handleConnectionState(data.endpointId, data.state);
        callbacks.onConnectionStateChanged?.(
          ev as Parameters<NonNullable<NearbyEventCallbacks["onConnectionStateChanged"]>>[0]
        );
      }),
      rawNativeModule.addListener("onFrameReceived", (ev: unknown) => {
        const data = ev as { endpointId: string; payloadBase64: string };
        adapter.handleRawFrameBase64(data.endpointId, data.payloadBase64);
      }),
      rawNativeModule.addListener("onTransferProgress", (ev: unknown) => {
        callbacks.onTransferProgress?.(
          ev as Parameters<NonNullable<NearbyEventCallbacks["onTransferProgress"]>>[0]
        );
      }),
      rawNativeModule.addListener("onRadioStatusChanged", (status: unknown) => {
        callbacks.onRadioStatusChanged?.(
          status as Parameters<NonNullable<NearbyEventCallbacks["onRadioStatusChanged"]>>[0]
        );
      }),
      rawNativeModule.addListener("onError", (err: unknown) => {
        callbacks.onError?.(err as Parameters<NonNullable<NearbyEventCallbacks["onError"]>>[0]);
      }),
    ];
  }

  return {
    adapter,
    dispose() {
      for (const s of subscriptions) s.remove();
      subscriptions = [];
    },
  };
}
