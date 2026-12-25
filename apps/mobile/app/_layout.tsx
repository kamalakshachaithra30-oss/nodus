import "@/lib/crypto-polyfill";
import React, { useEffect } from "react";
import * as Linking from "expo-linking";
import * as Notifications from "expo-notifications";
import { Stack, useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { ActiveCallBanner } from "@/components/ActiveCallBanner";
import { AppUpdateBanner } from "@/components/AppUpdateBanner";
import { AuthProvider } from "@/context/AuthContext";
import { CallProvider, useMobileCalls } from "@/context/CallContext";
import { ChatProvider } from "@/context/ChatContext";
import { NearbyProvider } from "@/context/NearbyContext";
import { ThemeProvider, useTheme } from "@/context/ThemeContext";

function RootNavigator() {
  const router = useRouter();
  const { tokens } = useTheme();
  const { hydrateIncomingCall, declineCallById } = useMobileCalls();

  useEffect(() => {
    const handleDeepLink = (rawUrl: string | null) => {
      if (!rawUrl) return;
      const parsed = Linking.parse(rawUrl);
      const path = parsed.path ?? parsed.hostname ?? "";
      const q = (parsed.queryParams ?? {}) as Record<string, string | undefined>;
      if ((path === "call" || rawUrl.startsWith("nodus://call")) && q.callId) {
        void hydrateIncomingCall(q.callId, q.autoAccept === "1");
      } else if (path.startsWith("chat/")) {
        const chatId = path.replace("chat/", "").trim();
        if (chatId) {
          router.push({
            pathname: "/chat/[id]",
            params: { id: chatId, title: q.title ?? "Conversation" },
          });
        }
      }
    };

    void Linking.getInitialURL().then(handleDeepLink);
    const linkSub = Linking.addEventListener("url", (ev) => handleDeepLink(ev.url));

    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      const actionId = response.actionIdentifier;
      const data = response.notification.request.content.data as
        | { type?: string; conversationId?: string; callId?: string; title?: string }
        | undefined;
      if (data?.type === "message" && data.conversationId) {
        router.push({
          pathname: "/chat/[id]",
          params: { id: data.conversationId, title: data.title ?? "Conversation" },
        });
      } else if (data?.type === "call_invite") {
        if (actionId === "decline_call" && data.callId) {
          void declineCallById(data.callId);
        } else if (data.callId) {
          void hydrateIncomingCall(data.callId, actionId === "accept_call");
        } else {
          router.push("/call");
        }
      } else if (data?.type === "app_update") {
        router.push("/(tabs)/settings");
      }
    });
    return () => {
      linkSub.remove();
      sub.remove();
    };
  }, [router, hydrateIncomingCall, declineCallById]);

  return (
    <>
      <StatusBar style={tokens.isDark ? "light" : "dark"} />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: "transparent" } }}>
        <Stack.Screen name="(auth)" />
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="chat/[id]" options={{ presentation: "card" }} />
        <Stack.Screen name="call" options={{ presentation: "fullScreenModal" }} />
        <Stack.Screen name="calls" options={{ presentation: "card" }} />
        <Stack.Screen name="pairing" options={{ presentation: "modal" }} />
        <Stack.Screen name="profile" options={{ presentation: "card" }} />
        <Stack.Screen name="notifications" options={{ presentation: "card" }} />
        <Stack.Screen name="groups" options={{ presentation: "card" }} />
        <Stack.Screen name="bookmarks" options={{ presentation: "card" }} />
        <Stack.Screen name="ai" options={{ presentation: "card" }} />
        <Stack.Screen name="mesh" options={{ presentation: "card" }} />
        <Stack.Screen name="security" options={{ presentation: "card" }} />
      </Stack>
      <ActiveCallBanner />
      <AppUpdateBanner />
    </>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <AuthProvider>
          <NearbyProvider>
            <ChatProvider>
              <CallProvider>
                <RootNavigator />
              </CallProvider>
            </ChatProvider>
          </NearbyProvider>
        </AuthProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
