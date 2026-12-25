import React, { useCallback, useEffect, useState } from "react";
import { Alert, FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { Check, MessageSquarePlus, Search, UserPlus, X } from "lucide-react-native";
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
  const [refreshing, setRefreshing] = useState(false);

  const loadContacts = useCallback(async () => {
    if (!user?.id) return;
    const cached = await loadCachedContacts(user.id).catch(() => []);
    if (cached.length > 0) setContacts(cached);
    if (!session) return;
    setRefreshing(true);
    try {
      const d = await mobileApiRequest<{ contacts: ContactRecord[] }>("/api/v1/contacts", {
        token: session.access_token,
        deviceId,
      });
      setContacts(d.contacts);
      void cacheContacts(user.id, d.contacts).catch(() => {});
    } catch {
      // Offline — cached SQLite contacts remain visible
    } finally {
      setRefreshing(false);
    }
  }, [user?.id, session, deviceId]);

  useEffect(() => {
    void loadContacts();
  }, [loadContacts]);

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

  const sendRequest = async (targetUserId: string, name: string) => {
    if (!session) return;
    try {
      await mobileApiRequest("/api/v1/contacts/requests", {
        method: "POST",
        token: session.access_token,
        deviceId,
        body: { targetUserId },
      });
      Alert.alert("Request sent", `Contact request sent to ${name}.`);
      void loadContacts();
    } catch (err) {
      Alert.alert("Could not send request", err instanceof Error ? err.message : "Error");
    }
  };

  const respondRequest = async (contactId: string, action: "accept" | "decline") => {
    if (!session) return;
    try {
      await mobileApiRequest(`/api/v1/contacts/requests/${contactId}`, {
        method: "PATCH",
        token: session.access_token,
        deviceId,
        body: { action },
      });
      void loadContacts();
    } catch (err) {
      Alert.alert("Action failed", err instanceof Error ? err.message : "Error");
    }
  };

  const isDiscovering = search.trim().length >= 2;
  type ContactListItem = {
    kind: "discover" | "contact";
    key: string;
    peerId: string;
    contactId: string | null;
    name: string;
    subtitle: string;
    isPendingIncoming: boolean;
  };
  const rows: ContactListItem[] = isDiscovering
    ? results.map((u) => ({
        kind: "discover",
        key: u.id,
        peerId: u.id,
        contactId: null,
        name: u.displayName,
        subtitle: `@${u.username}`,
        isPendingIncoming: false,
      }))
    : contacts.map((c) => ({
        kind: "contact",
        key: c.id,
        peerId: c.peer.id,
        contactId: c.id,
        name: c.peer.displayName,
        subtitle: `@${c.peer.username} · ${c.status}`,
        isPendingIncoming: c.status === "pending" && !c.isOutgoing,
      }));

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
          keyExtractor={(i) => i.key}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadContacts()}
              tintColor={tokens.accent.main}
            />
          }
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
                <View style={styles.actions}>
                  {item.isPendingIncoming && item.contactId && (
                    <>
                      <Pressable
                        onPress={() => void respondRequest(item.contactId!, "accept")}
                        style={[styles.msgBtn, { backgroundColor: "rgba(34,197,94,0.2)" }]}
                      >
                        <Check size={17} color="#22c55e" />
                      </Pressable>
                      <Pressable
                        onPress={() => void respondRequest(item.contactId!, "decline")}
                        style={[styles.msgBtn, { backgroundColor: "rgba(239,68,68,0.2)" }]}
                      >
                        <X size={17} color={tokens.danger} />
                      </Pressable>
                    </>
                  )}
                  {item.kind === "discover" && (
                    <Pressable
                      onPress={() => void sendRequest(item.peerId, item.name)}
                      style={[styles.msgBtn, { backgroundColor: tokens.inputBg }]}
                    >
                      <UserPlus size={17} color={tokens.textPrimary} />
                    </Pressable>
                  )}
                  <Pressable
                    onPress={() => void startDirectChat(item.peerId, item.name)}
                    style={[styles.msgBtn, { backgroundColor: tokens.accent.soft }]}
                  >
                    <MessageSquarePlus size={18} color={tokens.accent.main} />
                  </Pressable>
                </View>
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
  actions: { flexDirection: "row", alignItems: "center", gap: 6 },
  meta: { flex: 1 },
  name: { fontSize: 15, fontWeight: "700" },
  sub: { fontSize: 12 },
  msgBtn: { width: 38, height: 38, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  empty: { fontSize: 13, textAlign: "center" },
});
