import React, { useCallback, useEffect, useState } from "react";
import { FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { ChevronLeft, Send } from "lucide-react-native";
import type { MessageRecord } from "@nodus/shared-types";
import { DeliveryTicks } from "@/components/DeliveryTicks";
import { GradientScreen } from "@/components/GradientScreen";
import { TransportPill } from "@/components/TransportPill";
import { useAuth } from "@/context/AuthContext";
import { useChat } from "@/context/ChatContext";
import { useNearby } from "@/context/NearbyContext";
import { useTheme } from "@/context/ThemeContext";
import { loadDraft, saveDraft } from "@/lib/db/sqlite";

export default function ChatDetailScreen() {
  const { id, title } = useLocalSearchParams<{ id: string; title?: string }>();
  const router = useRouter();
  const { user } = useAuth();
  const { getConversationMessages, sendMessage, socketConnected } = useChat();
  const { discoveredPeers } = useNearby();
  const { tokens } = useTheme();

  const [messages, setMessages] = useState<MessageRecord[]>([]);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);

  const connectedNearby = discoveredPeers.some((p) => p.connectionState === "connected");

  const reload = useCallback(async () => {
    if (!id) return;
    setMessages(await getConversationMessages(id));
  }, [id, getConversationMessages]);

  useEffect(() => {
    void reload();
    if (user && id) {
      void loadDraft(user.id, id).then((d) => {
        if (d) setText(d);
      });
    }
  }, [reload, user, id]);

  const handleChangeText = (value: string) => {
    setText(value);
    if (user && id) void saveDraft(user.id, id, value);
  };

  const handleSend = async () => {
    const trimmed = text.trim();
    if (!trimmed || !id || sending) return;
    setSending(true);
    setText("");
    if (user) void saveDraft(user.id, id, "");
    try {
      const created = await sendMessage(id, trimmed);
      setMessages((prev) => [...prev, created]);
    } finally {
      setSending(false);
    }
  };

  return (
    <GradientScreen>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        <View style={[styles.header, { borderBottomColor: tokens.glassBorder, backgroundColor: tokens.glassStrong }]}>
          <Pressable onPress={() => router.back()} style={styles.backBtn}>
            <ChevronLeft size={22} color={tokens.textPrimary} />
          </Pressable>
          <View style={styles.headerMeta}>
            <Text style={[styles.headerTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
              {title ?? "Conversation"}
            </Text>
          </View>
          <TransportPill
            mode={connectedNearby ? "nearby" : socketConnected ? "cloud" : "offline"}
            label={connectedNearby ? "Nearby" : socketConnected ? "Cloud" : "Offline"}
          />
        </View>

        <FlatList
          data={messages}
          keyExtractor={(item) => item.clientMsgId}
          contentContainerStyle={styles.list}
          renderItem={({ item }) => {
            const isOwn = item.senderId === user?.id;
            return (
              <View
                style={[
                  styles.bubble,
                  isOwn
                    ? { alignSelf: "flex-end", backgroundColor: tokens.accent.main }
                    : { alignSelf: "flex-start", backgroundColor: tokens.bubbleIncoming, borderColor: tokens.glassBorder, borderWidth: 1 },
                ]}
              >
                <Text style={[styles.body, { color: isOwn ? "#fff" : tokens.textPrimary }]}>
                  {item.deletedForAllAt ? "This message was deleted." : item.body}
                </Text>
                <View style={styles.metaRow}>
                  <Text style={[styles.time, { color: isOwn ? "rgba(255,255,255,0.75)" : tokens.textMuted }]}>
                    {new Date(item.clientCreatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                  </Text>
                  {isOwn && <DeliveryTicks status={item.deliveryStatus} />}
                </View>
              </View>
            );
          }}
        />

        <View style={[styles.composer, { borderTopColor: tokens.glassBorder, backgroundColor: tokens.glassStrong }]}>
          <TextInput
            placeholder="Message (works offline & nearby)..."
            placeholderTextColor={tokens.textMuted}
            value={text}
            onChangeText={handleChangeText}
            multiline
            style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
          />
          <Pressable
            onPress={() => void handleSend()}
            disabled={!text.trim() || sending}
            style={[styles.sendBtn, { backgroundColor: tokens.accent.main, opacity: text.trim() ? 1 : 0.45 }]}
          >
            <Send size={18} color="#fff" />
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 1 },
  backBtn: { padding: 4 },
  headerMeta: { flex: 1 },
  headerTitle: { fontSize: 16, fontWeight: "700" },
  list: { padding: 14, gap: 8 },
  bubble: { maxWidth: "82%", borderRadius: 18, paddingHorizontal: 14, paddingVertical: 10, gap: 4 },
  body: { fontSize: 15, lineHeight: 21 },
  metaRow: { flexDirection: "row", justifyContent: "flex-end", alignItems: "center", gap: 5 },
  time: { fontSize: 10 },
  composer: { flexDirection: "row", alignItems: "flex-end", gap: 8, padding: 10, borderTopWidth: 1 },
  input: { flex: 1, maxHeight: 110, borderRadius: 18, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 10, fontSize: 15 },
  sendBtn: { width: 42, height: 42, borderRadius: 21, alignItems: "center", justifyContent: "center" },
});
