"use client";

import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { io, type Socket } from "socket.io-client";
import { SOCKET_EVENTS, type MessageRecord } from "@nodus/shared-types";
import { useAuth } from "@/components/auth/auth-provider";
import { getOrCreateDeviceId } from "@/lib/device";
import { API_URL } from "@/lib/supabase/config";

export type SocketStatus = "disconnected" | "connecting" | "connected" | "error";

interface SocketContextValue {
  socket: Socket | null;
  status: SocketStatus;
}

const SocketContext = createContext<SocketContextValue>({
  socket: null,
  status: "disconnected",
});

export function SocketProvider({ children }: { children: React.ReactNode }) {
  const { session, user } = useAuth();
  const [status, setStatus] = useState<SocketStatus>("disconnected");
  const [socket, setSocket] = useState<Socket | null>(null);
  const socketRef = useRef<Socket | null>(null);

  const token = session?.access_token ?? null;
  const hasToken = Boolean(token);
  const userId = user?.id ?? null;
  const tokenRef = useRef<string | null>(token);
  tokenRef.current = token;

  // Key socket lifecycle on userId + hasToken (NOT raw token string) so routine
  // Supabase JWT refreshes never tear down active calls or drop in-flight message ACKs.
  useEffect(() => {
    if (!hasToken || !userId) {
      socketRef.current?.disconnect();
      socketRef.current = null;
      setSocket(null);
      setStatus("disconnected");
      return;
    }

    setStatus("connecting");
    const instance = io(API_URL, {
      path: "/socket.io",
      // Start with polling then upgrade to WebSocket (Socket.IO standard):
      // avoids noisy raw WS failures across proxies/restarts while upgrading in <50ms.
      transports: ["polling", "websocket"],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 15_000,
      auth: (cb) => {
        cb({
          token: tokenRef.current,
          deviceId: getOrCreateDeviceId(),
        });
      },
    });

    socketRef.current = instance;
    setSocket(instance);

    const onConnect = () => setStatus("connected");
    const onDisconnect = () => setStatus("disconnected");
    const onError = (err: Error) => {
      setStatus("error");
      if (err?.message === "SESSION_REVOKED") {
        instance.io.opts.reconnection = false;
      }
    };

    // True recipient-device delivery confirmation:
    // ONLY confirm `delivered` when THIS recipient device actually receives the frame!
    const onMessageNew = (payload: { message?: MessageRecord }) => {
      const msg = payload?.message;
      if (msg && msg.senderId !== userId) {
        instance.emit(SOCKET_EVENTS.MESSAGE_DELIVERED, {
          messageId: msg.id,
          transport: "cloud",
        });
      }
    };

    instance.on("connect", onConnect);
    instance.on("disconnect", onDisconnect);
    instance.on("connect_error", onError);
    instance.on(SOCKET_EVENTS.MESSAGE_NEW, onMessageNew);

    const heartbeat = window.setInterval(() => {
      if (instance.connected) {
        instance.emit(SOCKET_EVENTS.PRESENCE_HEARTBEAT, {});
      }
    }, 25_000);

    return () => {
      window.clearInterval(heartbeat);
      instance.off("connect", onConnect);
      instance.off("disconnect", onDisconnect);
      instance.off("connect_error", onError);
      instance.off(SOCKET_EVENTS.MESSAGE_NEW, onMessageNew);
      instance.disconnect();
      socketRef.current = null;
    };
  }, [hasToken, userId]);

  const value = useMemo(() => ({ socket, status }), [socket, status]);
  return (
    <SocketContext.Provider value={value}>{children}</SocketContext.Provider>
  );
}

export function useSocket() {
  return useContext(SocketContext);
}
