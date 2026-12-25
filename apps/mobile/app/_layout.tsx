import "@/lib/crypto-polyfill";
import React, { useEffect } from "react";
import * as Notifications from "expo-notifications";
import { Stack, useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AppUpdateBanner } from "@/components/AppUpdateBanner";
import { AuthProvider } from "@/context/AuthContext";
import { CallProvider } from "@/context/CallContext";
import { ChatProvider } from "@/context/ChatContext";
import { NearbyProvider } from "@/context/NearbyContext";
import { ThemeProvider, useTheme } from "@/context/ThemeContext";

function RootNavigator() {
  const router = useRouter();
  const { tokens } = useTheme();

  useEffect(() => {
    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      const data = response.notification.request.content.data as
        | { type?: string; conversationId?: string; title?: string }
        | undefined;
      if (data?.type === "message" && data.conversationId) {
        router.push({
          pathname: "/chat/[id]",
          params: { id: data.conversationId, title: data.title ?? "Conversation" },
        });
      } else if (data?.type === "call_invite") {
        router.push("/call");
      } else if (data?.type === "app_update") {
        router.push("/(tabs)/settings");
      }
    });
    return () => sub.remove();
  }, [router]);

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
