import React, { useCallback, useEffect, useState } from "react";
import {
  Alert,
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  Share,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import { ChevronLeft, Info, Link2, LogOut, Plus, Share2, UsersRound, X } from "lucide-react-native";
import type {
  GroupCategory,
  GroupInvitationRecord,
  GroupMemberRecord,
  GroupRecord,
} from "@nodus/shared-types";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useAuth } from "@/context/AuthContext";
import { useChat } from "@/context/ChatContext";
import { useTheme } from "@/context/ThemeContext";
import { mobileApiRequest } from "@/lib/api-client";

const CATEGORIES: GroupCategory[] = ["friends", "family", "college", "teams", "gaming", "events"];

export default function MobileGroupsScreen() {
  const router = useRouter();
  const { session, deviceId } = useAuth();
  const { refreshInbox } = useChat();
  const { tokens } = useTheme();
  const [groups, setGroups] = useState<GroupRecord[]>([]);
  const [loading, setLoading] = useState(false);

  // Create Group modal
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState<GroupCategory>("friends");
  const [isPrivate, setIsPrivate] = useState(true);
  const [busy, setBusy] = useState(false);

  // Join by Invite modal
  const [joinOpen, setJoinOpen] = useState(false);
  const [inviteCode, setInviteCode] = useState("");

  // Group Info / Members / Invite / Leave modal
  const [selectedGroup, setSelectedGroup] = useState<GroupRecord | null>(null);
  const [members, setMembers] = useState<GroupMemberRecord[]>([]);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [generatedInvite, setGeneratedInvite] = useState<string | null>(null);

  const loadGroups = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const d = await mobileApiRequest<{ groups: GroupRecord[] }>("/api/v1/groups", {
        token: session.access_token,
        deviceId,
      });
      setGroups(d.groups);
    } catch {
      // Offline
    } finally {
      setLoading(false);
    }
  }, [session, deviceId]);

  useEffect(() => {
    void loadGroups();
  }, [loadGroups]);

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
          category,
          visibility: isPrivate ? "private" : "public",
          historyVisibleToNewMembers: true,
        },
      });
      setCreateOpen(false);
      setName("");
      setDescription("");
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

  const handleJoin = async () => {
    if (!session || !inviteCode.trim()) return;
    setBusy(true);
    try {
      await mobileApiRequest("/api/v1/groups/invitations/join", {
        method: "POST",
        token: session.access_token,
        deviceId,
        body: { token: inviteCode.trim() },
      });
      setJoinOpen(false);
      setInviteCode("");
      await loadGroups();
      void refreshInbox();
      Alert.alert("Joined!", "You have joined the group.");
    } catch (err) {
      Alert.alert("Join failed", err instanceof Error ? err.message : "Invalid or expired invite code.");
    } finally {
      setBusy(false);
    }
  };

  const openGroupInfo = async (group: GroupRecord) => {
    setSelectedGroup(group);
    setMembers([]);
    setGeneratedInvite(null);
    if (!session) return;
    setLoadingMembers(true);
    try {
      const res = await mobileApiRequest<{ members: GroupMemberRecord[] }>(
        `/api/v1/groups/${group.id}/members`,
        { token: session.access_token, deviceId }
      );
      setMembers(res.members);
    } catch {
      // Offline
    } finally {
      setLoadingMembers(false);
    }
  };

  const handleGenerateInvite = async () => {
    if (!session || !selectedGroup) return;
    setBusy(true);
    try {
      const res = await mobileApiRequest<{ invitation: GroupInvitationRecord }>(
        `/api/v1/groups/${selectedGroup.id}/invitations`,
        {
          method: "POST",
          token: session.access_token,
          deviceId,
          body: { expiresInHours: 168 },
        }
      );
      if (res.invitation.token) {
        setGeneratedInvite(res.invitation.token);
      }
    } catch (err) {
      Alert.alert(
        "Invite failed",
        err instanceof Error ? err.message : "You may not have permission to invite members."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleLeaveGroup = (group: GroupRecord) => {
    Alert.alert("Leave group?", `Leave "${group.name}"?`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Leave",
        style: "destructive",
        onPress: () => {
          if (!session) return;
          void mobileApiRequest(`/api/v1/groups/${group.id}/leave`, {
            method: "POST",
            token: session.access_token,
            deviceId,
          })
            .then(() => {
              setSelectedGroup(null);
              void loadGroups();
              void refreshInbox();
            })
            .catch((err: unknown) => {
              Alert.alert(
                "Could not leave",
                err instanceof Error ? err.message : "Error leaving group."
              );
            });
        },
      },
    ]);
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
              onPress={() => setJoinOpen(true)}
              style={[styles.pillBtn, { backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
            >
              <Link2 size={15} color={tokens.accent.main} />
              <Text style={[styles.pillText, { color: tokens.textPrimary }]}>Join</Text>
            </Pressable>
            <Pressable
              onPress={() => setCreateOpen(true)}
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
                No groups yet. Tap New to create a group or Join with an invite code — every group lives inside your unified inbox.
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
                    onPress={() => void openGroupInfo(item)}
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
          <View style={[styles.modalCard, { backgroundColor: tokens.isDark ? "#0f172a" : "#ffffff", borderColor: tokens.glassBorder }]}>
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
              style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder, minHeight: 68 }]}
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
                    {c}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
            <View style={styles.switchRow}>
              <Text style={[styles.switchLabel, { color: tokens.textPrimary }]}>Private group (invite only)</Text>
              <Switch value={isPrivate} onValueChange={setIsPrivate} />
            </View>
            <Pressable
              disabled={busy}
              onPress={() => void handleCreate()}
              style={[styles.submitBtn, { backgroundColor: tokens.accent.main, opacity: busy ? 0.6 : 1 }]}
            >
              <Text style={styles.submitText}>{busy ? "Creating..." : "Create Group"}</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* Join by Invite Modal */}
      <Modal visible={joinOpen} transparent animationType="fade" onRequestClose={() => setJoinOpen(false)}>
        <View style={styles.backdrop}>
          <View style={[styles.modalCard, { backgroundColor: tokens.isDark ? "#0f172a" : "#ffffff", borderColor: tokens.glassBorder }]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: tokens.textPrimary }]}>Join via Invite Code</Text>
              <Pressable onPress={() => setJoinOpen(false)}>
                <X size={20} color={tokens.textMuted} />
              </Pressable>
            </View>
            <TextInput
              placeholder="Paste invite token..."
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
      {/* Group Info Modal */}
      <Modal
        visible={Boolean(selectedGroup)}
        transparent
        animationType="slide"
        onRequestClose={() => setSelectedGroup(null)}
      >
        <View style={styles.backdrop}>
          <View
            style={[
              styles.modalCard,
              {
                backgroundColor: tokens.isDark ? "#0f172a" : "#ffffff",
                borderColor: tokens.glassBorder,
                maxHeight: "82%",
              },
            ]}
          >
            {selectedGroup && (
              <>
                <View style={styles.modalHeader}>
                  <Text style={[styles.modalTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
                    {selectedGroup.name}
                  </Text>
                  <Pressable onPress={() => setSelectedGroup(null)}>
                    <X size={20} color={tokens.textMuted} />
                  </Pressable>
                </View>
                <Text style={[styles.sub, { color: tokens.textMuted }]}>
                  {selectedGroup.category} · {selectedGroup.memberCount} members · Your role: {selectedGroup.myRole}
                </Text>
                {selectedGroup.description ? (
                  <Text style={[styles.desc, { color: tokens.textSecondary }]}>
                    {selectedGroup.description}
                  </Text>
                ) : null}

                <Pressable
                  disabled={busy}
                  onPress={() => void handleGenerateInvite()}
                  style={[styles.submitBtn, { backgroundColor: tokens.accent.soft }]}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Link2 size={15} color={tokens.accent.main} />
                    <Text style={[styles.submitText, { color: tokens.accent.main, fontSize: 13 }]}>
                      Generate 7-Day Invite Code
                    </Text>
                  </View>
                </Pressable>

                {generatedInvite && (
                  <View style={{ gap: 6 }}>
                    <Text
                      selectable
                      style={[
                        styles.input,
                        {
                          color: tokens.textPrimary,
                          backgroundColor: tokens.inputBg,
                          borderColor: tokens.glassBorder,
                          fontFamily: "monospace",
                          fontSize: 11,
                        },
                      ]}
                    >
                      {generatedInvite}
                    </Text>
                    <Pressable
                      onPress={() =>
                        void Share.share({
                          message: `Join "${selectedGroup.name}" on Nodus using invite code:\n${generatedInvite}`,
                        })
                      }
                      style={[styles.pillBtn, { alignSelf: "flex-start", backgroundColor: tokens.accent.main, borderColor: tokens.accent.main }]}
                    >
                      <Share2 size={14} color="#fff" />
                      <Text style={[styles.pillText, { color: "#fff" }]}>Share Invite</Text>
                    </Pressable>
                  </View>
                )}

                <Text style={[styles.sub, { color: tokens.textPrimary, fontWeight: "700", marginTop: 4 }]}>
                  Members ({loadingMembers ? "..." : members.length})
                </Text>
                <ScrollView style={{ maxHeight: 190 }}>
                  {members.map((m) => (
                    <View key={m.userId} style={styles.memberRow}>
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.name, { color: tokens.textPrimary, fontSize: 14 }]}>
                          {m.displayName}
                        </Text>
                        <Text style={[styles.sub, { color: tokens.textMuted }]}>@{m.username}</Text>
                      </View>
                      <Text style={[styles.roleBadge, { color: tokens.accent.main, borderColor: tokens.glassBorder }]}>
                        {m.role}
                      </Text>
                    </View>
                  ))}
                </ScrollView>

                <Pressable
                  onPress={() => handleLeaveGroup(selectedGroup)}
                  style={[styles.leaveBtn, { borderColor: tokens.danger }]}
                >
                  <LogOut size={15} color={tokens.danger} />
                  <Text style={[styles.pillText, { color: tokens.danger }]}>Leave Group</Text>
                </Pressable>
              </>
            )}
          </View>
        </View>
      </Modal>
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
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.6)", justifyContent: "center", padding: 18 },
  modalCard: { borderRadius: 20, borderWidth: 1, padding: 18, gap: 12 },
  modalHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  modalTitle: { fontSize: 18, fontWeight: "800" },
  input: { borderRadius: 12, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
  chips: { gap: 8 },
  chip: { borderRadius: 999, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 6 },
  chipText: { fontSize: 12, fontWeight: "600", textTransform: "capitalize" },
  switchRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  switchLabel: { fontSize: 14, fontWeight: "500" },
  submitBtn: { borderRadius: 14, paddingVertical: 13, alignItems: "center" },
  submitText: { color: "#fff", fontWeight: "700", fontSize: 15 },
  infoBtn: { width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center" },
  memberRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "rgba(148,163,184,0.2)" },
  roleBadge: { fontSize: 11, fontWeight: "700", textTransform: "capitalize", borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  leaveBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, borderWidth: 1, borderRadius: 12, paddingVertical: 10 },
});
