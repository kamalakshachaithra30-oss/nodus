import React, { useEffect, useState } from "react";
import { Alert, FlatList, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { MessageSquarePlus, Search } from "lucide-react-native";
import type { ContactRecord, PublicProfile } from "@nodus/shared-types";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useAuth } from "@/context/AuthContext";
import { useTheme } from "@/context/ThemeContext";
import { mobileApiRequest } from "@/lib/api-client";
import { cacheContacts, loadCachedContacts } from "@/lib/db/sqlite";

export default function ContactsTabScreen() {
  const router = useRouter();
  const { user, session, deviceId } = useAuth();
  const { tokens } = useTheme();
  const [contacts, setContacts] = useState<ContactRecord[]>([]);
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<PublicProfile[]>([]);

  useEffect(() => {
    if (!user?.id) return;
    void loadCachedContacts(user.id)
      .then((cached) => {
        if (cached.length > 0) setContacts(cached);
      })
      .catch(() => {});
    if (!session) return;
    void mobileApiRequest<{ contacts: ContactRecord[] }>("/api/v1/contacts", {
      token: session.access_token,
      deviceId,
    })
      .then((d) => {
        setContacts(d.contacts);
        void cacheContacts(user.id, d.contacts).catch(() => {});
      })
      .catch(() => {});
  }, [user?.id, session, deviceId]);

  useEffect(() => {
    if (!session || search.trim().length < 2) {
      setResults([]);
      return;
    }
    const timer = setTimeout(() => {
      void mobileApiRequest<{ users: PublicProfile[] }>(
        `/api/v1/contacts/discover?q=${encodeURIComponent(search.trim())}&limit=15`,
        { token: session.access_token, deviceId }
      )
        .then((d) => setResults(d.users))
        .catch(() => {});
    }, 300);
    return () => clearTimeout(timer);
  }, [session, deviceId, search]);

  const startDirectChat = async (targetUserId: string, name: string) => {
    if (!session) return;
    try {
      const data = await mobileApiRequest<{ conversation: { id: string } }>("/api/v1/conversations/direct", {
        method: "POST",
        token: session.access_token,
        deviceId,
        body: { peerUserId: targetUserId },
      });
      router.push({ pathname: "/chat/[id]", params: { id: data.conversation.id, title: name } });
    } catch (err) {
      Alert.alert("Could not open chat", err instanceof Error ? err.message : "Error");
    }
  };

  const rows = search.trim().length >= 2
    ? results.map((u) => ({ id: u.id, name: u.displayName, subtitle: `@${u.username}` }))
    : contacts.map((c) => ({ id: c.peer.id, name: c.peer.displayName, subtitle: `@${c.peer.username} · ${c.status}` }));

  return (
    <GradientScreen>
      <View style={styles.container}>
        <Text style={[styles.title, { color: tokens.textPrimary }]}>Contacts</Text>
        <View style={[styles.searchBox, { backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}>
          <Search size={16} color={tokens.textMuted} />
          <TextInput
            placeholder="Find people by username..."
            placeholderTextColor={tokens.textMuted}
            autoCapitalize="none"
            value={search}
            onChangeText={setSearch}
            style={[styles.searchInput, { color: tokens.textPrimary }]}
          />
        </View>

        <FlatList
          data={rows}
          keyExtractor={(i) => i.id}
          contentContainerStyle={styles.list}
          ListEmptyComponent={
            <GlassCard>
              <Text style={[styles.empty, { color: tokens.textSecondary }]}>
                Search by username to discover Nodus users and open a unified conversation.
              </Text>
            </GlassCard>
          }
          renderItem={({ item }) => (
            <GlassCard padding={14}>
              <View style={styles.row}>
                <View style={styles.meta}>
                  <Text style={[styles.name, { color: tokens.textPrimary }]}>{item.name}</Text>
                  <Text style={[styles.sub, { color: tokens.textMuted }]}>{item.subtitle}</Text>
                </View>
                <Pressable onPress={() => void startDirectChat(item.id, item.name)} style={[styles.msgBtn, { backgroundColor: tokens.accent.soft }]}>
                  <MessageSquarePlus size={18} color={tokens.accent.main} />
                </Pressable>
              </View>
            </GlassCard>
          )}
        />
      </View>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, paddingHorizontal: 16, paddingTop: 12, gap: 12 },
  title: { fontSize: 28, fontWeight: "800" },
  searchBox: { flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 14, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10 },
  searchInput: { flex: 1, fontSize: 14 },
  list: { gap: 10, paddingBottom: 24 },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  meta: { flex: 1 },
  name: { fontSize: 15, fontWeight: "700" },
  sub: { fontSize: 12 },
  msgBtn: { width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  empty: { fontSize: 13, textAlign: "center" },
});
