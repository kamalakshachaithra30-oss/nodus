import React, { useMemo } from "react";
import { Redirect, Tabs } from "expo-router";
import { Home, MessageSquare, Radio, Settings, Users } from "lucide-react-native";
import { useAuth } from "@/context/AuthContext";
import { useChat } from "@/context/ChatContext";
import { useTheme } from "@/context/ThemeContext";

export default function TabsLayout() {
  const { user, loading, configured } = useAuth();
  const { conversations } = useChat();
  const { tokens } = useTheme();

  const totalUnread = useMemo(
    () => conversations.reduce((sum, c) => sum + (c.unreadCount > 0 ? c.unreadCount : 0), 0),
    [conversations]
  );

  if (configured && !loading && !user) {
    return <Redirect href="/(auth)/welcome" />;
  }

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: tokens.accent.main,
        tabBarInactiveTintColor: tokens.textMuted,
        tabBarStyle: {
          backgroundColor: tokens.glassStrong,
          borderTopColor: tokens.glassBorder,
          borderTopWidth: 1,
        },
      }}
    >
      <Tabs.Screen name="index" options={{ title: "Home", tabBarIcon: ({ color, size }) => <Home color={color} size={size} /> }} />
      <Tabs.Screen
        name="chats"
        options={{
          title: "Chats",
          tabBarBadge: totalUnread > 0 ? (totalUnread > 99 ? "99+" : totalUnread) : undefined,
          tabBarBadgeStyle: { backgroundColor: tokens.accent.main, color: "#ffffff", fontSize: 10, fontWeight: "700" },
          tabBarIcon: ({ color, size }) => <MessageSquare color={color} size={size} />,
        }}
      />
      <Tabs.Screen name="contacts" options={{ title: "Contacts", tabBarIcon: ({ color, size }) => <Users color={color} size={size} /> }} />
      <Tabs.Screen name="nearby" options={{ title: "Nearby", tabBarIcon: ({ color, size }) => <Radio color={color} size={size} /> }} />
      <Tabs.Screen name="settings" options={{ title: "Settings", tabBarIcon: ({ color, size }) => <Settings color={color} size={size} /> }} />
    </Tabs>
  );
}
