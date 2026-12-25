import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { useRouter } from "expo-router";
import {
  Check,
  ChevronLeft,
  Info,
  Link2,
  Plus,
  QrCode,
  Search,
  UsersRound,
  X,
} from "lucide-react-native";
import type { ContactRecord, GroupCategory, GroupRecord } from "@nodus/shared-types";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { GroupInfoModal } from "@/components/GroupInfoModal";
import { useAuth } from "@/context/AuthContext";
import { useChat } from "@/context/ChatContext";
import { useTheme } from "@/context/ThemeContext";
import { mobileApiRequest } from "@/lib/api-client";
import { extractInviteToken, loadCachedGroups, saveCachedGroups } from "@/lib/group-cache";

const CATEGORIES: GroupCategory[] = [
  "friends",
  "family",
  "college",
  "classrooms",
  "organizations",
  "teams",
  "events",
  "gaming",
  "public_interest",
  "custom",
];

export default function MobileGroupsScreen() {
  const router = useRouter();
  const { session, user, deviceId } = useAuth();
  const { refreshInbox, updateConversationPrefs } = useChat();
  const { tokens } = useTheme();
  const userId = user?.id ?? null;

  const [groups, setGroups] = useState<GroupRecord[]>([]);
  const [loading, setLoading] = useState(false);

  // Create Group modal
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [rules, setRules] = useState("");
  const [category, setCategory] = useState<GroupCategory>("friends");
  const [isPrivate, setIsPrivate] = useState(true);
  const [contacts, setContacts] = useState<ContactRecord[]>([]);
  const [contactSearch, setContactSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  // Join by Invite / QR modal
  const [joinOpen, setJoinOpen] = useState(false);
  const [inviteCode, setInviteCode] = useState("");
  const [scanningQr, setScanningQr] = useState(false);
  const [cameraPerm, requestCameraPerm] = useCameraPermissions();

  // Group Info / Collaboration modal
  const [selectedGroup, setSelectedGroup] = useState<GroupRecord | null>(null);

  const loadGroups = useCallback(async () => {
    if (!userId) return;
    const cached = await loadCachedGroups(userId);
    if (cached.length > 0) setGroups(cached);
    if (!session) return;
    setLoading(true);
    try {
      const d = await mobileApiRequest<{ groups: GroupRecord[] }>("/api/v1/groups", {
        token: session.access_token,
        deviceId,
      });
      setGroups(d.groups);
      await saveCachedGroups(userId, d.groups);
    } catch {
      // Offline — continue showing cached groups
    } finally {
      setLoading(false);
    }
  }, [session, userId, deviceId]);

  const loadContactsForPicker = useCallback(async () => {
    if (!session) return;
    try {
      const d = await mobileApiRequest<{ contacts: ContactRecord[] }>("/api/v1/contacts", {
        token: session.access_token,
        deviceId,
      });
      setContacts(d.contacts.filter((c) => c.status === "accepted"));
    } catch {
      // Non-fatal offline
    }
  }, [session, deviceId]);

  useEffect(() => {
    void loadGroups();
  }, [loadGroups]);

  const openCreateModal = () => {
    setCreateOpen(true);
    setSelectedIds([]);
    setContactSearch("");
    void loadContactsForPicker();
  };

  const filteredContacts = useMemo(() => {
    const q = contactSearch.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      (c) =>
        c.peer.displayName.toLowerCase().includes(q) ||
        c.peer.username.toLowerCase().includes(q)
    );
  }, [contacts, contactSearch]);

  const toggleParticipant = (uid: string) => {
    setSelectedIds((prev) =>
      prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid]
    );
  };

  const handleCreate = async () => {
    if (!session) return;
    if (name.trim().length < 2) {
      Alert.alert("Invalid name", "Group name must be at least 2 characters.");
      return;
    }
    setBusy(true);
    try {
      const res = await mobileApiRequest<{ group: GroupRecord }>("/api/v1/groups", {
        method: "POST",
        token: session.access_token,
        deviceId,
        body: {
          name: name.trim(),
          description: description.trim(),
          rules: rules.trim(),
          category,
          visibility: isPrivate ? "private" : "public",
          initialMemberIds: selectedIds,
          historyVisibleToNewMembers: true,
        },
      });
      setCreateOpen(false);
      setName("");
      setDescription("");
      setRules("");
      setSelectedIds([]);
      await loadGroups();
      void refreshInbox();
      router.push({
        pathname: "/chat/[id]",
        params: { id: res.group.conversationId, title: res.group.name },
      });
    } catch (err) {
      Alert.alert("Could not create group", err instanceof Error ? err.message : "Error creating group.");
    } finally {
      setBusy(false);
    }
  };

  const handleJoin = async (rawToken?: string) => {
    const token = extractInviteToken(rawToken ?? inviteCode);
    if (!session || !token) return;
    setBusy(true);
    try {
      await mobileApiRequest("/api/v1/groups/invitations/join", {
        method: "POST",
        token: session.access_token,
        deviceId,
        body: { token },
      });
      setScanningQr(false);
      setJoinOpen(false);
      setInviteCode("");
      await loadGroups();
      void refreshInbox();
      Alert.alert("Joined!", "You have joined the group.");
    } catch (err) {
      Alert.alert("Join failed", err instanceof Error ? err.message : "Invalid or expired invite token.");
    } finally {
      setBusy(false);
    }
  };

  const handleStartQrScan = async () => {
    if (!cameraPerm?.granted) {
      const perm = await requestCameraPerm();
      if (!perm.granted) {
        Alert.alert("Camera required", "Enable camera permission to scan a group invite QR code.");
        return;
      }
    }
    setScanningQr(true);
  };

  return (
    <GradientScreen>
      <View style={styles.container}>
        <View style={styles.header}>
          <Pressable onPress={() => router.back()} style={styles.back}>
            <ChevronLeft size={22} color={tokens.textPrimary} />
            <Text style={[styles.backText, { color: tokens.textPrimary }]}>Groups</Text>
          </Pressable>
          <View style={styles.headerActions}>
            <Pressable
              onPress={() => {
                setScanningQr(false);
                setJoinOpen(true);
              }}
              style={[styles.pillBtn, { backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
            >
              <Link2 size={15} color={tokens.accent.main} />
              <Text style={[styles.pillText, { color: tokens.textPrimary }]}>Join</Text>
            </Pressable>
            <Pressable
              onPress={openCreateModal}
              style={[styles.pillBtn, { backgroundColor: tokens.accent.main, borderColor: tokens.accent.main }]}
            >
              <Plus size={16} color="#fff" />
              <Text style={[styles.pillText, { color: "#fff" }]}>New</Text>
            </Pressable>
          </View>
        </View>

        <FlatList
          data={groups}
          keyExtractor={(g) => g.id}
          refreshControl={
            <RefreshControl refreshing={loading} onRefresh={() => void loadGroups()} tintColor={tokens.accent.main} />
          }
          contentContainerStyle={styles.list}
          ListEmptyComponent={
            <GlassCard>
              <Text style={[styles.empty, { color: tokens.textSecondary }]}>
                No groups yet. Tap New to create a group with your contacts or Join with an invite code or QR code.
              </Text>
            </GlassCard>
          }
          renderItem={({ item }) => (
            <Pressable
              onPress={() =>
                router.push({ pathname: "/chat/[id]", params: { id: item.conversationId, title: item.name } })
              }
            >
              <GlassCard padding={14}>
                <View style={styles.row}>
                  <View style={[styles.iconWrap, { backgroundColor: tokens.accent.soft }]}>
                    <UsersRound size={20} color={tokens.accent.main} />
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={[styles.name, { color: tokens.textPrimary }]} numberOfLines={1}>
                      {item.name}
                    </Text>
                    <Text style={[styles.sub, { color: tokens.textMuted }]}>
                      {item.category} · {item.memberCount} members · {item.myRole}
                    </Text>
                    {item.description ? (
                      <Text style={[styles.desc, { color: tokens.textSecondary }]} numberOfLines={1}>
                        {item.description}
                      </Text>
                    ) : null}
                  </View>
                  <Pressable
                    onPress={() => setSelectedGroup(item)}
                    style={[styles.infoBtn, { backgroundColor: tokens.inputBg }]}
                    hitSlop={6}
                  >
                    <Info size={16} color={tokens.textSecondary} />
                  </Pressable>
                </View>
              </GlassCard>
            </Pressable>
          )}
        />
      </View>

      {/* Create Group Modal */}
      <Modal visible={createOpen} transparent animationType="slide" onRequestClose={() => setCreateOpen(false)}>
        <View style={styles.backdrop}>
          <ScrollView
            style={[styles.modalCard, { backgroundColor: tokens.isDark ? "#0f172a" : "#ffffff", borderColor: tokens.glassBorder, maxHeight: "88%" }]}
            contentContainerStyle={{ gap: 10 }}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: tokens.textPrimary }]}>Create New Group</Text>
              <Pressable onPress={() => setCreateOpen(false)}>
                <X size={20} color={tokens.textMuted} />
              </Pressable>
            </View>
            <TextInput
              placeholder="Group name (e.g. Weekend Squad)"
              placeholderTextColor={tokens.textMuted}
              value={name}
              onChangeText={setName}
              style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
            />
            <TextInput
              placeholder="Description (optional)"
              placeholderTextColor={tokens.textMuted}
              value={description}
              onChangeText={setDescription}
              multiline
              style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder, minHeight: 56 }]}
            />
            <TextInput
              placeholder="Rules (optional)"
              placeholderTextColor={tokens.textMuted}
              value={rules}
              onChangeText={setRules}
              multiline
              style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
              {CATEGORIES.map((c) => (
                <Pressable
                  key={c}
                  onPress={() => setCategory(c)}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: category === c ? tokens.accent.soft : tokens.inputBg,
                      borderColor: category === c ? tokens.accent.main : tokens.glassBorder,
                    },
                  ]}
                >
                  <Text style={[styles.chipText, { color: category === c ? tokens.accent.main : tokens.textSecondary }]}>
                    {c.replace("_", " ")}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>

            <View style={styles.switchRow}>
              <Text style={[styles.switchLabel, { color: tokens.textPrimary }]}>Private group (invite only)</Text>
              <Switch value={isPrivate} onValueChange={setIsPrivate} />
            </View>

            {/* Participant picker from real accepted contacts */}
            <Text style={[styles.pickerTitle, { color: tokens.textPrimary }]}>
              Add Participants ({selectedIds.length} selected)
            </Text>
            <View style={[styles.searchBox, { backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}>
              <Search size={14} color={tokens.textMuted} />
              <TextInput
                placeholder="Search contacts..."
                placeholderTextColor={tokens.textMuted}
                value={contactSearch}
                onChangeText={setContactSearch}
                style={{ flex: 1, fontSize: 13, color: tokens.textPrimary }}
              />
            </View>
            {filteredContacts.length === 0 ? (
              <Text style={[styles.desc, { color: tokens.textMuted }]}>
                No matching accepted contacts — you can invite members later via link or QR.
              </Text>
            ) : (
              <View style={{ maxHeight: 150, gap: 6 }}>
                {filteredContacts.slice(0, 20).map((c) => {
                  const chosen = selectedIds.includes(c.peer.id);
                  return (
                    <Pressable
                      key={c.peer.id}
                      onPress={() => toggleParticipant(c.peer.id)}
                      style={[
                        styles.contactPick,
                        {
                          borderColor: chosen ? tokens.accent.main : tokens.glassBorder,
                          backgroundColor: chosen ? tokens.accent.soft : tokens.inputBg,
                        },
                      ]}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontSize: 13, fontWeight: "700", color: tokens.textPrimary }}>
                          {c.peer.displayName}
                        </Text>
                        <Text style={{ fontSize: 11, color: tokens.textMuted }}>@{c.peer.username}</Text>
                      </View>
                      {chosen && <Check size={16} color={tokens.accent.main} />}
                    </Pressable>
                  );
                })}
              </View>
            )}

            {/* Pre-creation preview */}
            {name.trim().length >= 2 && (
              <View style={[styles.previewBox, { backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}>
                <Text style={{ fontSize: 12, fontWeight: "700", color: tokens.textPrimary }}>
                  Preview: {name.trim()}
                </Text>
                <Text style={{ fontSize: 11, color: tokens.textSecondary }}>
                  {category.replace("_", " ")} · {isPrivate ? "Private" : "Public"} · {selectedIds.length + 1} member(s)
                </Text>
              </View>
            )}

            <Pressable
              disabled={busy}
              onPress={() => void handleCreate()}
              style={[styles.submitBtn, { backgroundColor: tokens.accent.main, opacity: busy ? 0.6 : 1 }]}
            >
              <Text style={styles.submitText}>{busy ? "Creating..." : "Create Group"}</Text>
            </Pressable>
          </ScrollView>
        </View>
      </Modal>

      {/* Join by Invite / QR Modal */}
      <Modal
        visible={joinOpen}
        transparent
        animationType="fade"
        onRequestClose={() => {
          setScanningQr(false);
          setJoinOpen(false);
        }}
      >
        <View style={styles.backdrop}>
          <View style={[styles.modalCard, { backgroundColor: tokens.isDark ? "#0f172a" : "#ffffff", borderColor: tokens.glassBorder }]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: tokens.textPrimary }]}>Join via Invite or QR</Text>
              <Pressable
                onPress={() => {
                  setScanningQr(false);
                  setJoinOpen(false);
                }}
              >
                <X size={20} color={tokens.textMuted} />
              </Pressable>
            </View>

            {scanningQr ? (
              <View style={{ height: 220, borderRadius: 14, overflow: "hidden" }}>
                <CameraView
                  style={{ flex: 1 }}
                  barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                  onBarcodeScanned={({ data }) => {
                    if (!busy && data) {
                      setInviteCode(data);
                      void handleJoin(data);
                    }
                  }}
                />
              </View>
            ) : (
              <Pressable
                onPress={() => void handleStartQrScan()}
                style={[styles.qrBtn, { backgroundColor: tokens.accent.soft, borderColor: tokens.accent.main }]}
              >
                <QrCode size={16} color={tokens.accent.main} />
                <Text style={{ color: tokens.accent.main, fontSize: 13, fontWeight: "700" }}>
                  Scan Group Invite QR Code
                </Text>
              </Pressable>
            )}

            <TextInput
              placeholder="Paste invite token or nodus://group/join?token=..."
              placeholderTextColor={tokens.textMuted}
              value={inviteCode}
              onChangeText={setInviteCode}
              autoCapitalize="none"
              style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
            />
            <Pressable
              disabled={busy || !inviteCode.trim()}
              onPress={() => void handleJoin()}
              style={[styles.submitBtn, { backgroundColor: tokens.accent.main, opacity: busy || !inviteCode.trim() ? 0.5 : 1 }]}
            >
              <Text style={styles.submitText}>{busy ? "Joining..." : "Join Group"}</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* Upgraded Group Info / RBAC / Invites / Polls / Events / Audit Modal */}
      <GroupInfoModal
        group={selectedGroup}
        accessToken={session?.access_token ?? null}
        userId={userId}
        deviceId={deviceId}
        onClose={() => setSelectedGroup(null)}
        onGroupChanged={() => {
          void loadGroups();
          void refreshInbox();
        }}
        onMuteToggle={(conversationId, hours) => {
          const mutedUntil =
            hours === null ? null : new Date(Date.now() + hours * 3600_000).toISOString();
          void updateConversationPrefs(conversationId, { mutedUntil });
          Alert.alert("Notifications", hours === null ? "Group unmuted." : `Group muted for ${hours}h.`);
        }}
      />
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 16, gap: 12 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  back: { flexDirection: "row", alignItems: "center", gap: 6 },
  backText: { fontSize: 20, fontWeight: "800" },
  headerActions: { flexDirection: "row", gap: 8 },
  pillBtn: { flexDirection: "row", alignItems: "center", gap: 5, borderRadius: 999, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 7 },
  pillText: { fontSize: 13, fontWeight: "700" },
  list: { gap: 10, paddingBottom: 24 },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  iconWrap: { width: 42, height: 42, borderRadius: 21, alignItems: "center", justifyContent: "center" },
  name: { fontSize: 15, fontWeight: "700" },
  sub: { fontSize: 12, textTransform: "capitalize" },
  desc: { fontSize: 12 },
  empty: { fontSize: 13, textAlign: "center", lineHeight: 20 },
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.6)", justifyContent: "center", padding: 16 },
  modalCard: { borderRadius: 20, borderWidth: 1, padding: 18, gap: 10 },
  modalHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  modalTitle: { fontSize: 18, fontWeight: "800" },
  input: { borderRadius: 12, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
  chips: { gap: 8 },
  chip: { borderRadius: 999, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 6 },
  chipText: { fontSize: 12, fontWeight: "600", textTransform: "capitalize" },
  switchRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  switchLabel: { fontSize: 14, fontWeight: "500" },
  pickerTitle: { fontSize: 13, fontWeight: "700" },
  searchBox: { flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 10, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 6 },
  contactPick: { flexDirection: "row", alignItems: "center", borderRadius: 10, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 8 },
  previewBox: { borderRadius: 10, borderWidth: 1, padding: 10, gap: 2 },
  qrBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, borderRadius: 12, borderWidth: 1, paddingVertical: 11 },
  submitBtn: { borderRadius: 14, paddingVertical: 13, alignItems: "center" },
  submitText: { color: "#fff", fontWeight: "700", fontSize: 15 },
  infoBtn: { width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center" },
});
